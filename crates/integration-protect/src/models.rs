use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProtectConfig {
    /// Base URL of the local UniFi OS controller, e.g. "https://192.168.1.1".
    pub host: String,
    /// Official UniFi Protect local Integration API v1 key (X-API-Key), optional when using local username/password.
    #[serde(default)]
    pub api_key: Option<String>,
    /// Local UniFi OS administrator username (non-SSO local account).
    #[serde(default)]
    pub username: Option<String>,
    /// Local UniFi OS administrator password.
    #[serde(default)]
    pub password: Option<String>,
    /// Allow self-signed local controller certificates when no custom CA is configured.
    #[serde(default = "default_true")]
    pub accept_invalid_certs: bool,
    /// Optional request timeout in milliseconds.
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectBootstrap {
    #[serde(default)]
    pub nvr: Option<ProtectNvr>,
    #[serde(default)]
    pub cameras: Vec<ProtectCamera>,
    #[serde(default)]
    pub lights: Vec<ProtectLight>,
    #[serde(default)]
    pub sensors: Vec<ProtectSensor>,
    #[serde(default)]
    pub chimes: Vec<ProtectChime>,
}

fn default_true() -> bool {
    true
}

fn default_timeout() -> u64 {
    10_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectNvr {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub doorbells: Option<Value>,
    #[serde(default)]
    pub ports: Option<ProtectNvrPorts>,
    #[serde(
        default,
        alias = "power_w",
        alias = "powerWatts",
        alias = "poePower",
        alias = "poeWatts",
        alias = "powerDraw"
    )]
    pub power_w: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectNvrPorts {
    #[serde(default)]
    pub rtsp: Option<u16>,
    #[serde(default)]
    pub rtsps: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectCamera {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub model_key: Option<String>,
    #[serde(rename = "type", default)]
    pub device_type: Option<String>,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub is_motion_detected: bool,
    #[serde(default)]
    pub last_motion: Option<i64>,
    #[serde(default)]
    pub last_ring: Option<i64>,
    #[serde(default)]
    pub is_mic_enabled: bool,
    #[serde(default)]
    pub mic_volume: Option<u8>,
    #[serde(default)]
    pub video_mode: Option<String>,
    #[serde(default)]
    pub hdr_type: Option<String>,
    #[serde(default)]
    pub privacy_mode: Option<bool>,
    #[serde(default)]
    pub isp_settings: Option<ProtectIspSettings>,
    #[serde(default)]
    pub feature_flags: Option<ProtectCameraFeatures>,
    #[serde(default)]
    pub led_settings: Option<ProtectLedSettings>,
    #[serde(default)]
    pub osd_settings: Option<ProtectOsdSettings>,
    #[serde(default)]
    pub lcd_message: Option<ProtectLcdMessage>,
    #[serde(default)]
    pub speaker_settings: Option<ProtectSpeakerSettings>,
    #[serde(default)]
    pub talkback_settings: Option<ProtectTalkbackSettings>,
    #[serde(default)]
    pub active_patrol_slot: Option<i32>,
    #[serde(default)]
    pub channels: Vec<ProtectCameraChannel>,
    #[serde(
        default,
        alias = "power_w",
        alias = "powerWatts",
        alias = "poePower",
        alias = "poeWatts",
        alias = "powerDraw"
    )]
    pub power_w: Option<f64>,
    #[serde(default)]
    pub wired_connection_state: Option<ProtectWiredConnectionState>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectWiredConnectionState {
    #[serde(default, alias = "poe_power")]
    pub poe_power: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectLcdMessage {
    #[serde(rename = "type", default)]
    pub message_type: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub reset_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectSpeakerSettings {
    #[serde(default)]
    pub is_enabled: bool,
    #[serde(default)]
    pub are_system_sounds_enabled: bool,
    #[serde(default)]
    pub volume: u8,
    #[serde(
        default,
        alias = "power_w",
        alias = "powerWatts",
        alias = "poePower",
        alias = "poeWatts",
        alias = "powerDraw"
    )]
    pub power_w: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectTalkbackSettings {
    #[serde(default)]
    pub type_fmt: Option<String>,
    #[serde(default)]
    pub sampling_rate: Option<u32>,
    #[serde(default)]
    pub bits_per_sample: Option<u8>,
    #[serde(default)]
    pub channels: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectTalkbackSession {
    pub url: String,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub sampling_rate: Option<u32>,
    #[serde(default)]
    pub bits_per_sample: Option<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectCameraChannel {
    #[serde(default)]
    pub id: u8,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub is_rtsp_enabled: bool,
    #[serde(default)]
    pub rtsp_alias: Option<String>,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub fps: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectCameraFeatures {
    #[serde(default)]
    pub has_speaker: bool,
    #[serde(default)]
    pub has_chime: bool,
    #[serde(default)]
    pub has_lcd_screen: bool,
    #[serde(default)]
    pub has_package_camera: bool,
    #[serde(default)]
    pub smart_detect_types: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectIspSettings {
    #[serde(default)]
    pub ir_led_mode: Option<String>,
    #[serde(default)]
    pub icr_sensitivity: Option<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectLedSettings {
    #[serde(default)]
    pub is_enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectOsdSettings {
    #[serde(default)]
    pub is_name_enabled: bool,
    #[serde(default)]
    pub is_date_enabled: bool,
    #[serde(default)]
    pub is_logo_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectLight {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub is_light_on: bool,
    #[serde(default)]
    pub is_pir_motion_detected: bool,
    #[serde(default)]
    pub light_device_settings: Option<ProtectLightSettings>,
    #[serde(
        default,
        alias = "power_w",
        alias = "powerWatts",
        alias = "poePower",
        alias = "poeWatts",
        alias = "powerDraw"
    )]
    pub power_w: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectLightSettings {
    #[serde(default)]
    pub led_level: u8,
    #[serde(default)]
    pub pir_duration: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectSensor {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub is_opened: Option<bool>,
    #[serde(default)]
    pub is_motion_detected: bool,
    #[serde(default)]
    pub battery_status: Option<ProtectBatteryStatus>,
    #[serde(default)]
    pub stats: Option<ProtectSensorStats>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectBatteryStatus {
    #[serde(default)]
    pub percentage: Option<u8>,
    #[serde(default)]
    pub is_low: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectSensorStats {
    #[serde(default)]
    pub temperature: Option<ProtectMetricValue>,
    #[serde(default)]
    pub humidity: Option<ProtectMetricValue>,
    #[serde(default)]
    pub light: Option<ProtectMetricValue>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectMetricValue {
    #[serde(default)]
    pub value: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectChime {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub volume: u8,
    #[serde(
        default,
        alias = "power_w",
        alias = "powerWatts",
        alias = "poePower",
        alias = "poeWatts",
        alias = "powerDraw"
    )]
    pub power_w: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectRtspStreams {
    #[serde(default)]
    pub high: Option<String>,
    #[serde(default)]
    pub medium: Option<String>,
    #[serde(default)]
    pub low: Option<String>,
    #[serde(default)]
    pub package: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectWsMessage {
    #[serde(rename = "type")]
    pub msg_type: String,
    pub item: Value,
}
