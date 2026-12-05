//! Native pure-Rust Hatch Rest / Rest+ / Rest 2nd Gen / Rest Mini / Restore provider.
//!
//! Authenticates with Hatch Cloud (`data.hatchbaby.com`), exchanges the Cognito OpenID token
//! for temporary AWS STS credentials, and reads/updates AWS IoT Core Device Shadows directly
//! over HTTPS signed with pure-Rust AWS SigV4 (zero Python or external SDKs required).

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

const HATCH_API_BASE: &str = "https://data.hatchbaby.com";
const MAX_IOT_VAL: f64 = 65_535.0;
const NO_COLOR_ID: i64 = 9998;
const CUSTOM_COLOR_ID: i64 = 9999;
const NO_SOUND_ID: i64 = 19998;
const RIOT_FLAG_CLOCK_ON: i64 = 1 << 0;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HatchRestConfig {
    pub email: String,
    pub password: String,
    #[serde(default = "default_poll_seconds")]
    pub poll_interval_seconds: u64,
}

fn default_poll_seconds() -> u64 {
    30
}

#[derive(Debug, Clone)]
struct AwsSession {
    auth_token: String,
    region: String,
    endpoint: String,
    access_key: String,
    secret_key: String,
    session_token: String,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
struct HatchDeviceMeta {
    name: String,
    thing_name: String,
    mac: String,
    product: String,
    favorites: Vec<HatchFavorite>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HatchFavorite {
    id: i64,
    name: String,
    active: bool,
}

// ── Sound Track Tables (exact Hatch IDs & URLs) ──────────────────────────────

struct RiotSoundDef {
    key: &'static str,
    label: &'static str,
    id: i64,
    url: &'static str,
}

const RIOT_SOUNDS: &[RiotSoundDef] = &[
    RiotSoundDef {
        key: "white_noise",
        label: "White Noise",
        id: 10137,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/2XkUiUT4vu1E69WMT3bxPo/099169855661de3b439135ad2fbd8098/003_pinknoise16.wav",
    },
    RiotSoundDef {
        key: "brown_noise",
        label: "Brown Noise",
        id: 10200,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/Bqk8q7mjFcSa8B1Ovgllp/e9701ae7df057a31b89a4cd2830ef0dc/Brown_Noise_2_20210412.wav",
    },
    RiotSoundDef {
        key: "ocean",
        label: "Ocean",
        id: 10138,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/3R5xnLn3hFpC6LGyDemp2U/15bab94907d16d34aaf5ce3cf5f27624/Crashing_Ocean_Waves_20210412.wav",
    },
    RiotSoundDef {
        key: "rain",
        label: "Rain",
        id: 10139,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/2K1xgB9CuO4tWuIxAOQ9p3/0d70a8f8b39d9f35c775f4e83923228f/Steady_Rain_20210412.wav",
    },
    RiotSoundDef {
        key: "thunderstorm",
        label: "Thunderstorm",
        id: 10146,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/6orVWuV5mD15gNXHrBMgk4/ec9c0dab057698072870efc72d8d41fa/Thunderstorm_20210412.wav",
    },
    RiotSoundDef {
        key: "water",
        label: "Water",
        id: 10142,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/6SZPz15cBTaKWiXEtH2hwh/93f26a88f355bf4ca57f2a24fd6af510/002_waterstreamsmallclose16.wav",
    },
    RiotSoundDef {
        key: "wind",
        label: "Wind",
        id: 10141,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/6PG39YsVGqAE8CXdUZ2LJV/e869572e1a7423c086dfcaedda33a868/006_wind16.wav",
    },
    RiotSoundDef {
        key: "heartbeat",
        label: "Heartbeat",
        id: 10144,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/2DydcI6HZ5KsqtnLWlSoNr/f2e93d60ffa12cf5fb303ed010e5df1d/001_heartbeat.wav",
    },
    RiotSoundDef {
        key: "dryer",
        label: "Dryer",
        id: 10143,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/4BsUei9xw0Qd1qrLOiPUCg/dc159c335c3fefa5c684b75e155eeed3/004_dryerclothes16.wav",
    },
    RiotSoundDef {
        key: "fan",
        label: "Fan",
        id: 10145,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/ndDbe0uTgVEiTBukiSIVP/14aede254b6bbfcff108c18b76d75f6a/FanNoise_20191122.wav",
    },
    RiotSoundDef {
        key: "crickets",
        label: "Crickets",
        id: 10148,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/5X1S7xtEHyZab67wRbsEda/92f8bc6c927a384bd2262ebc6999465a/010_crickets16.wav",
    },
    RiotSoundDef {
        key: "birds",
        label: "Birds",
        id: 10140,
        url: "https://assets.ctfassets.net/hlsdh3zwyrtx/4e92a25d05a28/009_birds16.wav",
    },
];

fn rest_plus_sound_id(key: &str) -> Option<i64> {
    match key {
        "none" | "off" => Some(0),
        "water" | "stream" => Some(2),
        "white_noise" | "pink_noise" | "brown_noise" => Some(3),
        "dryer" => Some(4),
        "ocean" => Some(5),
        "wind" | "fan" => Some(6),
        "rain" | "thunderstorm" => Some(7),
        "birds" | "bird" => Some(9),
        "crickets" => Some(10),
        "brahms" | "lullaby" => Some(11),
        "twinkle" => Some(13),
        "rock_a_bye" => Some(14),
        _ => None,
    }
}

fn rest_plus_sound_label(id: i64) -> &'static str {
    match id {
        0 => "Off",
        2 => "Stream",
        3 => "Pink Noise",
        4 => "Dryer",
        5 => "Ocean",
        6 => "Wind",
        7 => "Rain",
        9 => "Birds",
        10 => "Crickets",
        11 => "Brahms",
        13 => "Twinkle",
        14 => "Rock-a-Bye",
        _ => "Playing",
    }
}

fn rest_mini_sound_id(key: &str) -> Option<i64> {
    match key {
        "none" | "off" => Some(0),
        "heartbeat" => Some(10124),
        "water" => Some(10125),
        "white_noise" | "brown_noise" => Some(10126),
        "dryer" => Some(10127),
        "ocean" => Some(10128),
        "wind" | "fan" => Some(10129),
        "rain" | "thunderstorm" => Some(10130),
        "birds" => Some(10131),
        _ => None,
    }
}

fn rest_mini_sound_label(id: i64) -> &'static str {
    match id {
        0 => "Off",
        10124 => "Heartbeat",
        10125 => "Water",
        10126 => "White Noise",
        10127 => "Dryer",
        10128 => "Ocean",
        10129 => "Wind",
        10130 => "Rain",
        10131 => "Birds",
        _ => "Playing",
    }
}

fn riot_sound_label(id: i64) -> String {
    if id == NO_SOUND_ID || id == 0 {
        return "Off".to_string();
    }
    RIOT_SOUNDS
        .iter()
        .find(|s| s.id == id)
        .map(|s| s.label.to_string())
        .unwrap_or_else(|| format!("Track #{id}"))
}

fn normalize_sound_key(raw: &str) -> String {
    let l = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
    match l.as_str() {
        "white" | "whitenoise" | "noise" | "pink" | "pink_noise" => "white_noise".into(),
        "brown" | "brownnoise" => "brown_noise".into(),
        "waves" | "sea" | "ocean_waves" => "ocean".into(),
        "thunder" | "storm" => "thunderstorm".into(),
        "stream" | "creek" => "water".into(),
        "heart" => "heartbeat".into(),
        "bird" => "birds".into(),
        "off" | "stop" | "mute" | "silent" => "none".into(),
        other => other.to_string(),
    }
}

fn pct_to_iot(pct: u8) -> i64 {
    let clamped = f64::from(pct.min(100));
    ((clamped / 100.0) * MAX_IOT_VAL).round() as i64
}

fn iot_to_pct(val: i64) -> u8 {
    let clamped = (val as f64).clamp(0.0, MAX_IOT_VAL);
    ((clamped / MAX_IOT_VAL) * 100.0).round() as u8
}

fn u8_to_iot(val: u8) -> i64 {
    ((f64::from(val) / 255.0) * MAX_IOT_VAL).round() as i64
}

fn iot_to_u8(val: i64) -> u8 {
    let clamped = (val as f64).clamp(0.0, MAX_IOT_VAL);
    ((clamped / MAX_IOT_VAL) * 255.0).round() as u8
}

fn hsv_to_rgb(hue_deg: f64, sat_pct: f64) -> (u8, u8, u8) {
    let h = hue_deg.rem_euclid(360.0) / 60.0;
    let s = (sat_pct / 100.0).clamp(0.0, 1.0);
    let c = s;
    let x = c * (1.0 - ((h % 2.0) - 1.0).abs());
    let (r1, g1, b1) = match h as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = 1.0 - c;
    (
        ((r1 + m) * 255.0).round() as u8,
        ((g1 + m) * 255.0).round() as u8,
        ((b1 + m) * 255.0).round() as u8,
    )
}

// ── Pure-Rust HMAC-SHA256 & AWS SigV4 Signer (zero extra crates!) ────────────

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        let hashed = Sha256::digest(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

#[allow(clippy::too_many_arguments)]
fn build_aws_sigv4_headers(
    method: &str,
    host: &str,
    canonical_uri: &str,
    body: &[u8],
    region: &str,
    service: &str,
    access_key: &str,
    secret_key: &str,
    session_token: &str,
    amz_date: &str,
) -> Vec<(String, String)> {
    let date_stamp = &amz_date[..8];
    let payload_hash = sha256_hex(body);

    let canonical_headers = format!(
        "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\nx-amz-security-token:{session_token}\n"
    );
    let signed_headers = "host;x-amz-content-sha256;x-amz-date;x-amz-security-token";
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );

    let credential_scope = format!("{date_stamp}/{region}/{service}/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let k_date = hmac_sha256(
        format!("AWS4{secret_key}").as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );

    vec![
        ("Authorization".to_string(), authorization),
        ("x-amz-date".to_string(), amz_date.to_string()),
        ("x-amz-content-sha256".to_string(), payload_hash),
        (
            "x-amz-security-token".to_string(),
            session_token.to_string(),
        ),
    ]
}

// ── Shadow State Normalization ───────────────────────────────────────────────

fn parse_hatch_shadow(meta: &HatchDeviceMeta, shadow: &Value) -> Value {
    let reported = shadow
        .pointer("/state/reported")
        .or_else(|| shadow.pointer("/state/desired"))
        .unwrap_or(shadow);

    let reachable = reported
        .get("connected")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let firmware = reported
        .pointer("/deviceInfo/f")
        .and_then(Value::as_str)
        .map(str::to_string);
    let battery_level = reported
        .pointer("/deviceInfo/b")
        .or_else(|| reported.get("batteryLevel"))
        .and_then(Value::as_i64);
    let charging_status = reported.get("chargingStatus").and_then(Value::as_i64);
    let toddler_lock = reported
        .get("toddlerLockOn")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let product = meta.product.as_str();
    let (is_playing, is_light_on, sound_id, sound_name, volume, brightness, rgb, clock_on) =
        if product == "restPlus" {
            let powered = reported
                .get("isPowered")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let track_id = reported
                .pointer("/a/t")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let vol = reported
                .pointer("/a/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let r = reported
                .pointer("/c/r")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(255);
            let g = reported
                .pointer("/c/g")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(180);
            let b = reported
                .pointer("/c/b")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(100);
            let bri = reported
                .pointer("/c/i")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let playing = powered && track_id > 0;
            let light_on = powered && bri > 0;
            (
                playing,
                light_on,
                track_id,
                rest_plus_sound_label(track_id).to_string(),
                vol,
                bri,
                [r, g, b],
                false,
            )
        } else if product == "restMini" {
            let playing_str = reported
                .pointer("/current/playing")
                .and_then(Value::as_str)
                .unwrap_or("none");
            let track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let playing = playing_str != "none" && track_id > 0;
            (
                playing,
                false,
                track_id,
                rest_mini_sound_label(track_id).to_string(),
                vol,
                0,
                [0, 0, 0],
                false,
            )
        } else {
            // Rest 2nd Gen (riot / riotPlus), Rest Baby, Restore IoT / V4 / V5
            let playing_str = reported
                .pointer("/current/playing")
                .and_then(Value::as_str)
                .unwrap_or("none");
            let track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64)
                .unwrap_or(NO_SOUND_ID);
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let color_id = reported
                .pointer("/current/color/id")
                .and_then(Value::as_i64)
                .unwrap_or(NO_COLOR_ID);
            let r = reported
                .pointer("/current/color/r")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(255);
            let g = reported
                .pointer("/current/color/g")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(170);
            let b = reported
                .pointer("/current/color/b")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(90);
            let bri = reported
                .pointer("/current/color/i")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let flags = reported
                .pointer("/clock/flags")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let playing = playing_str != "none" && track_id != NO_SOUND_ID && track_id != 0;
            let light_on = playing_str != "none" && color_id != NO_COLOR_ID && color_id != 0;
            (
                playing,
                light_on,
                track_id,
                riot_sound_label(track_id),
                vol,
                bri,
                [r, g, b],
                (flags & RIOT_FLAG_CLOCK_ON) != 0,
            )
        };

    let is_on = is_playing || is_light_on;
    let program_name = if is_playing {
        format!("{sound_name} · {volume}%")
    } else if is_light_on {
        format!("Nightlight · {brightness}%")
    } else {
        "Standby".to_string()
    };

    let available_sounds: Vec<Value> = RIOT_SOUNDS
        .iter()
        .map(|s| json!({ "key": s.key, "label": s.label }))
        .collect();

    json!({
        "on": is_on,
        "reachable": reachable,
        "appliance_type": "sound_machine",
        "operation_state": if is_on { "running" } else { "idle" },
        "program_name": program_name,
        "product": meta.product,
        "is_playing": is_playing,
        "is_light_on": is_light_on,
        "sound_id": sound_id,
        "sound_name": sound_name,
        "volume": volume,
        "brightness": brightness,
        "rgb": rgb,
        "battery_level": battery_level,
        "charging_status": charging_status,
        "toddler_lock": toddler_lock,
        "clock_on": clock_on,
        "firmware_version": firmware,
        "favorites": meta.favorites,
        "available_sounds": available_sounds,
    })
}

fn product_display_model(product: &str) -> &'static str {
    match product {
        "riot" => "Hatch Rest (2nd Gen)",
        "riotPlus" => "Hatch Rest+ (2nd Gen)",
        "restPlus" => "Hatch Rest+",
        "restMini" => "Hatch Rest Mini",
        "restBaby" => "Hatch Rest Baby",
        "restore" | "restoreIot" => "Hatch Restore",
        "restoreV4" => "Hatch Restore 2",
        "restoreV5" => "Hatch Restore 3",
        _ => "Hatch Rest",
    }
}

// ── Hatch Provider Implementation ────────────────────────────────────────────

#[derive(Clone)]
pub struct HatchRestProvider {
    http: Client,
    sessions: Arc<RwLock<HashMap<IntegrationInstanceId, AwsSession>>>,
    devices: Arc<RwLock<HashMap<IntegrationInstanceId, Vec<HatchDeviceMeta>>>>,
}

impl Default for HatchRestProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl HatchRestProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent("hatch_rest_api")
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            devices: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    async fn ensure_session(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &HatchRestConfig,
    ) -> IntegrationResult<AwsSession> {
        {
            let guard = self.sessions.read().await;
            if let Some(sess) = guard.get(&instance_id)
                && Instant::now() < sess.expires_at
            {
                return Ok(sess.clone());
            }
        }

        // 1. Login to Hatch Cloud
        let login_res = self
            .http
            .post(format!("{HATCH_API_BASE}/public/v1/login"))
            .json(&json!({
                "email": cfg.email.trim(),
                "password": cfg.password,
            }))
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch login network error: {e}"))
            })?;
        let login_json: Value = login_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch login parse error: {e}")))?;
        if login_json.get("status").and_then(Value::as_str) != Some("success") {
            let msg = login_json
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Invalid Hatch email or password");
            return Err(IntegrationError::AuthFailed(format!(
                "Hatch login failed: {msg}"
            )));
        }
        let auth_token = login_json
            .get("token")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Hatch login returned no token".into()))?
            .to_string();

        // 2. Fetch AWS IoT Cognito token & endpoint
        let tok_res = self
            .http
            .get(format!(
                "{HATCH_API_BASE}/service/app/restPlus/token/v1/fetch"
            ))
            .header("X-HatchBaby-Auth", &auth_token)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch AWS token error: {e}"))
            })?;
        let tok_json: Value = tok_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch AWS token parse: {e}")))?;
        let payload = tok_json
            .get("payload")
            .ok_or_else(|| IntegrationError::Upstream("Hatch AWS token missing payload".into()))?;
        let region = payload
            .get("region")
            .and_then(Value::as_str)
            .unwrap_or("us-east-1")
            .to_string();
        let identity_id = payload
            .get("identityId")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing identityId".into()))?
            .to_string();
        let aws_token = payload
            .get("token")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing Cognito token".into()))?
            .to_string();
        let endpoint = payload
            .get("endpoint")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing IoT endpoint".into()))?
            .trim_start_matches("https://")
            .trim_end_matches('/')
            .to_string();

        // 3. Exchange Cognito OpenID token for temporary AWS STS credentials
        let cog_url = format!("https://cognito-identity.{region}.amazonaws.com");
        let cog_res = self
            .http
            .post(&cog_url)
            .header("Content-Type", "application/x-amz-json-1.1")
            .header(
                "X-Amz-Target",
                "AWSCognitoIdentityService.GetCredentialsForIdentity",
            )
            .json(&json!({
                "IdentityId": identity_id,
                "Logins": {
                    "cognito-identity.amazonaws.com": aws_token,
                }
            }))
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(format!("AWS Cognito error: {e}")))?;
        let cog_json: Value = cog_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("AWS Cognito parse error: {e}")))?;
        let creds = cog_json.get("Credentials").ok_or_else(|| {
            IntegrationError::AuthFailed("AWS Cognito returned no Credentials".into())
        })?;
        let access_key = creds
            .get("AccessKeyId")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS AccessKeyId".into()))?
            .to_string();
        let secret_key = creds
            .get("SecretKey")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS SecretKey".into()))?
            .to_string();
        let session_token = creds
            .get("SessionToken")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS SessionToken".into()))?
            .to_string();

        let sess = AwsSession {
            auth_token,
            region,
            endpoint,
            access_key,
            secret_key,
            session_token,
            expires_at: Instant::now() + Duration::from_secs(45 * 60),
        };
        self.sessions
            .write()
            .await
            .insert(instance_id, sess.clone());
        Ok(sess)
    }

    async fn fetch_account_devices(
        &self,
        auth_token: &str,
    ) -> IntegrationResult<Vec<HatchDeviceMeta>> {
        let products = [
            "restMini",
            "restPlus",
            "riot",
            "riotPlus",
            "restBaby",
            "restore",
            "restoreIot",
            "restoreV4",
            "restoreV5",
        ];
        let query: Vec<(&str, &str)> = products.iter().map(|p| ("iotProducts", *p)).collect();
        let res = self
            .http
            .get(format!("{HATCH_API_BASE}/service/app/iotDevice/v2/fetch"))
            .header("X-HatchBaby-Auth", auth_token)
            .query(&query)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch device list error: {e}"))
            })?;
        let body: Value = res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch device list parse: {e}")))?;
        let arr = body
            .get("payload")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut out = Vec::new();
        for item in arr {
            let Some(thing_name) = item.get("thingName").and_then(Value::as_str) else {
                continue;
            };
            let mac = item
                .get("macAddress")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Hatch Rest")
                .to_string();
            let product = item
                .get("product")
                .and_then(Value::as_str)
                .unwrap_or("riot")
                .to_string();

            // Fetch saved favorites best-effort for IoT models
            let mut favorites = Vec::new();
            if !mac.is_empty()
                && product != "restPlus"
                && product != "restMini"
                && let Ok(fav_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v2/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str())])
                    .send()
                    .await
                && let Ok(fav_json) = fav_res.json::<Value>().await
                && let Some(fav_arr) = fav_json.get("payload").and_then(Value::as_array)
            {
                for f in fav_arr {
                    if let (Some(id), Some(fname)) = (
                        f.get("id").and_then(Value::as_i64),
                        f.get("name").and_then(Value::as_str),
                    ) {
                        favorites.push(HatchFavorite {
                            id,
                            name: fname.to_string(),
                            active: f.get("active").and_then(Value::as_bool).unwrap_or(true),
                        });
                    }
                }
            }

            out.push(HatchDeviceMeta {
                name,
                thing_name: thing_name.to_string(),
                mac,
                product,
                favorites,
            });
        }
        Ok(out)
    }

    async fn get_shadow(&self, sess: &AwsSession, thing_name: &str) -> IntegrationResult<Value> {
        let uri = format!("/things/{thing_name}/shadow");
        let url = format!("https://{}{}", sess.endpoint, uri);
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "GET",
            &sess.endpoint,
            &uri,
            b"",
            &sess.region,
            "iotdata",
            &sess.access_key,
            &sess.secret_key,
            &sess.session_token,
            &amz_date,
        );
        let mut req = self.http.get(&url);
        for (k, v) in sig_headers {
            req = req.header(k, v);
        }
        let res = req.send().await.map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch shadow GET error: {e}"))
        })?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "Hatch shadow GET {status}: {}",
                txt.chars().take(180).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch shadow JSON error: {e}")))
    }

    async fn update_shadow(
        &self,
        sess: &AwsSession,
        thing_name: &str,
        desired: Value,
    ) -> IntegrationResult<Value> {
        let uri = format!("/things/{thing_name}/shadow");
        let url = format!("https://{}{}", sess.endpoint, uri);
        let body_val = json!({ "state": { "desired": desired } });
        let body_bytes =
            serde_json::to_vec(&body_val).map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "POST",
            &sess.endpoint,
            &uri,
            &body_bytes,
            &sess.region,
            "iotdata",
            &sess.access_key,
            &sess.secret_key,
            &sess.session_token,
            &amz_date,
        );
        let mut req = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body_bytes);
        for (k, v) in sig_headers {
            req = req.header(k, v);
        }
        let res = req.send().await.map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch shadow POST error: {e}"))
        })?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "Hatch shadow update {status}: {}",
                txt.chars().take(180).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch shadow update parse: {e}")))
    }

    async fn find_device_meta(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &HatchRestConfig,
        external_id: &str,
    ) -> IntegrationResult<(AwsSession, HatchDeviceMeta)> {
        let sess = self.ensure_session(instance_id, cfg).await?;
        {
            let guard = self.devices.read().await;
            if let Some(list) = guard.get(&instance_id)
                && let Some(found) = list.iter().find(|d| d.thing_name == external_id)
            {
                return Ok((sess, found.clone()));
            }
        }
        let fetched = self.fetch_account_devices(&sess.auth_token).await?;
        let found = fetched
            .iter()
            .find(|d| d.thing_name == external_id)
            .cloned()
            .ok_or_else(|| {
                IntegrationError::Upstream(format!("Hatch device '{external_id}' not found"))
            })?;
        self.devices.write().await.insert(instance_id, fetched);
        Ok((sess, found))
    }
}

#[async_trait]
impl IntegrationProvider for HatchRestProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "hatch_rest".into(),
            display_name: "Hatch Rest & Restore".into(),
            description: "Native Hatch Sleep integration for Rest (2nd Gen), Rest+, Rest Mini, Rest Baby, and Restore sound machines & nightlights with volume, sounds, favorites, RGB nightlight, and schedules.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["email", "password"],
                "properties": {
                    "email": { "type": "string", "title": "Hatch Account Email" },
                    "password": { "type": "string", "format": "password", "title": "Hatch Account Password" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ApplianceControl,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "appliance.control".into(),
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Sound machine power, volume (0-100%), sound tracks & Hatch Favorites".into(),
                "Nightlight brightness & RGB sleep colors (warm amber, red, etc.)".into(),
                "Battery level (Rest+), toddler lock status & bedtime schedules".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Power control bridgeable to Apple Home via Sentinel".into(),
            ],
            vendor_app_dependencies: vec![
                "Sign in with your Hatch Sleep app email and password (supports Wi-Fi models: Rest 2nd Gen, Rest+, Rest Mini, Rest Baby, Restore).".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Uses Hatch Cloud + AWS IoT Core Device Shadows natively in Rust; credentials are encrypted at rest in Sentinel's vault. Bluetooth-only 1st-gen Rest (non-Plus) is not cloud-connected.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "data.hatchbaby.com & AWS IoT Core".into(),
                purpose: "Hatch Rest discovery, telemetry, and device shadow control".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.email.trim().is_empty() || cfg.password.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Hatch account email and password are required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let sess = self.ensure_session(instance_id, &cfg).await?;
        let metas = self.fetch_account_devices(&sess.auth_token).await?;
        self.devices
            .write()
            .await
            .insert(instance_id, metas.clone());

        let mut out = Vec::new();
        for meta in metas {
            let shadow = self
                .get_shadow(&sess, &meta.thing_name)
                .await
                .unwrap_or_else(|_| json!({}));
            let state = parse_hatch_shadow(&meta, &shadow);
            let reachable = state
                .get("reachable")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let firmware = state
                .get("firmware_version")
                .and_then(Value::as_str)
                .map(str::to_string);

            let mut metadata = BTreeMap::new();
            metadata.insert("hatch_product".into(), json!(meta.product));
            metadata.insert("thing_name".into(), json!(meta.thing_name));
            if !meta.mac.is_empty() {
                metadata.insert("mac".into(), json!(meta.mac));
            }

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            if meta.product != "restMini" {
                caps.push(
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                );
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }

            out.push(DiscoveredResource {
                external_id: meta.thing_name.clone(),
                name: meta.name.clone(),
                kind: ResourceKind::Appliance,
                manufacturer: Some("Hatch".into()),
                model: Some(product_display_model(&meta.product).into()),
                firmware_version: firmware,
                health: if reachable {
                    ResourceHealth::Healthy
                } else {
                    ResourceHealth::Unreachable
                },
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state,
                metadata,
            });
        }
        Ok(out)
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let interval_s = cfg.poll_interval_seconds.clamp(15, 300);

        loop {
            tokio::select! {
                () = cancel.cancelled() => break,
                () = tokio::time::sleep(Duration::from_secs(interval_s)) => {
                    if let Ok(sess) = self.ensure_session(instance_id, &cfg).await {
                        let metas = {
                            let guard = self.devices.read().await;
                            guard.get(&instance_id).cloned().unwrap_or_default()
                        };
                        let metas = if metas.is_empty() {
                            match self.fetch_account_devices(&sess.auth_token).await {
                                Ok(list) => {
                                    self.devices.write().await.insert(instance_id, list.clone());
                                    list
                                }
                                Err(_) => Vec::new(),
                            }
                        } else {
                            metas
                        };

                        for meta in metas {
                            if let Ok(shadow) = self.get_shadow(&sess, &meta.thing_name).await {
                                let state = parse_hatch_shadow(&meta, &shadow);
                                let health = if state.get("reachable").and_then(Value::as_bool).unwrap_or(true) {
                                    ResourceHealth::Healthy
                                } else {
                                    ResourceHealth::Unreachable
                                };
                                let _ = tx.send(ProviderEvent {
                                    external_resource_id: Some(meta.thing_name.clone()),
                                    event_type: "hatch.state.updated".into(),
                                    payload: state.clone(),
                                    state_patch: Some(state),
                                    health: Some(health),
                                }).await;
                            }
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
        external_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let (sess, meta) = self
            .find_device_meta(instance_id, &cfg, external_id)
            .await?;
        let product = meta.product.as_str();

        let desired: Value = match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).unwrap_or(true);
                if product == "restPlus" {
                    json!({ "isPowered": on })
                } else if product == "restMini" {
                    if on {
                        json!({
                            "current": {
                                "playing": "remote",
                                "step": 1,
                                "sound": { "id": 10126, "until": "indefinite" }
                            }
                        })
                    } else {
                        json!({ "current": { "playing": "none", "step": 0 } })
                    }
                } else if on {
                    // Prefer the first active favorite if available, else soft warm light + white noise
                    if let Some(fav) = meta
                        .favorites
                        .iter()
                        .find(|f| f.active)
                        .or_else(|| meta.favorites.first())
                    {
                        json!({ "current": { "srId": fav.id, "step": 1, "playing": "routine" } })
                    } else {
                        let wn = &RIOT_SOUNDS[0];
                        json!({
                            "current": {
                                "playing": "remote",
                                "step": 1,
                                "sound": {
                                    "id": wn.id,
                                    "url": wn.url,
                                    "mute": false,
                                    "until": "indefinite"
                                },
                                "color": {
                                    "id": CUSTOM_COLOR_ID,
                                    "r": u8_to_iot(255),
                                    "g": u8_to_iot(155),
                                    "b": u8_to_iot(70),
                                    "i": pct_to_iot(35),
                                    "w": 0
                                }
                            }
                        })
                    }
                } else {
                    json!({ "current": { "srId": 0, "step": 0, "playing": "none" } })
                }
            }
            "light.set_brightness" => {
                let bri = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .unwrap_or(40)
                    .min(100) as u8;
                if product == "restPlus" {
                    json!({ "isPowered": bri > 0, "c": { "i": pct_to_iot(bri) } })
                } else if bri == 0 {
                    json!({
                        "current": {
                            "color": { "id": NO_COLOR_ID, "r": 0, "g": 0, "b": 0, "w": 0 }
                        }
                    })
                } else {
                    json!({
                        "current": {
                            "playing": "remote",
                            "color": {
                                "id": CUSTOM_COLOR_ID,
                                "i": pct_to_iot(bri)
                            }
                        }
                    })
                }
            }
            "light.set_color" => {
                let (r, g, b) = if let (Some(rv), Some(gv), Some(bv)) = (
                    input.get("r").and_then(Value::as_u64),
                    input.get("g").and_then(Value::as_u64),
                    input.get("b").and_then(Value::as_u64),
                ) {
                    (rv.min(255) as u8, gv.min(255) as u8, bv.min(255) as u8)
                } else {
                    let hue = input.get("hue").and_then(Value::as_f64).unwrap_or(28.0);
                    let sat = input
                        .get("saturation")
                        .and_then(Value::as_f64)
                        .unwrap_or(85.0);
                    hsv_to_rgb(hue, sat)
                };
                let bri = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .map(|v| v.min(100) as u8)
                    .unwrap_or(45);
                if product == "restPlus" {
                    json!({
                        "isPowered": true,
                        "c": {
                            "r": u8_to_iot(r),
                            "g": u8_to_iot(g),
                            "b": u8_to_iot(b),
                            "i": pct_to_iot(bri),
                            "W": false,
                            "R": false
                        }
                    })
                } else {
                    json!({
                        "current": {
                            "playing": "remote",
                            "color": {
                                "id": CUSTOM_COLOR_ID,
                                "r": u8_to_iot(r),
                                "g": u8_to_iot(g),
                                "b": u8_to_iot(b),
                                "i": pct_to_iot(bri),
                                "w": 0
                            }
                        }
                    })
                }
            }
            "appliance.control" => {
                let action = input
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                match action.as_str() {
                    "set_volume" => {
                        let vol = input
                            .get("volume")
                            .or_else(|| input.get("percentage"))
                            .and_then(Value::as_u64)
                            .unwrap_or(40)
                            .min(100) as u8;
                        if product == "restPlus" {
                            json!({ "a": { "v": pct_to_iot(vol) } })
                        } else {
                            json!({ "current": { "sound": { "v": pct_to_iot(vol) } } })
                        }
                    }
                    "set_sound" => {
                        let raw_sound = input
                            .get("sound")
                            .or_else(|| input.get("preset_mode"))
                            .and_then(Value::as_str)
                            .unwrap_or("white_noise");
                        let key = normalize_sound_key(raw_sound);
                        if key == "none" {
                            if product == "restPlus" {
                                json!({ "a": { "t": 0 } })
                            } else if product == "restMini" {
                                json!({ "current": { "playing": "none", "step": 0 } })
                            } else {
                                json!({
                                    "current": {
                                        "playing": "remote",
                                        "sound": { "id": NO_SOUND_ID, "mute": false, "until": "indefinite" }
                                    }
                                })
                            }
                        } else if product == "restPlus" {
                            let tid = rest_plus_sound_id(&key).unwrap_or(3);
                            json!({ "isPowered": true, "a": { "t": tid } })
                        } else if product == "restMini" {
                            let tid = rest_mini_sound_id(&key).unwrap_or(10126);
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "step": 1,
                                    "sound": { "id": tid, "until": "indefinite" }
                                }
                            })
                        } else {
                            let def = RIOT_SOUNDS
                                .iter()
                                .find(|s| s.key == key)
                                .unwrap_or(&RIOT_SOUNDS[0]);
                            let mut sound_obj = json!({
                                "id": def.id,
                                "url": def.url,
                                "mute": false,
                                "until": "indefinite",
                            });
                            if let Some(vol) = input.get("volume").and_then(Value::as_u64)
                                && let Some(m) = sound_obj.as_object_mut()
                            {
                                m.insert("v".into(), json!(pct_to_iot(vol.min(100) as u8)));
                            }
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "step": 1,
                                    "sound": sound_obj,
                                }
                            })
                        }
                    }
                    "play_favorite" => {
                        let fav_id = input
                            .get("favorite_id")
                            .and_then(Value::as_i64)
                            .or_else(|| {
                                let name_q = input
                                    .get("favorite_name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                meta.favorites
                                    .iter()
                                    .find(|f| f.name.to_ascii_lowercase().contains(&name_q))
                                    .map(|f| f.id)
                            })
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(
                                    "Specify a valid favorite_id or favorite_name".into(),
                                )
                            })?;
                        json!({ "current": { "srId": fav_id, "step": 1, "playing": "routine" } })
                    }
                    "set_color" => {
                        let r = input
                            .get("r")
                            .and_then(Value::as_u64)
                            .unwrap_or(255)
                            .min(255) as u8;
                        let g = input
                            .get("g")
                            .and_then(Value::as_u64)
                            .unwrap_or(140)
                            .min(255) as u8;
                        let b = input
                            .get("b")
                            .and_then(Value::as_u64)
                            .unwrap_or(60)
                            .min(255) as u8;
                        let bri = input
                            .get("brightness")
                            .and_then(Value::as_u64)
                            .unwrap_or(40)
                            .min(100) as u8;
                        if product == "restPlus" {
                            json!({
                                "isPowered": true,
                                "c": {
                                    "r": u8_to_iot(r),
                                    "g": u8_to_iot(g),
                                    "b": u8_to_iot(b),
                                    "i": pct_to_iot(bri),
                                    "W": false,
                                    "R": false
                                }
                            })
                        } else {
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "color": {
                                        "id": CUSTOM_COLOR_ID,
                                        "r": u8_to_iot(r),
                                        "g": u8_to_iot(g),
                                        "b": u8_to_iot(b),
                                        "i": pct_to_iot(bri),
                                        "w": 0
                                    }
                                }
                            })
                        }
                    }
                    "turn_light_off" => {
                        if product == "restPlus" {
                            json!({ "c": { "i": 0 } })
                        } else {
                            json!({
                                "current": {
                                    "color": { "id": NO_COLOR_ID, "r": 0, "g": 0, "b": 0, "w": 0 }
                                }
                            })
                        }
                    }
                    "stop_sound" => {
                        if product == "restPlus" {
                            json!({ "a": { "t": 0 } })
                        } else if product == "restMini" {
                            json!({ "current": { "playing": "none", "step": 0 } })
                        } else {
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "sound": { "id": NO_SOUND_ID, "mute": false, "until": "indefinite" }
                                }
                            })
                        }
                    }
                    "turn_off" => {
                        if product == "restPlus" {
                            json!({ "isPowered": false })
                        } else {
                            json!({ "current": { "srId": 0, "step": 0, "playing": "none" } })
                        }
                    }
                    "set_toddler_lock" => {
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        json!({ "toddlerLockOn": enabled })
                    }
                    other => {
                        return Err(IntegrationError::InvalidConfig(format!(
                            "Unsupported Hatch action '{other}'"
                        )));
                    }
                }
            }
            other => {
                return Err(IntegrationError::InvalidConfig(format!(
                    "Unsupported Hatch command '{other}'"
                )));
            }
        };

        let _resp = self.update_shadow(&sess, &meta.thing_name, desired).await?;
        let refreshed = self
            .get_shadow(&sess, &meta.thing_name)
            .await
            .unwrap_or_else(|_| json!({}));
        let state = parse_hatch_shadow(&meta, &refreshed);

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(state.clone()),
            output: state,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_sha256_matches_rfc4231_vector() {
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn parses_riot_2nd_gen_shadow_state() {
        let meta = HatchDeviceMeta {
            name: "Freddy's Hatch".into(),
            thing_name: "riot-abc".into(),
            mac: "AA:BB:CC:DD:EE:FF".into(),
            product: "riot".into(),
            favorites: vec![HatchFavorite {
                id: 42,
                name: "Bedtime".into(),
                active: true,
            }],
        };
        let shadow = json!({
            "state": {
                "reported": {
                    "connected": true,
                    "toddlerLockOn": true,
                    "deviceInfo": { "f": "3.1.2", "b": 88 },
                    "current": {
                        "playing": "remote",
                        "sound": { "id": 10137, "v": 26214 },
                        "color": { "id": 9999, "r": 65535, "g": 32768, "b": 0, "i": 19661 }
                    }
                }
            }
        });
        let st = parse_hatch_shadow(&meta, &shadow);
        assert_eq!(st["on"], json!(true));
        assert_eq!(st["is_playing"], json!(true));
        assert_eq!(st["is_light_on"], json!(true));
        assert_eq!(st["sound_name"], json!("White Noise"));
        assert_eq!(st["volume"], json!(40));
        assert_eq!(st["brightness"], json!(30));
        assert_eq!(st["toddler_lock"], json!(true));
        assert_eq!(st["battery_level"], json!(88));
    }
}
