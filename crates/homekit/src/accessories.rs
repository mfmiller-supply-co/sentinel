//! HomeKit Accessory, Service, and Characteristic database mapping Sentinel resources
//! selectively into Apple Home without letting HomeKit dictate the domain model.

use sentinel_core::{AppleHomeMode, CapabilityKind, Resource, ResourceKind};
use sentinel_storage::HomeKitPublishedAccessory;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

/// Standard HAP accessory category numbers.
pub mod category {
    pub const BRIDGE: i32 = 2;
    pub const LIGHTBULB: i32 = 5;
    pub const OUTLET: i32 = 7;
    pub const SWITCH: i32 = 8;
    pub const THERMOSTAT: i32 = 9;
    pub const SENSOR: i32 = 10;
    pub const IP_CAMERA: i32 = 17;
    pub const VIDEO_DOORBELL: i32 = 18;
}

/// Recommended HomeKit category for a Sentinel resource (or None if not applicable / NativeDirect).
#[must_use]
pub fn recommended_category(resource: &Resource) -> Option<i32> {
    if matches!(
        resource.apple_home_mode,
        AppleHomeMode::NotApplicable | AppleHomeMode::NativeDirect
    ) {
        return None;
    }
    match resource.kind {
        ResourceKind::Doorbell => Some(category::VIDEO_DOORBELL),
        ResourceKind::Camera => Some(category::IP_CAMERA),
        ResourceKind::Floodlight | ResourceKind::Light => Some(category::LIGHTBULB),
        ResourceKind::Outlet => Some(category::OUTLET),
        ResourceKind::Switch => Some(category::SWITCH),
        ResourceKind::Thermostat => Some(category::THERMOSTAT),
        ResourceKind::Sensor => Some(category::SENSOR),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HapAccessory {
    pub aid: i32,
    pub services: Vec<HapService>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HapService {
    pub iid: u64,
    #[serde(rename = "type")]
    pub service_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary: Option<bool>,
    pub characteristics: Vec<HapCharacteristic>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HapCharacteristic {
    pub iid: u64,
    #[serde(rename = "type")]
    pub char_type: String,
    pub perms: Vec<String>,
    pub format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(rename = "minValue", skip_serializing_if = "Option::is_none")]
    pub min_value: Option<i64>,
    #[serde(rename = "maxValue", skip_serializing_if = "Option::is_none")]
    pub max_value: Option<i64>,
    #[serde(rename = "minStep", skip_serializing_if = "Option::is_none")]
    pub min_step: Option<i64>,
    #[serde(rename = "valid-values", skip_serializing_if = "Option::is_none")]
    pub valid_values: Option<Vec<i64>>,
}

#[must_use]
pub fn build_bridge_accessory(bridge_name: &str, serial: &str) -> HapAccessory {
    HapAccessory {
        aid: 1,
        services: vec![
            HapService {
                iid: 1,
                service_type: "3E".into(), // AccessoryInformation
                primary: None,
                characteristics: vec![
                    char_wo(2, "14", "bool"), // Identify (write-only per HAP R2 9.48)
                    char_ro(3, "20", "string", Some(json!("Sentinel"))),
                    char_ro(4, "21", "string", Some(json!("Control Plane Bridge"))),
                    char_ro(5, "23", "string", Some(json!(bridge_name))),
                    char_ro(6, "30", "string", Some(json!(serial))),
                    char_ro(7, "52", "string", Some(json!("0.1.0"))),
                ],
            },
            HapService {
                iid: 8,
                service_type: "A2".into(), // HAPProtocolInformation
                primary: None,
                characteristics: vec![char_ro(9, "37", "string", Some(json!("1.1.0")))],
            },
        ],
    }
}

/// Builds a HAP accessory definition for a selectively published Sentinel resource.
#[must_use]
pub fn build_resource_accessory(
    resource: &Resource,
    pub_rec: &HomeKitPublishedAccessory,
) -> HapAccessory {
    let mut services = vec![HapService {
        iid: 1,
        service_type: "3E".into(), // AccessoryInformation
        primary: None,
        characteristics: vec![
            char_wo(2, "14", "bool"),
            char_ro(
                3,
                "20",
                "string",
                Some(json!(
                    resource.manufacturer.as_deref().unwrap_or("Sentinel")
                )),
            ),
            char_ro(
                4,
                "21",
                "string",
                Some(json!(
                    resource.model.as_deref().unwrap_or("Bridged Resource")
                )),
            ),
            char_ro(5, "23", "string", Some(json!(resource.name))),
            char_ro(6, "30", "string", Some(json!(resource.id.to_string()))),
            char_ro(
                7,
                "52",
                "string",
                Some(json!(
                    resource.firmware_version.as_deref().unwrap_or("1.0.0")
                )),
            ),
        ],
    }];

    let mut next_iid = 10u64;

    if resource.has_capability(CapabilityKind::Streamable) {
        // Expose 2 CameraRTPStreamManagement (110) instances per HAP R2 camera profile
        // so Apple Home Hub and iPhone clients can negotiate streams concurrently.
        for stream_idx in 0..2 {
            services.push(HapService {
                iid: next_iid,
                service_type: "110".into(),
                primary: if stream_idx == 0 && !resource.has_capability(CapabilityKind::Doorbell) {
                    Some(true)
                } else {
                    None
                },
                characteristics: vec![
                    char_ro(
                        next_iid + 1,
                        "114",
                        "tlv8",
                        Some(json!(default_supported_video_tlv_b64())),
                    ), // SupportedVideoStreamConfiguration
                    char_ro(
                        next_iid + 2,
                        "115",
                        "tlv8",
                        Some(json!(default_supported_audio_tlv_b64())),
                    ), // SupportedAudioStreamConfiguration
                    char_ro(
                        next_iid + 3,
                        "116",
                        "tlv8",
                        Some(json!(default_supported_rtp_tlv_b64())),
                    ), // SupportedRTPConfiguration
                    char_rw(next_iid + 4, "117", "tlv8", Some(json!(""))), // SelectedRTPStreamConfiguration
                    char_rw(next_iid + 5, "118", "tlv8", Some(json!(""))), // SetupEndpoints
                    char_ev(
                        next_iid + 6,
                        "120",
                        "tlv8",
                        Some(json!(default_streaming_status_tlv_b64())),
                    ), // StreamingStatus (pr + ev required per HAP R2 Table 9-135)
                ],
            });
            next_iid += 10;
        }

        // Microphone (112) required for IP Cameras / Video Doorbells with audio
        services.push(HapService {
            iid: next_iid,
            service_type: "112".into(),
            primary: None,
            characteristics: vec![char_rw_ev(next_iid + 1, "11A", "bool", Some(json!(false)))], // Mute
        });
        next_iid += 10;

        // Speaker (113) for Doorbells / Two-Way Audio cameras
        if resource.has_capability(CapabilityKind::Doorbell)
            || resource.has_capability(CapabilityKind::TwoWayAudio)
        {
            services.push(HapService {
                iid: next_iid,
                service_type: "113".into(),
                primary: None,
                characteristics: vec![char_rw_ev(next_iid + 1, "11A", "bool", Some(json!(false)))], // Mute
            });
            next_iid += 10;
        }
    }

    if resource.has_capability(CapabilityKind::Doorbell) {
        // Doorbell (121) — primary service on Video Doorbells per HAP R2 Section 10.3
        let mut switch_ev = char_ev(next_iid + 1, "73", "uint8", Some(Value::Null));
        switch_ev.min_value = Some(0);
        switch_ev.max_value = Some(0);
        switch_ev.min_step = Some(1);
        switch_ev.valid_values = Some(vec![0]);
        services.push(HapService {
            iid: next_iid,
            service_type: "121".into(),
            primary: Some(true),
            characteristics: vec![switch_ev], // ProgrammableSwitchEvent
        });
        next_iid += 10;
    }

    if resource.has_capability(CapabilityKind::Switchable)
        || resource.has_capability(CapabilityKind::Floodlight)
    {
        let is_dimmable = resource.has_capability(CapabilityKind::Dimmable);
        let is_color = resource.has_capability(CapabilityKind::ColorControl);
        let is_color_temp = resource.has_capability(CapabilityKind::ColorTempControl);
        let is_light = is_dimmable
            || is_color
            || is_color_temp
            || matches!(
                resource.kind,
                ResourceKind::Light | ResourceKind::Floodlight
            );
        let on = resource
            .state
            .get("on")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let mut chars = vec![char_rw_ev(next_iid + 1, "25", "bool", Some(json!(on)))]; // On
        if is_dimmable {
            let brightness = resource
                .state
                .get("brightness")
                .and_then(Value::as_f64)
                .map(|v| v.round().clamp(0.0, 100.0) as i64)
                .unwrap_or(100);
            let mut br = char_rw_ev(next_iid + 2, "8", "int", Some(json!(brightness)));
            br.min_value = Some(0);
            br.max_value = Some(100);
            br.min_step = Some(1);
            chars.push(br); // Brightness
        }
        if is_color {
            let hue = resource
                .state
                .get("hue")
                .and_then(Value::as_f64)
                .unwrap_or(0.0)
                .clamp(0.0, 360.0);
            let mut h = char_rw_ev(next_iid + 3, "13", "float", Some(json!(hue)));
            h.min_value = Some(0);
            h.max_value = Some(360);
            h.min_step = Some(1);
            chars.push(h); // Hue

            let sat = resource
                .state
                .get("saturation")
                .and_then(Value::as_f64)
                .unwrap_or(0.0)
                .clamp(0.0, 100.0);
            let mut s = char_rw_ev(next_iid + 4, "2F", "float", Some(json!(sat)));
            s.min_value = Some(0);
            s.max_value = Some(100);
            s.min_step = Some(1);
            chars.push(s); // Saturation
        }
        if is_color_temp {
            let kelvin = resource
                .state
                .get("color_temp_k")
                .and_then(Value::as_f64)
                .unwrap_or(3000.0)
                .clamp(2000.0, 7142.0);
            let mireds = (1_000_000.0 / kelvin).round().clamp(140.0, 500.0) as i64;
            let mut ct = char_rw_ev(next_iid + 5, "CE", "uint32", Some(json!(mireds)));
            ct.min_value = Some(140);
            ct.max_value = Some(500);
            ct.min_step = Some(1);
            chars.push(ct); // ColorTemperature (mireds)
        }
        let has_media_primary = resource.has_capability(CapabilityKind::Streamable)
            || resource.has_capability(CapabilityKind::Doorbell);
        services.push(HapService {
            iid: next_iid,
            service_type: if is_light { "43" } else { "49" }.into(), // Lightbulb vs Switch
            primary: if !has_media_primary { Some(true) } else { None },
            characteristics: chars,
        });
        next_iid += 10;
    }

    if resource.has_capability(CapabilityKind::MotionSensing) {
        let detected = resource
            .state
            .get("motion_detected")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        services.push(HapService {
            iid: next_iid,
            service_type: "85".into(), // MotionSensor
            primary: None,
            characteristics: vec![
                char_ev(next_iid + 1, "22", "bool", Some(json!(detected))),
                char_ro(
                    next_iid + 2,
                    "23",
                    "string",
                    Some(json!(format!("{} Motion", resource.name))),
                ),
            ],
        });
        next_iid += 10;
    }

    if resource.has_capability(CapabilityKind::ContactSensing) {
        let open = resource
            .state
            .get("open")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        services.push(HapService {
            iid: next_iid,
            service_type: "80".into(), // ContactSensor
            primary: None,
            characteristics: vec![char_ev(
                next_iid + 1,
                "6A",
                "uint8",
                Some(json!(u8::from(open))),
            )],
        });
        next_iid += 10;
    }

    if resource.has_capability(CapabilityKind::TemperatureSensing)
        && let Some(temp) = resource.state.get("temperature_c").and_then(Value::as_f64)
    {
        services.push(HapService {
            iid: next_iid,
            service_type: "8A".into(), // TemperatureSensor
            primary: None,
            characteristics: vec![char_ev(next_iid + 1, "11", "float", Some(json!(temp)))],
        });
        next_iid += 10;
    }

    if resource.has_capability(CapabilityKind::BatteryMonitoring)
        && let Some(pct) = resource.state.get("battery_pct").and_then(Value::as_u64)
    {
        services.push(HapService {
            iid: next_iid,
            service_type: "96".into(), // BatteryService
            primary: None,
            characteristics: vec![
                char_ev(next_iid + 1, "68", "uint8", Some(json!(pct))),
                char_ev(next_iid + 2, "79", "uint8", Some(json!(u8::from(pct < 20)))),
            ],
        });
    }

    HapAccessory {
        aid: pub_rec.aid,
        services,
    }
}

fn char_wo(iid: u64, t: &str, fmt: &str) -> HapCharacteristic {
    HapCharacteristic {
        iid,
        char_type: t.into(),
        perms: vec!["pw".into()],
        format: fmt.into(),
        value: None,
        min_value: None,
        max_value: None,
        min_step: None,
        valid_values: None,
    }
}

fn char_ro(iid: u64, t: &str, fmt: &str, val: Option<Value>) -> HapCharacteristic {
    HapCharacteristic {
        iid,
        char_type: t.into(),
        perms: vec!["pr".into()],
        format: fmt.into(),
        value: val,
        min_value: None,
        max_value: None,
        min_step: None,
        valid_values: None,
    }
}

fn default_supported_video_tlv_b64() -> String {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    // HAP R2 Table 9-121: H.264 (0x00), Baseline/Main/High profiles, Levels 3.1/3.2/4.0,
    // Non-interleaved packetization, multiple standard HomeKit resolutions.
    let codec_params = crate::tlv8::encode(&[
        (0x01, &[0x00]), // Profile: Baseline
        (0x01, &[0x01]), // Profile: Main
        (0x01, &[0x02]), // Profile: High
        (0x02, &[0x00]), // Level: 3.1
        (0x02, &[0x01]), // Level: 3.2
        (0x02, &[0x02]), // Level: 4.0
        (0x03, &[0x00]), // Packetization Mode: Non-interleaved
    ]);
    let res_1080 = crate::tlv8::encode(&[
        (0x01, &1920u16.to_le_bytes()),
        (0x02, &1080u16.to_le_bytes()),
        (0x03, &[30u8]),
    ]);
    let res_720 = crate::tlv8::encode(&[
        (0x01, &1280u16.to_le_bytes()),
        (0x02, &720u16.to_le_bytes()),
        (0x03, &[30u8]),
    ]);
    let res_360 = crate::tlv8::encode(&[
        (0x01, &640u16.to_le_bytes()),
        (0x02, &360u16.to_le_bytes()),
        (0x03, &[30u8]),
    ]);
    let res_270 = crate::tlv8::encode(&[
        (0x01, &480u16.to_le_bytes()),
        (0x02, &270u16.to_le_bytes()),
        (0x03, &[15u8]),
    ]);
    let codec_cfg = crate::tlv8::encode(&[
        (0x01, &[0x00]), // H.264
        (0x02, &codec_params),
        (0x03, &res_1080),
        (0x03, &res_720),
        (0x03, &res_360),
        (0x03, &res_270),
    ]);
    STANDARD.encode(crate::tlv8::encode(&[(0x01, &codec_cfg)]))
}

fn default_supported_audio_tlv_b64() -> String {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    // HAP R2 Table 9-125: Opus (0x03), 1 channel, variable bitrate, 24kHz & 16kHz
    let opus_params = crate::tlv8::encode(&[
        (0x01, &[0x01]), // Channels: 1
        (0x02, &[0x00]), // Bit-rate: Variable
        (0x03, &[0x02]), // Sample rate: 24 kHz
        (0x03, &[0x01]), // Sample rate: 16 kHz
    ]);
    let opus_cfg = crate::tlv8::encode(&[(0x01, &[0x03]), (0x02, &opus_params)]);
    STANDARD.encode(crate::tlv8::encode(&[
        (0x01, &opus_cfg),
        (0x02, &[0x00]), // Comfort noise disabled
    ]))
}

fn default_supported_rtp_tlv_b64() -> String {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    // HAP R2 Table 9-130: SRTP Crypto Suite AES_CM_128_HMAC_SHA1_80 (0x00)
    STANDARD.encode(crate::tlv8::encode(&[(0x02, &[0x00])]))
}

fn default_streaming_status_tlv_b64() -> String {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    // HAP R2 Table 9-135: Status = Available (0x00)
    STANDARD.encode(crate::tlv8::encode(&[(0x01, &[0x00])]))
}

fn char_rw(iid: u64, t: &str, fmt: &str, val: Option<Value>) -> HapCharacteristic {
    HapCharacteristic {
        iid,
        char_type: t.into(),
        perms: vec!["pr".into(), "pw".into()],
        format: fmt.into(),
        value: val,
        min_value: None,
        max_value: None,
        min_step: None,
        valid_values: None,
    }
}

fn char_ev(iid: u64, t: &str, fmt: &str, val: Option<Value>) -> HapCharacteristic {
    HapCharacteristic {
        iid,
        char_type: t.into(),
        perms: vec!["pr".into(), "ev".into()],
        format: fmt.into(),
        value: val,
        min_value: None,
        max_value: None,
        min_step: None,
        valid_values: None,
    }
}

fn char_rw_ev(iid: u64, t: &str, fmt: &str, val: Option<Value>) -> HapCharacteristic {
    HapCharacteristic {
        iid,
        char_type: t.into(),
        perms: vec!["pr".into(), "pw".into(), "ev".into()],
        format: fmt.into(),
        value: val,
        min_value: None,
        max_value: None,
        min_step: None,
        valid_values: None,
    }
}
