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
        ResourceKind::Appliance => {
            if resource.has_capability(CapabilityKind::Dimmable)
                || resource.has_capability(CapabilityKind::ColorControl)
                || resource.has_capability(CapabilityKind::ColorTempControl)
            {
                Some(category::LIGHTBULB)
            } else if resource.has_capability(CapabilityKind::Switchable)
                || resource.has_capability(CapabilityKind::SoundMachine)
            {
                Some(category::SWITCH)
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Sanitizes an accessory or service name to strictly comply with Apple HomeKit (`homed`)
/// naming rules (HAP R2 Section 9.62): names must start and end with an alphanumeric character
/// and only contain letters, numbers, spaces, apostrophes, hyphens, and periods.
/// Trailing punctuation like `"Freddy'"` causes iOS Home to silently reject (`HMError 53`)
/// bridged accessories.
#[must_use]
pub fn sanitize_hap_name(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || matches!(ch, ' ' | '\'' | '-' | '.') {
                ch
            } else {
                ' '
            }
        })
        .collect();
    let collapsed = filtered.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|ch: char| !ch.is_alphanumeric());
    if trimmed.is_empty() {
        "Accessory".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

/// Returns a clear, HAP-compliant display name for a bridged resource.
#[must_use]
pub fn hap_display_name(resource: &Resource) -> String {
    let clean = sanitize_hap_name(&resource.name);
    let is_sound_machine = resource.has_capability(CapabilityKind::SoundMachine)
        || resource
            .state
            .get("appliance_type")
            .and_then(Value::as_str)
            .is_some_and(|t| t == "sound_machine");
    if is_sound_machine {
        let lower = clean.to_ascii_lowercase();
        if lower.contains("sound machine") {
            return clean;
        }
        if let Some(mfr) = resource
            .manufacturer
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
        {
            if !lower.contains(&mfr.to_ascii_lowercase()) {
                return sanitize_hap_name(&format!("{clean} {mfr}"));
            }
            return clean;
        }
        return sanitize_hap_name(&format!("{clean} Sound Machine"));
    }
    clean
}

/// Converts an `[r, g, b]` (`0..=255`) triplet into `(hue 0..=360, saturation 0..=100)`.
#[must_use]
pub fn rgb_to_hs(r: f64, g: f64, b: f64) -> (f64, f64) {
    let rn = (r / 255.0).clamp(0.0, 1.0);
    let gn = (g / 255.0).clamp(0.0, 1.0);
    let bn = (b / 255.0).clamp(0.0, 1.0);
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let delta = max - min;
    let hue = if delta <= f64::EPSILON {
        0.0
    } else if (max - rn).abs() <= f64::EPSILON {
        60.0 * (((gn - bn) / delta).rem_euclid(6.0))
    } else if (max - gn).abs() <= f64::EPSILON {
        60.0 * (((bn - rn) / delta) + 2.0)
    } else {
        60.0 * (((rn - gn) / delta) + 4.0)
    };
    let sat = if max <= f64::EPSILON {
        0.0
    } else {
        (delta / max) * 100.0
    };
    (hue.clamp(0.0, 360.0), sat.clamp(0.0, 100.0))
}

/// Extracts `(hue, saturation)` from resource state, falling back to `state.rgb` (`[r, g, b]`)
/// when sound-machine or appliance providers store RGB rather than HSV.
#[must_use]
pub fn extract_state_hs(state: &Value) -> (f64, f64) {
    let direct_hue = state.get("hue").and_then(Value::as_f64);
    let direct_sat = state.get("saturation").and_then(Value::as_f64);
    if let (Some(h), Some(s)) = (direct_hue, direct_sat) {
        return (h.clamp(0.0, 360.0), s.clamp(0.0, 100.0));
    }
    if let Some(arr) = state.get("rgb").and_then(Value::as_array)
        && arr.len() >= 3
        && let (Some(r), Some(g), Some(b)) = (arr[0].as_f64(), arr[1].as_f64(), arr[2].as_f64())
    {
        let (h, s) = rgb_to_hs(r, g, b);
        return (
            direct_hue.unwrap_or(h).clamp(0.0, 360.0),
            direct_sat.unwrap_or(s).clamp(0.0, 100.0),
        );
    }
    (
        direct_hue.unwrap_or(0.0).clamp(0.0, 360.0),
        direct_sat.unwrap_or(0.0).clamp(0.0, 100.0),
    )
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
    let display_name = hap_display_name(resource);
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
            char_ro(5, "23", "string", Some(json!(display_name))),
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
        || resource.has_capability(CapabilityKind::SoundMachine)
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
            let (hue, sat) = extract_state_hs(&resource.state);
            let mut h = char_rw_ev(next_iid + 3, "13", "float", Some(json!(hue.round())));
            h.min_value = Some(0);
            h.max_value = Some(360);
            h.min_step = Some(1);
            chars.push(h); // Hue

            let mut s = char_rw_ev(next_iid + 4, "2F", "float", Some(json!(sat.round())));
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
        chars.push(char_ro(
            next_iid + 6,
            "23",
            "string",
            Some(json!(display_name)),
        )); // Name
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
                    Some(json!(sanitize_hap_name(&format!("{display_name} Motion")))),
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
        && let Some(temp) = resource
            .state
            .get("temperature_c")
            .and_then(Value::as_f64)
            .or_else(|| {
                resource
                    .state
                    .get("temp_f")
                    .and_then(Value::as_f64)
                    .map(|f| (f - 32.0) * 5.0 / 9.0)
            })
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

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use sentinel_core::{
        Capability, IntegrationInstanceId, ResourceHealth, ResourceId, TrustState,
    };
    use std::collections::BTreeMap;

    #[test]
    fn sanitize_hap_name_strips_trailing_apostrophe() {
        assert_eq!(sanitize_hap_name("Nursery'"), "Nursery");
        assert_eq!(sanitize_hap_name("Kid's Lamp"), "Kid's Lamp");
        assert_eq!(sanitize_hap_name("  ---  "), "Accessory");
        assert_eq!(sanitize_hap_name("Front Doorbell!"), "Front Doorbell");
    }

    #[test]
    fn hatch_sound_machine_builds_valid_hap_lightbulb_accessory() {
        let now = Utc::now();
        let res = Resource {
            id: ResourceId::new(),
            integration_instance_id: IntegrationInstanceId::new(),
            external_id: "08:A6:F7:00:11:22-riot".into(),
            kind: ResourceKind::Appliance,
            name: "Nursery'".into(),
            manufacturer: Some("Hatch".into()),
            model: Some("Hatch Rest (2nd Gen)".into()),
            firmware_version: None,
            trust_state: TrustState::Authorized,
            apple_home_mode: AppleHomeMode::BridgedBySentinel,
            capabilities: vec![
                Capability::new(CapabilityKind::SoundMachine).with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
                Capability::new(CapabilityKind::ColorControl).with_commands(["light.set_color"]),
            ],
            state: json!({
                "appliance_type": "sound_machine",
                "on": true,
                "brightness": 35,
                "rgb": [255, 170, 90]
            }),
            metadata: BTreeMap::new(),
            health: ResourceHealth::Healthy,
            last_seen_at: Some(now),
            created_at: now,
            updated_at: now,
        };
        assert_eq!(recommended_category(&res), Some(category::LIGHTBULB));

        let pub_rec = HomeKitPublishedAccessory {
            resource_id: res.id,
            aid: 10,
            category: category::LIGHTBULB,
            published: true,
            metadata: json!({}),
            created_at: now,
        };
        let acc = build_resource_accessory(&res, &pub_rec);
        assert_eq!(acc.aid, 10);
        // AccessoryInformation name must be HAP-valid (no trailing apostrophe) & clear
        let Some(info) = acc.services.iter().find(|s| s.service_type == "3E") else {
            panic!("missing AccessoryInformation service");
        };
        let Some(name_char) = info.characteristics.iter().find(|c| c.char_type == "23") else {
            panic!("missing Name characteristic");
        };
        assert_eq!(name_char.value, Some(json!("Nursery Hatch")));

        // Primary Lightbulb service has On, Brightness, Hue, Saturation, Name with unique IIDs
        let Some(bulb) = acc.services.iter().find(|s| s.service_type == "43") else {
            panic!("missing Lightbulb service");
        };
        assert_eq!(bulb.primary, Some(true));
        let mut seen_iids = std::collections::HashSet::new();
        for svc in &acc.services {
            assert!(
                seen_iids.insert(svc.iid),
                "duplicate service iid {}",
                svc.iid
            );
            for ch in &svc.characteristics {
                assert!(seen_iids.insert(ch.iid), "duplicate char iid {}", ch.iid);
            }
        }
        let Some(hue) = bulb
            .characteristics
            .iter()
            .find(|c| c.char_type == "13")
            .and_then(|c| c.value.as_ref()?.as_f64())
        else {
            panic!("missing Hue characteristic");
        };
        let Some(sat) = bulb
            .characteristics
            .iter()
            .find(|c| c.char_type == "2F")
            .and_then(|c| c.value.as_ref()?.as_f64())
        else {
            panic!("missing Saturation characteristic");
        };
        assert!(
            hue > 20.0 && hue < 40.0,
            "expected warm orange hue, got {hue}"
        );
        assert!(
            sat > 50.0 && sat < 80.0,
            "expected warm orange sat, got {sat}"
        );
    }

    #[test]
    fn sound_machine_capability_builds_hap_accessory_without_vendor_strings() {
        let now = Utc::now();
        let res = Resource {
            id: ResourceId::new(),
            integration_instance_id: IntegrationInstanceId::new(),
            external_id: "sm-01".into(),
            kind: ResourceKind::Appliance,
            name: "Bedroom'".into(),
            manufacturer: None,
            model: None,
            firmware_version: None,
            trust_state: TrustState::Authorized,
            apple_home_mode: AppleHomeMode::BridgedBySentinel,
            capabilities: vec![
                Capability::new(CapabilityKind::SoundMachine).with_commands(["appliance.control"]),
            ],
            state: json!({ "on": true }),
            metadata: BTreeMap::new(),
            health: ResourceHealth::Healthy,
            last_seen_at: Some(now),
            created_at: now,
            updated_at: now,
        };
        assert_eq!(recommended_category(&res), Some(category::SWITCH));
        assert_eq!(hap_display_name(&res), "Bedroom Sound Machine");

        let pub_rec = HomeKitPublishedAccessory {
            resource_id: res.id,
            aid: 11,
            category: category::SWITCH,
            published: true,
            metadata: json!({}),
            created_at: now,
        };
        let acc = build_resource_accessory(&res, &pub_rec);
        let switch_svc = acc.services.iter().find(|s| s.service_type == "49");
        assert!(switch_svc.is_some());
    }
}
