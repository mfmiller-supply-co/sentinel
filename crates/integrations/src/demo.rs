use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, DetectionKind, ExecutionLocality,
    IntegrationDescriptor, IntegrationInstanceId, MetricValue, NativeAppleHomeSupport,
    NetworkRequirement, NormalizedLanClient, ResourceHealth, ResourceKind, SetupFlowDescriptor,
    StreamSource, TelemetrySample, metrics,
};

use crate::contract::{
    CameraMediaProvider, CameraTimelineEvent, DetectedObjectBox, DiscoveredResource,
    IntegrationError, IntegrationProvider, IntegrationResult, ProviderCommandResult, ProviderEvent,
    StreamEndpoint,
};

/// Minimal valid 1x1 JPEG fallback if demo camera stills are unavailable on disk.
const FALLBACK_JPEG: &[u8] = &[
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

/// Self-contained, deterministic public sandbox simulator for **Alder Ridge House**.
/// Zero real credentials, zero real LAN IPs, zero external network egress.
#[derive(Clone)]
pub struct AlderRidgeDemoProvider {
    states: Arc<RwLock<BTreeMap<String, Value>>>,
    default_cameras_dir: Option<PathBuf>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl Default for AlderRidgeDemoProvider {
    fn default() -> Self {
        Self::new(None)
    }
}

impl AlderRidgeDemoProvider {
    #[must_use]
    pub fn new(cameras_dir: Option<PathBuf>) -> Self {
        let mut init = BTreeMap::new();

        // ── Simulated Philips Hue Lighting ──
        init.insert(
            "light.kitchen_island_pendants".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": true,
                "brightness": 88,
                "color_temp_k": 2850,
                "color_hex": "#ffd39b",
                "room": "Chef's Kitchen",
                "twin_asset_id": "ast_kit_pendants"
            }),
        );
        init.insert(
            "light.great_room_lamp".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": true,
                "brightness": 72,
                "color_temp_k": 2700,
                "color_hex": "#ffc987",
                "room": "Double-Height Great Room",
                "twin_asset_id": "ast_gr_floor_lamp"
            }),
        );
        init.insert(
            "light.dining_chandelier".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": true,
                "brightness": 65,
                "color_temp_k": 2700,
                "color_hex": "#ffc987",
                "room": "Dining Room",
                "twin_asset_id": "ast_din_chandelier"
            }),
        );
        init.insert(
            "light.front_entry_canopy".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": true,
                "brightness": 80,
                "color_temp_k": 2700,
                "color_hex": "#ffbe6b",
                "room": "Exterior",
                "twin_asset_id": "ast_dec_winter_canopy_lights"
            }),
        );
        init.insert(
            "light.pergola_bistro".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": true,
                "brightness": 76,
                "color_temp_k": 2400,
                "color_hex": "#ffb55a",
                "room": "Rear Cedar Deck",
                "twin_asset_id": "ast_dec_summer_bistro"
            }),
        );
        init.insert(
            "light.roofline_accent".into(),
            json!({
                "online": true,
                "reachable": true,
                "on": false,
                "brightness": 90,
                "color_temp_k": 2700,
                "color_hex": "#ffd088",
                "room": "Exterior",
                "twin_asset_id": "ast_dec_winter_eaves"
            }),
        );

        // ── Simulated Ecobee Heat Pump Climate & Room Sensors ──
        init.insert(
            "climate.main_heat_pump".into(),
            json!({
                "online": true,
                "current_temp_f": 69.5,
                "target_temp_f": 70.0,
                "heat_setpoint_f": 68.0,
                "cool_setpoint_f": 74.0,
                "humidity_pct": 44,
                "mode": "auto",
                "hvac_state": "idle",
                "ecobee_mode": "Home",
                "occupied": true,
                "air_quality": "Good",
                "voc_ppb": 82,
                "co2_ppm": 540,
                "hold_active": false,
                "supports_native_comfort": true,
                "supports_resume_schedule": true,
                "twin_asset_id": "ast_pbed_thermostat"
            }),
        );
        init.insert(
            "sensor.great_room_climate".into(),
            json!({
                "online": true,
                "temperature_f": 70.2,
                "humidity_pct": 43,
                "occupied": true,
                "battery_pct": 98,
                "sensor_type": "ecobee_remote"
            }),
        );
        init.insert(
            "sensor.studio_office_climate".into(),
            json!({
                "online": true,
                "temperature_f": 68.8,
                "humidity_pct": 45,
                "occupied": false,
                "battery_pct": 94,
                "sensor_type": "ecobee_remote"
            }),
        );

        // ── Simulated SPAN 200A Panel, Dual Powerwall 3, Solar PV, EV, HPWH, Moen Flo ──
        init.insert(
            "energy.span_main_panel".into(),
            json!({
                "online": true,
                "grid_status": "connected",
                "home_load_kw": 3.2,
                "power_watts": 3200,
                "power_w": 3200.0,
                "solar_pv_kw": 5.8,
                "net_grid_kw": -2.6,
                "voltage_v": 240.4,
                "active_circuits": 32,
                "shed_non_essential": false,
                "twin_asset_id": "ast_gar_main_panel"
            }),
        );
        init.insert(
            "energy.powerwall_bank".into(),
            json!({
                "online": true,
                "battery_pct": 94,
                "capacity_kwh": 27.0,
                "remaining_kwh": 25.4,
                "solar_kw": 5.8,
                "home_load_kw": 3.2,
                "charge_kw": 2.6,
                "backup_reserve_pct": 20,
                "grid_islanded": false,
                "mode": "self_powered",
                "twin_asset_id": "ast_gar_battery_1"
            }),
        );
        init.insert(
            "ev.wall_connector".into(),
            json!({
                "online": true,
                "on": true,
                "plugged_in": true,
                "charging_state": "Charging",
                "battery_pct": 82,
                "range_miles": 254,
                "charge_limit_pct": 90,
                "charge_amps": 48,
                "charge_kw": 11.2,
                "twin_asset_id": "ast_gar_ev_charger"
            }),
        );
        init.insert(
            "appliance.hpwh_80gal".into(),
            json!({
                "online": true,
                "on": true,
                "appliance_type": "water_heater",
                "water_temp_f": 125,
                "target_temp_f": 125,
                "mode": "heat_pump",
                "available_hot_water_pct": 96,
                "power_watts": 420,
                "power_w": 420.0,
                "twin_asset_id": "ast_mech_water_heater"
            }),
        );
        init.insert(
            "appliance.water_main_shutoff".into(),
            json!({
                "online": true,
                "on": true,
                "valve_state": "open",
                "pressure_psi": 58.2,
                "flow_gpm": 0.0,
                "daily_gallons": 74.5,
                "leak_detected": false,
                "twin_asset_id": "ast_mech_water_main"
            }),
        );

        // ── Simulated UniFi Network Stack (RFC 5737 / synthetic non-personal metadata) ──
        init.insert(
            "net.udm_pro_max".into(),
            json!({
                "online": true,
                "device_role": "udm",
                "ip": "10.42.0.1",
                "wan_ip": "198.51.100.42",
                "wan_isp": "Cascade Fiber 2.5G",
                "wan_speed_mbps": 2500,
                "latency_ms": 6,
                "cpu_pct": 14,
                "mem_pct": 38,
                "uptime_secs": 2_845_200,
                "num_clients": 34,
                "rx_mbps": 142.8,
                "tx_mbps": 28.4,
                "clients": [
                    {"name": "Studio Mac Studio", "ip": "10.42.0.10", "mac": "02:aa:bb:00:01:10", "wired": true, "vlan": "Trusted", "rx_mbps": 82.4},
                    {"name": "Wall Tablet (Kitchen)", "ip": "10.42.0.14", "mac": "02:aa:bb:00:01:14", "wired": false, "ap": "UniFi U7 Pro (Great Room)", "rssi_dbm": -48, "vlan": "Trusted"},
                    {"name": "Rivian R1S (Garage)", "ip": "10.42.10.22", "mac": "02:aa:bb:00:02:22", "wired": false, "ap": "UniFi U7 Pro (Great Room)", "rssi_dbm": -61, "vlan": "IoT"},
                    {"name": "Ecobee Premium", "ip": "10.42.10.30", "mac": "02:aa:bb:00:02:30", "wired": false, "ap": "UniFi U7 Pro (Upper Loft)", "rssi_dbm": -52, "vlan": "IoT"},
                    {"name": "SPAN 200A Panel", "ip": "10.42.10.31", "mac": "02:aa:bb:00:02:31", "wired": true, "vlan": "IoT"}
                ],
                "matter_thread": {
                    "unifi_matter_capable": true,
                    "gateway_firmware": "4.2.12",
                    "network_version": "9.1.120",
                    "mdns_enabled": true,
                    "ipv6_configured": true,
                    "ipv6_vlans": ["Trusted", "IoT"],
                    "low_battery_count": 0,
                    "devices": [
                        {"id": "mt_front_lock", "name": "Front Entry Smart Lock", "protocol": "thread", "border_router": "Apple TV 4K (Great Room)", "signal_dbm": -54, "battery_pct": 91, "vendor": "Schlage", "model": "Encode Plus", "online": true},
                        {"id": "mt_garage_sense", "name": "Garage Overhead Sensor", "protocol": "thread", "border_router": "HomePod Mini (Kitchen)", "signal_dbm": -60, "battery_pct": 95, "vendor": "Eve", "model": "Door & Window", "online": true}
                    ]
                },
                "twin_asset_id": "ast_mech_rack"
            }),
        );
        init.insert(
            "net.pro_max_24_poe".into(),
            json!({
                "online": true,
                "device_role": "usw",
                "ip": "10.42.0.2",
                "poe_watts": 68.4,
                "poe_power_w": 68.4,
                "power_w": 68.4,
                "poe_budget_watts": 400,
                "ports_up": 14,
                "ports_total": 24,
                "temp_c": 41,
                "uptime_secs": 2_845_180,
                "twin_asset_id": "ast_mech_rack"
            }),
        );
        init.insert(
            "net.u7_pro_main".into(),
            json!({
                "online": true,
                "device_role": "uap",
                "ip": "10.42.0.11",
                "num_sta": 19,
                "connected_clients": 19,
                "rssi_avg_dbm": -54,
                "channel_6g": 37,
                "channel_5g": 149,
                "channel_2g": 6,
                "tx_power_dbm": 22,
                "satisfaction_pct": 99,
                "uptime_secs": 2_845_100,
                "twin_asset_id": "ast_gr_unifi_ap"
            }),
        );
        init.insert(
            "net.u7_pro_loft".into(),
            json!({
                "online": true,
                "device_role": "uap",
                "ip": "10.42.0.12",
                "num_sta": 15,
                "connected_clients": 15,
                "rssi_avg_dbm": -57,
                "channel_6g": 69,
                "channel_5g": 44,
                "channel_2g": 11,
                "tx_power_dbm": 21,
                "satisfaction_pct": 98,
                "uptime_secs": 2_845_090,
                "twin_asset_id": "ast_loft_unifi_ap"
            }),
        );

        // ── Simulated UniFi Protect PoE Cameras (4 angles with Alder Ridge stills) ──
        init.insert(
            "cam.doorbell".into(),
            json!({
                "online": true,
                "recording": true,
                "motion_detected": false,
                "smart_detect": ["person", "package"],
                "status_led": true,
                "hdr": true,
                "privacy_mode": false,
                "demo_still": "cam_doorbell.jpg",
                "twin_asset_id": "ast_cam_doorbell"
            }),
        );
        init.insert(
            "cam.driveway".into(),
            json!({
                "online": true,
                "recording": true,
                "motion_detected": false,
                "smart_detect": ["person", "vehicle", "license_plate"],
                "status_led": true,
                "hdr": true,
                "privacy_mode": false,
                "demo_still": "cam_driveway.jpg",
                "twin_asset_id": "ast_cam_driveway"
            }),
        );
        init.insert(
            "cam.deck".into(),
            json!({
                "online": true,
                "recording": true,
                "motion_detected": false,
                "smart_detect": ["person", "animal"],
                "status_led": true,
                "hdr": true,
                "privacy_mode": false,
                "demo_still": "cam_deck.jpg",
                "twin_asset_id": "ast_cam_deck"
            }),
        );
        init.insert(
            "cam.yard".into(),
            json!({
                "online": true,
                "recording": true,
                "motion_detected": false,
                "smart_detect": ["person", "animal"],
                "status_led": true,
                "hdr": true,
                "privacy_mode": false,
                "demo_still": "cam_yard.jpg",
                "twin_asset_id": "ast_cam_yard"
            }),
        );

        // ── Simulated Sentinel PoE Outdoor Weather Station ──
        init.insert(
            "sensor.weather_station".into(),
            json!({
                "online": true,
                "temp_f": 54.0,
                "humidity_pct": 62,
                "pressure_hpa": 1018.2,
                "wind_speed_mph": 6.0,
                "wind_dir_deg": 315,
                "wind_dir_cardinal": "NW",
                "rain_daily_in": 0.0,
                "uv_index": 3.2,
                "solar_wm2": 540,
                "twin_asset_id": "ast_ext_weather_station"
            }),
        );

        Self {
            states: Arc::new(RwLock::new(init)),
            default_cameras_dir: cameras_dir,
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

    fn resolve_camera_still_path(
        &self,
        config: &Value,
        external_resource_id: &str,
    ) -> Option<PathBuf> {
        let filename = match external_resource_id {
            "cam.doorbell" => "cam_doorbell.jpg",
            "cam.driveway" => "cam_driveway.jpg",
            "cam.deck" => "cam_deck.jpg",
            "cam.yard" => "cam_yard.jpg",
            _ => "cam_doorbell.jpg",
        };
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(dir) = config.get("cameras_dir").and_then(Value::as_str) {
            candidates.push(Path::new(dir).join(filename));
        }
        if let Some(ref dir) = self.default_cameras_dir {
            candidates.push(dir.join(filename));
        }
        if let Ok(env_dir) = std::env::var("SENTINEL_DEMO_CAMERAS_DIR") {
            let trimmed = env_dir.trim();
            if !trimmed.is_empty() {
                candidates.push(Path::new(trimmed).join(filename));
            }
        }
        candidates.push(PathBuf::from("./demo/cameras").join(filename));
        candidates.push(PathBuf::from("/opt/sentinel/demo/cameras").join(filename));
        candidates.into_iter().find(|p| p.is_file())
    }
}

fn light_resource(
    external_id: &str,
    name: &str,
    model: &str,
    room_slug: &str,
    asset_id: &str,
    state: Value,
) -> DiscoveredResource {
    DiscoveredResource {
        external_id: external_id.into(),
        name: name.into(),
        kind: ResourceKind::Light,
        manufacturer: Some("Philips Hue".into()),
        model: Some(model.into()),
        firmware_version: Some("1.116.3".into()),
        health: ResourceHealth::Healthy,
        default_apple_home_mode: AppleHomeMode::NativeDirect,
        capabilities: vec![
            Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
            Capability::new(CapabilityKind::ColorTempControl)
                .with_commands(["light.set_color_temp"]),
            Capability::new(CapabilityKind::ColorControl).with_commands(["light.set_color"]),
        ],
        state,
        metadata: BTreeMap::from([
            ("provider".into(), json!("philips_hue")),
            ("demo".into(), json!(true)),
            ("room_id".into(), json!(room_slug)),
            ("twin_asset_id".into(), json!(asset_id)),
        ]),
    }
}

fn camera_resource(
    external_id: &str,
    name: &str,
    kind: ResourceKind,
    model: &str,
    asset_id: &str,
    state: Value,
) -> DiscoveredResource {
    let mut caps = vec![
        Capability::new(CapabilityKind::Streamable)
            .with_commands(["camera.set_privacy", "camera.set_status_led"]),
        Capability::new(CapabilityKind::Recordable),
        Capability::new(CapabilityKind::MotionSensing)
            .with_events(["motion.detected", "smart.detected"]),
    ];
    if kind == ResourceKind::Doorbell {
        caps.push(Capability::new(CapabilityKind::Doorbell).with_events(["doorbell.ring"]));
        caps.push(Capability::new(CapabilityKind::TwoWayAudio));
    }
    let mut metadata = BTreeMap::from([
        ("provider".into(), json!("unifi_protect")),
        ("demo".into(), json!(true)),
        ("hksv_supported".into(), json!(true)),
        ("twin_asset_id".into(), json!(asset_id)),
    ]);
    if external_id == "cam.doorbell" {
        caps.push(Capability::new(CapabilityKind::MultiLens));
        metadata.insert(
            "lenses".into(),
            json!([
                { "id": "main", "label": "Main Camera", "default": true },
                { "id": "package", "label": "Package Camera", "default": false }
            ]),
        );
    }
    DiscoveredResource {
        external_id: external_id.into(),
        name: name.into(),
        kind,
        manufacturer: Some("Ubiquiti".into()),
        model: Some(model.into()),
        firmware_version: Some("4.73.88".into()),
        health: ResourceHealth::Healthy,
        default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
        capabilities: caps,
        state,
        metadata,
    }
}

#[async_trait]
impl IntegrationProvider for AlderRidgeDemoProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "alder_ridge_demo".into(),
            display_name: "Alder Ridge House Sandbox".into(),
            description: "Deterministic public demo simulator for Alder Ridge House (simulated Hue lighting, Ecobee heat pump, SPAN 200A panel, Powerwall 3, UniFi Wi-Fi 7 & Protect cameras).".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "cameras_dir": { "type": "string" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorTempControl,
                CapabilityKind::ColorControl,
                CapabilityKind::ClimateControl,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::BarometricPressure,
                CapabilityKind::ClimateSchedule,
                CapabilityKind::Streamable,
                CapabilityKind::Recordable,
                CapabilityKind::Doorbell,
                CapabilityKind::MultiLens,
                CapabilityKind::MotionSensing,
                CapabilityKind::NetworkConnectivity,
                CapabilityKind::NetworkGateway,
                CapabilityKind::GuestWifi,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::VehicleControl,
                CapabilityKind::BatteryMonitoring,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color_temp".into(),
                "light.set_color".into(),
                "climate.set_target_temperature".into(),
                "climate.set_mode".into(),
                "climate.set_comfort_mode".into(),
                "climate.resume_schedule".into(),
                "camera.set_privacy".into(),
                "camera.set_status_led".into(),
                "vehicle.set_charge_limit".into(),
            ],
            ui_schema: json!({
                "category": "bridge",
                "submit_label": "Enable Sandbox",
                "supports_test_connection": true,
                "fields": [
                    { "key": "cameras_dir", "label": "Demo Camera Stills Path", "type": "text" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "alder_ridge_demo_form".into(),
                title: "Configure Sandbox".into(),
                description: "Self-contained Alder Ridge House simulator with zero external network egress.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "cameras_dir": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Enable Sandbox" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Interactive simulated lighting, heat pump, EV charger, and Moen Flo shutoff".into(),
                "SPAN 200A panel, Dual Powerwall 3, Solar PV & UniFi Wi-Fi 7 telemetry".into(),
                "4 PoE security cameras with Alder Ridge rendered preview stills".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec!["None (sandboxed in-memory simulator)".into()],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Read-safe public sandbox with zero network egress or external hardware control.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "local".into(),
                protocol: "in-process".into(),
                port: "none".into(),
                multicast: false,
                target: "loopback".into(),
                purpose: "Self-contained public demo sandbox with zero outbound calls".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        if !config.is_object() {
            return Err(IntegrationError::InvalidConfig(
                "configuration must be a JSON object".into(),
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
        let get = |k: &str| states.get(k).cloned().unwrap_or_else(|| json!({}));

        let out = vec![
            // Lighting
            light_resource(
                "light.kitchen_island_pendants",
                "Kitchen Island Pendants",
                "Hue White Ambiance Pendant Trio",
                "rm_kitchen",
                "ast_kit_pendants",
                get("light.kitchen_island_pendants"),
            ),
            light_resource(
                "light.great_room_lamp",
                "Great Room Floor Lamp",
                "Hue Signe / Brass Floor Lamp",
                "rm_great_room",
                "ast_gr_floor_lamp",
                get("light.great_room_lamp"),
            ),
            light_resource(
                "light.dining_chandelier",
                "Dining Linear Chandelier",
                "Hue White Ambiance Linear",
                "rm_dining",
                "ast_din_chandelier",
                get("light.dining_chandelier"),
            ),
            light_resource(
                "light.front_entry_canopy",
                "Front Entry Canopy Sconces",
                "Hue Appear Outdoor Sconces",
                "rm_site_terrain",
                "ast_dec_winter_canopy_lights",
                get("light.front_entry_canopy"),
            ),
            light_resource(
                "light.pergola_bistro",
                "Rear Pergola Bistro Lights",
                "Hue Festavia Outdoor String",
                "rm_site_terrain",
                "ast_dec_summer_bistro",
                get("light.pergola_bistro"),
            ),
            light_resource(
                "light.roofline_accent",
                "Roofline Architectural Accent Lights",
                "Hue Outdoor Linear Strip",
                "rm_site_terrain",
                "ast_dec_winter_eaves",
                get("light.roofline_accent"),
            ),
            // Climate
            DiscoveredResource {
                external_id: "climate.main_heat_pump".into(),
                name: "Main Heat Pump".into(),
                kind: ResourceKind::Thermostat,
                manufacturer: Some("Ecobee".into()),
                model: Some("Smart Thermostat Premium".into()),
                firmware_version: Some("4.9.1.44".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![
                    Capability::new(CapabilityKind::ClimateControl).with_commands([
                        "climate.set_target_temperature",
                        "climate.set_mode",
                        "climate.set_comfort_mode",
                        "climate.resume_schedule",
                    ]),
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::HumiditySensing),
                    Capability::new(CapabilityKind::ClimateSchedule)
                        .with_commands(["climate.set_comfort_mode", "climate.resume_schedule"]),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("climate.main_heat_pump"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("ecobee")),
                    ("demo".into(), json!(true)),
                    ("room_id".into(), json!("rm_primary_bed")),
                    ("twin_asset_id".into(), json!("ast_pbed_thermostat")),
                ]),
            },
            DiscoveredResource {
                external_id: "sensor.great_room_climate".into(),
                name: "Great Room SmartSensor".into(),
                kind: ResourceKind::Sensor,
                manufacturer: Some("Ecobee".into()),
                model: Some("SmartSensor".into()),
                firmware_version: Some("1.4.2".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::OccupancySensing),
                    Capability::new(CapabilityKind::BatteryMonitoring),
                ],
                state: get("sensor.great_room_climate"),
                metadata: BTreeMap::from([("provider".into(), json!("ecobee"))]),
            },
            DiscoveredResource {
                external_id: "sensor.studio_office_climate".into(),
                name: "Studio Office SmartSensor".into(),
                kind: ResourceKind::Sensor,
                manufacturer: Some("Ecobee".into()),
                model: Some("SmartSensor".into()),
                firmware_version: Some("1.4.2".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::OccupancySensing),
                    Capability::new(CapabilityKind::BatteryMonitoring),
                ],
                state: get("sensor.studio_office_climate"),
                metadata: BTreeMap::from([("provider".into(), json!("ecobee"))]),
            },
            // Energy, Solar, Storage, EV, Water
            DiscoveredResource {
                external_id: "energy.span_main_panel".into(),
                name: "SPAN 200A Smart Panel".into(),
                kind: ResourceKind::PhysicalDevice,
                manufacturer: Some("SPAN".into()),
                model: Some("SPAN Panel GEN2 (200A)".into()),
                firmware_version: Some("2026.11.4".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::EnergyMonitoring),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("energy.span_main_panel"),
                metadata: BTreeMap::from([
                    ("role".into(), json!("electrical_panel")),
                    ("twin_asset_id".into(), json!("ast_gar_main_panel")),
                ]),
            },
            DiscoveredResource {
                external_id: "energy.powerwall_bank".into(),
                name: "Dual Powerwall 3 Bank (27 kWh)".into(),
                kind: ResourceKind::PhysicalDevice,
                manufacturer: Some("Tesla Energy".into()),
                model: Some("2× Powerwall 3 + 10.4 kW Solar PV".into()),
                firmware_version: Some("25.44.1".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::BatteryMonitoring),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("energy.powerwall_bank"),
                metadata: BTreeMap::from([
                    ("role".into(), json!("battery_storage")),
                    ("twin_asset_id".into(), json!("ast_gar_battery_1")),
                ]),
            },
            DiscoveredResource {
                external_id: "ev.wall_connector".into(),
                name: "Level 2 EV Wall Connector (48A)".into(),
                kind: ResourceKind::Vehicle,
                manufacturer: Some("Tesla / Rivian".into()),
                model: Some("Wall Connector Gen 3 (48A)".into()),
                firmware_version: Some("24.36.2".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::VehicleControl)
                        .with_commands(["vehicle.set_charge_limit"]),
                    Capability::new(CapabilityKind::BatteryMonitoring),
                ],
                state: get("ev.wall_connector"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("ev_vehicle")),
                    ("twin_asset_id".into(), json!("ast_gar_ev_charger")),
                ]),
            },
            DiscoveredResource {
                external_id: "appliance.hpwh_80gal".into(),
                name: "80-Gal Rheem Heat Pump Water Heater".into(),
                kind: ResourceKind::Appliance,
                manufacturer: Some("Rheem".into()),
                model: Some("ProTerra Hybrid 80-Gal".into()),
                firmware_version: Some("3.2.8".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("appliance.hpwh_80gal"),
                metadata: BTreeMap::from([(
                    "twin_asset_id".into(),
                    json!("ast_mech_water_heater"),
                )]),
            },
            DiscoveredResource {
                external_id: "appliance.water_main_shutoff".into(),
                name: "Moen Flo Smart Water Shutoff".into(),
                kind: ResourceKind::Switch,
                manufacturer: Some("Moen".into()),
                model: Some("Flo Smart Water Monitor & Shutoff".into()),
                firmware_version: Some("4.1.9".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("appliance.water_main_shutoff"),
                metadata: BTreeMap::from([
                    ("role".into(), json!("water_shutoff")),
                    ("twin_asset_id".into(), json!("ast_mech_water_main")),
                ]),
            },
            // UniFi Network
            DiscoveredResource {
                external_id: "net.udm_pro_max".into(),
                name: "UniFi Dream Machine Pro Max".into(),
                kind: ResourceKind::NetworkDevice,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UDM-Pro-Max".into()),
                firmware_version: Some("4.2.12".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::NetworkConnectivity),
                    Capability::new(CapabilityKind::NetworkGateway),
                    Capability::new(CapabilityKind::GuestWifi),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("net.udm_pro_max"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("unifi_network")),
                    ("twin_asset_id".into(), json!("ast_mech_rack")),
                ]),
            },
            DiscoveredResource {
                external_id: "net.pro_max_24_poe".into(),
                name: "UniFi Pro Max 24 PoE".into(),
                kind: ResourceKind::NetworkDevice,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("USW-Pro-Max-24-PoE".into()),
                firmware_version: Some("7.1.26".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::NetworkConnectivity),
                    Capability::new(CapabilityKind::NetworkGateway),
                    Capability::new(CapabilityKind::GuestWifi),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("net.pro_max_24_poe"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("unifi_network")),
                    ("twin_asset_id".into(), json!("ast_mech_rack")),
                ]),
            },
            DiscoveredResource {
                external_id: "net.u7_pro_main".into(),
                name: "UniFi U7 Pro AP (Great Room)".into(),
                kind: ResourceKind::NetworkDevice,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("U7-Pro".into()),
                firmware_version: Some("7.0.95".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::NetworkConnectivity),
                    Capability::new(CapabilityKind::NetworkGateway),
                    Capability::new(CapabilityKind::GuestWifi),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("net.u7_pro_main"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("unifi_network")),
                    ("twin_asset_id".into(), json!("ast_gr_unifi_ap")),
                ]),
            },
            DiscoveredResource {
                external_id: "net.u7_pro_loft".into(),
                name: "UniFi U7 Pro AP (Upper Loft)".into(),
                kind: ResourceKind::NetworkDevice,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("U7-Pro".into()),
                firmware_version: Some("7.0.95".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::NetworkConnectivity),
                    Capability::new(CapabilityKind::NetworkGateway),
                    Capability::new(CapabilityKind::GuestWifi),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("net.u7_pro_loft"),
                metadata: BTreeMap::from([
                    ("provider".into(), json!("unifi_network")),
                    ("twin_asset_id".into(), json!("ast_loft_unifi_ap")),
                ]),
            },
            // UniFi Protect PoE Cameras
            camera_resource(
                "cam.doorbell",
                "Front Entry Doorbell Pro PoE",
                ResourceKind::Doorbell,
                "G4 Doorbell Pro PoE",
                "ast_cam_doorbell",
                get("cam.doorbell"),
            ),
            camera_resource(
                "cam.driveway",
                "Driveway AI Pro",
                ResourceKind::Camera,
                "AI Pro",
                "ast_cam_driveway",
                get("cam.driveway"),
            ),
            camera_resource(
                "cam.deck",
                "Rear Cedar Deck G5 Pro",
                ResourceKind::Camera,
                "G5 Pro",
                "ast_cam_deck",
                get("cam.deck"),
            ),
            camera_resource(
                "cam.yard",
                "East Garden G5 Bullet",
                ResourceKind::Camera,
                "G5 Bullet",
                "ast_cam_yard",
                get("cam.yard"),
            ),
            // Weather Station
            DiscoveredResource {
                external_id: "sensor.weather_station".into(),
                name: "Sentinel PoE Weather Station".into(),
                kind: ResourceKind::Sensor,
                manufacturer: Some("Sentinel Hardware".into()),
                model: Some("WS-PoE-Pro Outdoor Array".into()),
                firmware_version: Some("2.1.0".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::HumiditySensing),
                    Capability::new(CapabilityKind::BarometricPressure),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get("sensor.weather_station"),
                metadata: BTreeMap::from([
                    ("role".into(), json!("weather_station")),
                    ("twin_asset_id".into(), json!("ast_ext_weather_station")),
                ]),
            },
        ];

        for item in &out {
            let now = Utc::now();
            let emit = |metric: &str, val: f64| {
                self.emit_telemetry(
                    TelemetrySample::new("alder_ridge_demo", metric, MetricValue::Number(val))
                        .with_ts(now)
                        .with_integration_instance_id(_instance_id.as_uuid())
                        .with_tag("external_id", item.external_id.clone()),
                );
            };
            match item.external_id.as_str() {
                "energy.span_main_panel" => {
                    if let Some(p) = item.state.get("power_w").and_then(Value::as_f64) {
                        emit(metrics::POWER_W, p);
                    }
                }
                "net.udm_pro_max" => {
                    if let Some(rx) = item.state.get("rx_mbps").and_then(Value::as_f64) {
                        emit(metrics::WAN_DOWN_MBPS, rx);
                    }
                    if let Some(tx) = item.state.get("tx_mbps").and_then(Value::as_f64) {
                        emit(metrics::WAN_UP_MBPS, tx);
                    }
                    if let Some(lat) = item.state.get("latency_ms").and_then(Value::as_f64) {
                        emit(metrics::LATENCY_MS, lat);
                    }
                    if let Some(cnt) = item.state.get("num_clients").and_then(Value::as_f64) {
                        emit(metrics::CONNECTED_CLIENTS, cnt);
                    }
                }
                "sensor.weather_station" => {
                    if let Some(t) = item.state.get("temp_f").and_then(Value::as_f64) {
                        emit(metrics::OUTDOOR_TEMP_F, t);
                    }
                    if let Some(h) = item.state.get("humidity_pct").and_then(Value::as_f64) {
                        emit(metrics::OUTDOOR_HUMIDITY_PCT, h);
                    }
                    if let Some(p) = item.state.get("pressure_hpa").and_then(Value::as_f64) {
                        emit(metrics::BAROMETER_HPA, p);
                    }
                }
                _ => {}
            }
        }

        Ok(out)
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
        let mut states = self.states.write().await;
        let current = states
            .entry(external_resource_id.to_string())
            .or_insert_with(|| json!({}));

        let patch = match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).ok_or_else(|| {
                    IntegrationError::InvalidConfig("missing boolean 'on'".into())
                })?;
                if external_resource_id == "appliance.water_main_shutoff" {
                    json!({
                        "on": on,
                        "valve_state": if on { "open" } else { "closed" },
                        "pressure_psi": if on { 58.2 } else { 0.0 },
                        "flow_gpm": 0.0
                    })
                } else if external_resource_id == "ev.wall_connector" {
                    json!({
                        "on": on,
                        "charging_state": if on { "Charging" } else { "Paused" },
                        "charge_kw": if on { 11.2 } else { 0.0 }
                    })
                } else {
                    json!({ "on": on })
                }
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
                json!({ "brightness": level, "on": level > 0 })
            }
            "light.set_color_temp" => {
                let kelvin = input
                    .get("kelvin")
                    .or_else(|| input.get("color_temp_k"))
                    .and_then(Value::as_u64)
                    .unwrap_or(2700)
                    .clamp(2000, 6500);
                let hex = if kelvin <= 2500 {
                    "#ffb057"
                } else if kelvin <= 3100 {
                    "#ffd091"
                } else if kelvin <= 4200 {
                    "#fff1dc"
                } else {
                    "#e4f1ff"
                };
                json!({
                    "color_mode": "ct",
                    "color_temp_k": kelvin,
                    "color_hex": hex,
                    "xy": Value::Null,
                    "on": true
                })
            }
            "light.set_color" => {
                let mut map = serde_json::Map::new();
                map.insert("on".into(), json!(true));
                if let (Some(h), Some(s)) = (
                    input.get("hue").and_then(Value::as_f64),
                    input.get("saturation").and_then(Value::as_f64),
                ) {
                    map.insert("color_mode".into(), json!("hs"));
                    map.insert("hue".into(), json!(h.rem_euclid(360.0).round()));
                    map.insert("saturation".into(), json!(s.clamp(0.0, 100.0).round()));
                    map.insert("xy".into(), Value::Null);
                } else {
                    let hex = input
                        .get("hex")
                        .or_else(|| input.get("color_hex"))
                        .and_then(Value::as_str)
                        .unwrap_or("#ff9e44");
                    map.insert("color_hex".into(), json!(hex));
                }
                Value::Object(map)
            }
            "climate.set_target_temperature" => {
                let mut map = serde_json::Map::new();
                if let Some(t) = input.get("target_temp_f").and_then(Value::as_f64) {
                    let clamped = t.clamp(55.0, 82.0);
                    map.insert("target_temp_f".into(), json!(clamped));
                    let cur = current
                        .get("current_temp_f")
                        .and_then(Value::as_f64)
                        .unwrap_or(69.5);
                    let hvac = if clamped > cur + 0.4 {
                        "heating"
                    } else if clamped < cur - 0.4 {
                        "cooling"
                    } else {
                        "idle"
                    };
                    map.insert("hvac_state".into(), json!(hvac));
                    map.insert("hold_active".into(), json!(true));
                }
                if let Some(h) = input.get("heat_setpoint_f").and_then(Value::as_f64) {
                    map.insert("heat_setpoint_f".into(), json!(h.clamp(52.0, 78.0)));
                }
                if let Some(c) = input.get("cool_setpoint_f").and_then(Value::as_f64) {
                    map.insert("cool_setpoint_f".into(), json!(c.clamp(64.0, 84.0)));
                }
                Value::Object(map)
            }
            "climate.set_mode" => {
                let mode = input
                    .get("mode")
                    .and_then(Value::as_str)
                    .unwrap_or("auto")
                    .to_ascii_lowercase();
                let hvac = match mode.as_str() {
                    "off" => "idle",
                    "heat" => "heating",
                    "cool" => "cooling",
                    _ => "idle",
                };
                json!({ "mode": mode, "hvac_state": hvac })
            }
            "climate.set_comfort_mode" | "climate.set_comfort_profile" => {
                let profile = input
                    .get("comfort_mode")
                    .or_else(|| input.get("profile"))
                    .or_else(|| input.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("Home");
                let target = match profile.to_ascii_lowercase().as_str() {
                    "sleep" => 66.0,
                    "away" => 64.0,
                    _ => 70.0,
                };
                json!({
                    "ecobee_mode": profile,
                    "target_temp_f": target,
                    "hold_active": true
                })
            }
            "climate.resume_schedule" => {
                json!({ "ecobee_mode": "Home", "hold_active": false, "target_temp_f": 70.0 })
            }
            "ev.set_charge_limit" | "vehicle.set_charge_limit" => {
                let pct = input
                    .get("charge_limit_pct")
                    .or_else(|| input.get("percent"))
                    .and_then(Value::as_u64)
                    .unwrap_or(85)
                    .clamp(50, 100);
                json!({ "charge_limit_pct": pct })
            }
            "camera.set_privacy" => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                json!({ "privacy_mode": enabled })
            }
            "camera.set_status_led" => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                json!({ "status_led": enabled })
            }
            "device.reboot" => json!({ "last_reboot_requested": true }),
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
            output: json!({
                "applied": patch,
                "resource": external_resource_id,
                "sandbox": true
            }),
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

    fn extract_lan_clients(&self, resources: &[DiscoveredResource]) -> Vec<NormalizedLanClient> {
        let mut out = Vec::new();
        for res in resources {
            let Some(clients) = res.state.get("clients").and_then(Value::as_array) else {
                continue;
            };
            for c in clients {
                let Some(mac) = c.get("mac").and_then(Value::as_str) else {
                    continue;
                };
                out.push(NormalizedLanClient {
                    mac: mac.to_string(),
                    ip: c.get("ip").and_then(Value::as_str).map(str::to_string),
                    hostname: c.get("name").and_then(Value::as_str).map(str::to_string),
                    vendor: None,
                    ssid: None,
                    vlan_id: None,
                    vlan_name: c.get("vlan").and_then(Value::as_str).map(str::to_string),
                    rssi_dbm: c
                        .get("rssi_dbm")
                        .and_then(Value::as_i64)
                        .and_then(|v| i32::try_from(v).ok()),
                    wired: c.get("wired").and_then(Value::as_bool).unwrap_or(false),
                    ap_or_switch_id: c.get("ap").and_then(Value::as_str).map(str::to_string),
                    last_seen: Utc::now(),
                    source_provider: "alder_ridge_demo".into(),
                });
            }
        }
        out
    }
}

#[async_trait]
impl CameraMediaProvider for AlderRidgeDemoProvider {
    async fn fetch_snapshot(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        _lens_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        if let Some(path) = self.resolve_camera_still_path(config, external_resource_id)
            && let Ok(bytes) = tokio::fs::read(&path).await
            && !bytes.is_empty()
        {
            return Ok(bytes);
        }
        Ok(FALLBACK_JPEG.to_vec())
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
                url: format!("rtsp://127.0.0.1:7447/demo/{external_resource_id}/{lens}"),
            },
            lens_id: lens,
            codec_video: "H264".into(),
            codec_audio: Some("AAC".into()),
            width: 1920,
            height: 1080,
            fps: 24,
        })
    }

    async fn fetch_snapshot_at(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
        _ts: DateTime<Utc>,
    ) -> IntegrationResult<Vec<u8>> {
        self.fetch_snapshot(instance_id, config, external_resource_id, lens_id)
            .await
    }

    async fn fetch_event_thumbnail(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        _external_id: &str,
        thumbnail_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        let cam = if thumbnail_id.contains("driveway") {
            "cam.driveway"
        } else if thumbnail_id.contains("deck") {
            "cam.deck"
        } else if thumbnail_id.contains("yard") {
            "cam.yard"
        } else {
            "cam.doorbell"
        };
        self.fetch_snapshot(instance_id, config, cam, "main").await
    }

    async fn list_camera_timeline(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        external_resource_id: &str,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
    ) -> IntegrationResult<Vec<CameraTimelineEvent>> {
        let start_ms = start.timestamp_millis();
        let end_ms = end.timestamp_millis();
        let now_ms = Utc::now().timestamp_millis();
        let make = |suffix: &str, mins_ago: i64, raw_obj: &str, u: f32, v_bot: f32| {
            let s = now_ms - mins_ago * 60_000;
            let obj = DetectionKind::from_tag(raw_obj).as_str().to_string();
            CameraTimelineEvent {
                id: format!("demo_{external_resource_id}_{suffix}"),
                event_type: "smartDetectZone".into(),
                start_ms: s,
                end_ms: Some(s + 14_000),
                score: Some(92),
                smart_detect_types: vec![obj.clone()],
                has_thumbnail: true,
                detected_boxes: vec![DetectedObjectBox {
                    object_type: obj,
                    u,
                    v_bottom: v_bot,
                    w: 0.14,
                    h: 0.34,
                    confidence: Some(94),
                }],
            }
        };
        let mut events = match external_resource_id {
            "cam.doorbell" => vec![
                make("ev1", 18, "person", 0.52, 0.82),
                make("ev2", 64, "package", 0.46, 0.88),
            ],
            "cam.driveway" => vec![
                make("ev1", 28, "vehicle", 0.44, 0.78),
                make("ev2", 95, "person", 0.62, 0.80),
            ],
            "cam.deck" => vec![make("ev1", 42, "person", 0.48, 0.76)],
            "cam.yard" => vec![make("ev1", 55, "animal", 0.58, 0.82)],
            _ => vec![],
        };
        events.retain(|e| e.start_ms >= start_ms && e.start_ms <= end_ms);
        Ok(events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn demo_climate_and_ev_capabilities_match_canonical_commands() {
        let provider = AlderRidgeDemoProvider::default();
        let desc = provider.descriptor();
        assert!(
            desc.supported_capabilities
                .contains(&CapabilityKind::ClimateControl)
        );
        assert!(
            desc.supported_capabilities
                .contains(&CapabilityKind::VehicleControl)
        );
        assert!(
            desc.available_commands
                .iter()
                .any(|c| c == "climate.set_comfort_mode")
        );
        assert!(
            desc.available_commands
                .iter()
                .any(|c| c == "vehicle.set_charge_limit")
        );

        let inst = IntegrationInstanceId::new();
        let Ok(resources) = provider.discover_and_sync(inst, &json!({})).await else {
            panic!("demo discover_and_sync failed");
        };

        let Some(climate) = resources
            .iter()
            .find(|r| r.external_id == "climate.main_heat_pump")
        else {
            panic!("missing climate.main_heat_pump");
        };
        let Some(climate_cap) = climate
            .capabilities
            .iter()
            .find(|c| c.kind == CapabilityKind::ClimateControl)
        else {
            panic!("climate.main_heat_pump must advertise CapabilityKind::ClimateControl");
        };
        assert!(
            climate_cap
                .supported_commands
                .iter()
                .any(|c| c == "climate.set_comfort_mode")
        );
        assert!(
            !climate
                .capabilities
                .iter()
                .flat_map(|c| c.supported_commands.iter())
                .any(|c| c == "climate.set_comfort_profile")
        );

        let Some(ev) = resources
            .iter()
            .find(|r| r.external_id == "ev.wall_connector")
        else {
            panic!("missing ev.wall_connector");
        };
        let Some(ev_cap) = ev
            .capabilities
            .iter()
            .find(|c| c.kind == CapabilityKind::VehicleControl)
        else {
            panic!("ev.wall_connector must advertise CapabilityKind::VehicleControl");
        };
        assert!(
            ev_cap
                .supported_commands
                .iter()
                .any(|c| c == "vehicle.set_charge_limit")
        );

        let Ok(cmd_res) = provider
            .execute_command(
                inst,
                &json!({}),
                "climate.main_heat_pump",
                "climate.set_comfort_mode",
                &json!({ "comfort_mode": "sleep" }),
            )
            .await
        else {
            panic!("climate.set_comfort_mode should succeed");
        };
        assert!(cmd_res.confirmed);

        let Ok(ev_res) = provider
            .execute_command(
                inst,
                &json!({}),
                "ev.wall_connector",
                "vehicle.set_charge_limit",
                &json!({ "charge_limit_pct": 80 }),
            )
            .await
        else {
            panic!("vehicle.set_charge_limit should succeed");
        };
        assert!(ev_res.confirmed);
    }
}
