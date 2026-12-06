//! Native pure-Rust Hatch Rest / Rest+ / Rest 2nd Gen / Rest Mini / Restore provider.
//!
//! Authenticates with Hatch Cloud (`data.hatchbaby.com`), exchanges the Cognito OpenID token
//! for temporary AWS STS credentials, and reads/updates AWS IoT Core Device Shadows directly
//! over HTTPS signed with pure-Rust AWS SigV4 (zero Python or external SDKs required).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{RwLock, mpsc};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};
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
    favorites: Vec<HatchRoutineDetail>,
    routines: Vec<HatchRoutineDetail>,
    schedules: Vec<HatchRoutineDetail>,
    sound_catalog: Vec<HatchSoundCatalogItem>,
    color_catalog: HashMap<i64, HatchColorCatalogItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HatchSoundCatalogItem {
    id: i64,
    key: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

#[derive(Debug, Clone)]
struct HatchColorCatalogItem {
    name: String,
    rgb: Option<[u8; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HatchRoutineStep {
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rgb: Option<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    brightness: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_minutes: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HatchRoutineDetail {
    id: i64,
    name: String,
    display_name: String,
    routine_type: String,
    active: bool,
    enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_order: Option<i64>,
    has_schedule: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_time_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_time_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    days_of_week: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    days_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rgb: Option<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    brightness: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_minutes: Option<u32>,
    #[serde(default)]
    steps: Vec<HatchRoutineStep>,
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

fn riot_sound_label_with_catalog(id: i64, catalog: &[HatchSoundCatalogItem]) -> String {
    if id == NO_SOUND_ID || id == 0 {
        return "Off".to_string();
    }
    if let Some(item) = catalog.iter().find(|s| s.id == id) {
        return item.label.clone();
    }
    if let Some(s) = RIOT_SOUNDS.iter().find(|s| s.id == id) {
        return s.label.to_string();
    }
    match id {
        10198 => "Vacuum".to_string(),
        10082 => "Forest Lake".to_string(),
        10056 => "Calm Sea".to_string(),
        10195 => "Campfire Lake".to_string(),
        10192 => "Brahms".to_string(),
        10193 => "Twinkle".to_string(),
        10194 => "Rock-a-Bye".to_string(),
        _ => format!("Track #{id}"),
    }
}

fn normalize_hatch_pct(raw: i64) -> u8 {
    if raw <= 0 {
        0
    } else if raw > 100 {
        iot_to_pct(raw)
    } else {
        raw.clamp(0, 100) as u8
    }
}

fn normalize_hatch_rgb(r: i64, g: i64, b: i64) -> [u8; 3] {
    if r > 255 || g > 255 || b > 255 {
        [iot_to_u8(r), iot_to_u8(g), iot_to_u8(b)]
    } else {
        [
            r.clamp(0, 255) as u8,
            g.clamp(0, 255) as u8,
            b.clamp(0, 255) as u8,
        ]
    }
}

fn parse_hex_rgb(hex: &str) -> Option<[u8; 3]> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some([r, g, b])
}

fn friendly_rgb_color_name([r, g, b]: [u8; 3]) -> String {
    if r >= 235 && g >= 210 && b >= 160 {
        return "Warm White".to_string();
    }
    if r >= 220 && g <= 95 && b <= 95 {
        return "Soft Red".to_string();
    }
    if r >= 220 && (100..=190).contains(&g) && b <= 90 {
        return "Warm Amber".to_string();
    }
    if r >= 220 && g >= 190 && b <= 120 {
        return "Soft Yellow".to_string();
    }
    if g >= 180 && r <= 120 && b <= 120 {
        return "Green".to_string();
    }
    if b >= 180 && r <= 130 {
        return "Blue".to_string();
    }
    if r >= 140 && b >= 160 && g <= 150 {
        return "Lavender".to_string();
    }
    if r >= 200 && b >= 130 && g <= 160 {
        return "Pink".to_string();
    }
    format!("#{r:02X}{g:02X}{b:02X}")
}

fn format_hatch_time(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Accept ISO ("2026-12-05T19:30:00"), space-separated ("2025-07-20 18:45:00"), "19:30:00", or "19:30"
    let time_part = trimmed.rsplit(['T', ' ']).next().unwrap_or(trimmed);
    let time_part = time_part.split(['Z', '+', '.']).next().unwrap_or(time_part);
    let mut parts = time_part.split(':');
    let hour24: u32 = parts.next()?.parse().ok()?;
    let minute: u32 = parts.next()?.parse().ok()?;
    if hour24 > 23 || minute > 59 {
        return None;
    }
    let suffix = if hour24 >= 12 { "PM" } else { "AM" };
    let hour12 = match hour24 % 12 {
        0 => 12,
        h => h,
    };
    Some(format!("{hour12}:{minute:02} {suffix}"))
}

fn format_hatch_days(mask: i64) -> String {
    let m = mask.clamp(0, 127);
    if m == 0 {
        return "Once".to_string();
    }
    if m == 127 {
        return "Every day".to_string();
    }
    if m == (2 | 4 | 8 | 16 | 32) {
        return "Weekdays".to_string();
    }
    if m == (1 | 64) {
        return "Weekends".to_string();
    }
    const DAYS: &[(i64, &str)] = &[
        (2, "Mon"),
        (4, "Tue"),
        (8, "Wed"),
        (16, "Thu"),
        (32, "Fri"),
        (64, "Sat"),
        (1, "Sun"),
    ];
    let labels: Vec<&str> = DAYS
        .iter()
        .filter(|(bit, _)| (m & bit) != 0)
        .map(|(_, name)| *name)
        .collect();
    if labels.is_empty() {
        "Once".to_string()
    } else {
        labels.join(", ")
    }
}

fn extract_step_from_json(
    idx: usize,
    node: &Value,
    sound_catalog: &[HatchSoundCatalogItem],
    color_catalog: &HashMap<i64, HatchColorCatalogItem>,
) -> Option<HatchRoutineStep> {
    let step_name = node
        .get("name")
        .or_else(|| node.get("title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let sound_obj = node.get("sound").or_else(|| node.get("audio"));
    let sound_id = sound_obj
        .and_then(|s| s.get("id").or_else(|| s.get("soundId")))
        .or_else(|| node.get("soundId"))
        .and_then(Value::as_i64)
        .filter(|id| *id != NO_SOUND_ID && *id != 0);

    let sound_muted = sound_obj
        .and_then(|s| s.get("mute").or_else(|| s.get("ignore")))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let sound_name = if sound_muted {
        None
    } else {
        sound_obj
            .and_then(|s| s.get("title").or_else(|| s.get("name")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                sound_id.map(|id| {
                    let resolved = riot_sound_label_with_catalog(id, sound_catalog);
                    if resolved.starts_with("Track #")
                        && let Some(sn) = step_name.as_deref()
                        && !sn.eq_ignore_ascii_case("custom")
                    {
                        sn.to_string()
                    } else {
                        resolved
                    }
                })
            })
    };

    let volume = if sound_muted {
        None
    } else {
        sound_obj
            .and_then(|s| s.get("v").or_else(|| s.get("volume")))
            .or_else(|| node.get("volume"))
            .and_then(Value::as_i64)
            .map(normalize_hatch_pct)
    };

    let color_obj = node.get("color").or_else(|| node.get("light"));
    let color_ignored = color_obj
        .and_then(|c| c.get("ignore"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let color_id = color_obj
        .and_then(|c| c.get("id").or_else(|| c.get("colorId")))
        .or_else(|| node.get("colorId"))
        .and_then(Value::as_i64);
    let color_off = color_ignored || matches!(color_id, Some(NO_COLOR_ID | 0));

    let (rgb, color_name, brightness) = if color_off {
        (None, None, None)
    } else {
        let cat = color_id.and_then(|id| color_catalog.get(&id));
        let rgb = color_obj
            .and_then(|c| {
                let w_val = c
                    .get("w")
                    .or_else(|| c.get("white"))
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if let (Some(r), Some(g), Some(b)) = (
                    c.get("r").or_else(|| c.get("red")).and_then(Value::as_i64),
                    c.get("g")
                        .or_else(|| c.get("green"))
                        .and_then(Value::as_i64),
                    c.get("b").or_else(|| c.get("blue")).and_then(Value::as_i64),
                ) {
                    if r == 0 && g == 0 && b == 0 {
                        if w_val > 0 {
                            Some([255, 228, 180])
                        } else {
                            None
                        }
                    } else {
                        Some(normalize_hatch_rgb(r, g, b))
                    }
                } else {
                    c.get("hex").and_then(Value::as_str).and_then(parse_hex_rgb)
                }
            })
            .or_else(|| cat.and_then(|c| c.rgb));
        let raw_cname = color_obj
            .and_then(|c| c.get("title").or_else(|| c.get("name")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| cat.map(|c| c.name.clone()));
        let cname = match raw_cname {
            Some(ref s) if s.eq_ignore_ascii_case("custom rgb value") => {
                rgb.map(friendly_rgb_color_name)
            }
            Some(s) => Some(s),
            None => rgb.map(friendly_rgb_color_name),
        };
        let bri = color_obj
            .and_then(|c| {
                c.get("i")
                    .or_else(|| c.get("intensity"))
                    .or_else(|| c.get("brightness"))
            })
            .or_else(|| node.get("brightness"))
            .and_then(Value::as_i64)
            .map(normalize_hatch_pct);
        (rgb, cname, bri)
    };

    let duration_secs = node
        .get("duration")
        .or_else(|| sound_obj.and_then(|s| s.get("duration")))
        .or_else(|| color_obj.and_then(|c| c.get("duration")))
        .and_then(Value::as_u64);
    let duration_minutes = duration_secs
        .filter(|s| *s > 0)
        .map(|s| if s >= 60 { ((s + 30) / 60) as u32 } else { 1 });

    if step_name.is_none()
        && sound_name.is_none()
        && rgb.is_none()
        && color_name.is_none()
        && brightness.is_none()
    {
        return None;
    }

    Some(HatchRoutineStep {
        index: idx + 1,
        name: step_name,
        sound_id,
        sound_name,
        volume,
        color_name,
        rgb,
        brightness,
        duration_minutes,
    })
}

fn parse_hatch_routine_item(
    item: &Value,
    default_type: &str,
    sound_catalog: &[HatchSoundCatalogItem],
    color_catalog: &HashMap<i64, HatchColorCatalogItem>,
) -> Option<HatchRoutineDetail> {
    let id = item.get("id").and_then(Value::as_i64)?;
    let raw_name = item
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Routine")
        .to_string();
    let routine_type = item
        .get("type")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_type.to_string());
    let active = item.get("active").and_then(Value::as_bool).unwrap_or(true);
    let enabled = item
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(active);
    let display_order = item.get("displayOrder").and_then(Value::as_i64);

    let sched_obj = item.get("schedule");
    let start_time_raw = item
        .get("startTime")
        .or_else(|| sched_obj.and_then(|s| s.get("startTime")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let end_time_raw = item
        .get("endTime")
        .or_else(|| sched_obj.and_then(|s| s.get("endTime")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let start_time = start_time_raw.as_deref().and_then(format_hatch_time);
    let end_time = end_time_raw.as_deref().and_then(format_hatch_time);
    let days_of_week = item
        .get("daysOfWeek")
        .or_else(|| sched_obj.and_then(|s| s.get("daysOfWeek")))
        .and_then(Value::as_i64);

    let mut steps = Vec::new();
    if let Some(arr) = item.get("steps").and_then(Value::as_array) {
        for (idx, step_val) in arr.iter().enumerate() {
            if let Some(parsed) =
                extract_step_from_json(idx, step_val, sound_catalog, color_catalog)
            {
                steps.push(parsed);
            }
        }
    }
    if steps.is_empty()
        && let Some(top_step) = extract_step_from_json(0, item, sound_catalog, color_catalog)
    {
        steps.push(top_step);
    }

    let primary_sound_id = steps.iter().find_map(|s| s.sound_id);
    let primary_sound_name = steps.iter().find_map(|s| s.sound_name.clone());
    let primary_volume = steps.iter().find_map(|s| s.volume);
    let primary_color_name = steps.iter().find_map(|s| s.color_name.clone());
    let primary_rgb = steps.iter().find_map(|s| s.rgb);
    let primary_brightness = steps.iter().find_map(|s| s.brightness);
    let total_dur: u32 = steps.iter().filter_map(|s| s.duration_minutes).sum();
    let duration_minutes = if total_dur > 0 { Some(total_dur) } else { None };

    let has_schedule = start_time.is_some()
        || days_of_week.is_some_and(|d| d > 0)
        || matches!(
            routine_type.as_str(),
            "alarm" | "schedule" | "cue" | "sleep" | "wake"
        );
    let days_label = if has_schedule {
        days_of_week.map(format_hatch_days)
    } else {
        None
    };

    // If Hatch gave it a generic name like "Custom", synthesize a readable detail label!
    let display_name = if raw_name.eq_ignore_ascii_case("custom") {
        let mut hints = Vec::new();
        if let Some(snd) = primary_sound_name.as_deref() {
            if let Some(v) = primary_volume {
                hints.push(format!("{snd} {v}%"));
            } else {
                hints.push(snd.to_string());
            }
        } else if let Some(cn) = primary_color_name.as_deref() {
            hints.push(cn.to_string());
        } else if let Some(b) = primary_brightness {
            hints.push(format!("Nightlight {b}%"));
        }
        if let Some(st) = start_time.as_deref() {
            hints.push(st.to_string());
        }
        if hints.is_empty() {
            raw_name.clone()
        } else {
            format!("Custom · {}", hints.join(" · "))
        }
    } else {
        raw_name.clone()
    };

    Some(HatchRoutineDetail {
        id,
        name: raw_name,
        display_name,
        routine_type,
        active,
        enabled,
        display_order,
        has_schedule,
        start_time,
        end_time,
        start_time_raw,
        end_time_raw,
        days_of_week,
        days_label,
        sound_id: primary_sound_id,
        sound_name: primary_sound_name,
        volume: primary_volume,
        color_name: primary_color_name,
        rgb: primary_rgb,
        brightness: primary_brightness,
        duration_minutes,
        steps,
    })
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

fn sigv4_uri_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn build_aws_iot_wss_url(sess: &AwsSession, amz_date: &str) -> String {
    let date_stamp = &amz_date[..8];
    let service = "iotdevicegateway";
    let credential_scope = format!("{date_stamp}/{}/{service}/aws4_request", sess.region);
    let credential = format!("{}/{credential_scope}", sess.access_key);
    let canonical_query = format!(
        "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential={}&X-Amz-Date={amz_date}&X-Amz-SignedHeaders=host",
        sigv4_uri_encode(&credential),
    );
    let canonical_headers = format!("host:{}\n", sess.endpoint);
    let payload_hash = sha256_hex(b"");
    let canonical_request =
        format!("GET\n/mqtt\n{canonical_query}\n{canonical_headers}\nhost\n{payload_hash}");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes()),
    );
    let k_date = hmac_sha256(
        format!("AWS4{}", sess.secret_key).as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, sess.region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    format!(
        "wss://{}/mqtt?{canonical_query}&X-Amz-Signature={signature}&X-Amz-Security-Token={}",
        sess.endpoint,
        sigv4_uri_encode(&sess.session_token),
    )
}

// ── Minimal Pure-Rust MQTT 3.1.1 Wire Codec (for AWS IoT over WebSockets) ───

fn mqtt_encode_remaining_len(mut len: usize, out: &mut Vec<u8>) {
    loop {
        let mut byte = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if len == 0 {
            break;
        }
    }
}

fn mqtt_push_str(s: &str, out: &mut Vec<u8>) {
    let bytes = s.as_bytes();
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}

fn mqtt_build_connect(client_id: &str, keepalive_s: u16) -> Vec<u8> {
    let mut body = Vec::with_capacity(16 + client_id.len());
    mqtt_push_str("MQTT", &mut body);
    body.push(4); // Protocol level 4 = MQTT 3.1.1
    body.push(0x02); // Clean Session
    body.extend_from_slice(&keepalive_s.to_be_bytes());
    mqtt_push_str(client_id, &mut body);

    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x10);
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_build_subscribe(packet_id: u16, topics: &[String]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + topics.len() * 64);
    body.extend_from_slice(&packet_id.to_be_bytes());
    for t in topics {
        mqtt_push_str(t, &mut body);
        body.push(0); // QoS 0
    }
    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x82);
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_build_publish(topic: &str, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + topic.len() + payload.len());
    mqtt_push_str(topic, &mut body);
    body.extend_from_slice(payload);
    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x30); // PUBLISH QoS 0
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

fn mqtt_build_puback(packet_id: u16) -> Vec<u8> {
    let b = packet_id.to_be_bytes();
    vec![0x40, 0x02, b[0], b[1]]
}

fn mqtt_decode_packet(buf: &[u8]) -> Option<(u8, Vec<u8>, usize)> {
    if buf.len() < 2 {
        return None;
    }
    let header = buf[0];
    let mut mult: usize = 1;
    let mut rem_len: usize = 0;
    let mut idx = 1usize;
    loop {
        let byte = *buf.get(idx)?;
        rem_len += usize::from(byte & 0x7f) * mult;
        idx += 1;
        if (byte & 0x80) == 0 {
            break;
        }
        mult = mult.checked_mul(128)?;
        if idx > 5 {
            return None;
        }
    }
    let total = idx.checked_add(rem_len)?;
    if buf.len() < total {
        return None;
    }
    Some((header, buf[idx..total].to_vec(), total))
}

fn mqtt_parse_publish(header: u8, body: &[u8]) -> Option<(String, Option<u16>, Vec<u8>)> {
    if body.len() < 2 {
        return None;
    }
    let topic_len = usize::from(u16::from_be_bytes([body[0], body[1]]));
    let topic_end = 2 + topic_len;
    if body.len() < topic_end {
        return None;
    }
    let topic = String::from_utf8_lossy(&body[2..topic_end]).to_string();
    let qos = (header >> 1) & 0x03;
    let (pid, payload_start) = if qos > 0 {
        if body.len() < topic_end + 2 {
            return None;
        }
        (
            Some(u16::from_be_bytes([body[topic_end], body[topic_end + 1]])),
            topic_end + 2,
        )
    } else {
        (None, topic_end)
    };
    Some((topic, pid, body[payload_start..].to_vec()))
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
    // Support both standard `{ state: { reported } }` shadows AND AWS IoT
    // `update/documents` envelopes `{ previous: {...}, current: { state: { reported } } }`.
    let doc = shadow
        .get("current")
        .filter(|c| c.get("state").is_some())
        .unwrap_or(shadow);
    let reported = doc
        .pointer("/state/reported")
        .or_else(|| doc.pointer("/state/desired"))
        .unwrap_or(doc);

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
    let playing_source = reported
        .pointer("/current/playing")
        .and_then(Value::as_str)
        .unwrap_or("none")
        .to_string();
    let current_routine_id = reported
        .pointer("/current/srId")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0);
    let current_step = reported
        .pointer("/current/step")
        .and_then(Value::as_i64)
        .filter(|s| *s > 0);
    let clock_flags = reported
        .pointer("/clock/flags")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let clock_brightness = reported
        .pointer("/clock/i")
        .and_then(Value::as_i64)
        .map(iot_to_pct)
        .unwrap_or(50);

    let active_routine = current_routine_id.and_then(|rid| {
        meta.routines
            .iter()
            .chain(meta.favorites.iter())
            .chain(meta.schedules.iter())
            .find(|r| r.id == rid)
    });
    let active_routine_name = active_routine.map(|r| r.display_name.clone());
    let active_step = active_routine.and_then(|r| {
        let idx = current_step
            .and_then(|s| usize::try_from(s.saturating_sub(1)).ok())
            .unwrap_or(0);
        r.steps.get(idx).or_else(|| r.steps.first())
    });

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
            let track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let playing = playing_source != "none" && track_id > 0;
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
            let active_source = !playing_source.is_empty() && playing_source != "none";
            let raw_track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64);
            let track_id = raw_track_id
                .filter(|&id| id != NO_SOUND_ID && id != 0)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.sound_id)
                            .or_else(|| active_routine.and_then(|r| r.sound_id))
                    } else {
                        None
                    }
                })
                .unwrap_or(raw_track_id.unwrap_or(NO_SOUND_ID));
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.volume)
                            .or_else(|| active_routine.and_then(|r| r.volume))
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let raw_color_id = reported
                .pointer("/current/color/id")
                .and_then(Value::as_i64);
            let color_id = raw_color_id.unwrap_or(NO_COLOR_ID);
            let fallback_rgb = if active_source {
                active_step
                    .and_then(|s| s.rgb)
                    .or_else(|| active_routine.and_then(|r| r.rgb))
                    .unwrap_or([255, 170, 90])
            } else {
                [255, 170, 90]
            };
            let r = reported
                .pointer("/current/color/r")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[0]);
            let g = reported
                .pointer("/current/color/g")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[1]);
            let b = reported
                .pointer("/current/color/b")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[2]);
            let bri = reported
                .pointer("/current/color/i")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.brightness)
                            .or_else(|| active_routine.and_then(|r| r.brightness))
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let playing = active_source && track_id != NO_SOUND_ID && track_id != 0;
            let light_on = active_source
                && ((color_id != NO_COLOR_ID && color_id != 0)
                    || bri > 0
                    || (raw_color_id.is_none()
                        && (active_step.and_then(|s| s.brightness).unwrap_or(0) > 0
                            || active_routine.and_then(|r| r.brightness).unwrap_or(0) > 0)));
            let label = active_step
                .and_then(|s| {
                    if s.sound_id == Some(track_id) {
                        s.sound_name.clone()
                    } else {
                        None
                    }
                })
                .unwrap_or_else(|| riot_sound_label_with_catalog(track_id, &meta.sound_catalog));
            (
                playing,
                light_on,
                track_id,
                label,
                vol,
                bri,
                [r, g, b],
                (clock_flags & RIOT_FLAG_CLOCK_ON) != 0,
            )
        };

    let is_on = is_playing
        || is_light_on
        || (product != "restPlus" && !playing_source.is_empty() && playing_source != "none");
    let program_name = if let Some(rname) = active_routine_name.as_deref().filter(|_| is_on) {
        if is_playing {
            format!("{rname} · {sound_name} {volume}%")
        } else {
            format!("{rname} · Light {brightness}%")
        }
    } else if is_playing {
        format!("{sound_name} · {volume}%")
    } else if is_light_on {
        format!("Nightlight · {brightness}%")
    } else {
        "Standby".to_string()
    };

    let available_sounds: Vec<Value> = if !meta.sound_catalog.is_empty() {
        meta.sound_catalog
            .iter()
            .map(|s| json!({ "id": s.id, "key": s.key, "label": s.label }))
            .collect()
    } else {
        RIOT_SOUNDS
            .iter()
            .map(|s| json!({ "id": s.id, "key": s.key, "label": s.label }))
            .collect()
    };

    let live_color_name = reported
        .pointer("/current/color/id")
        .and_then(Value::as_i64)
        .and_then(|cid| meta.color_catalog.get(&cid))
        .map(|c| c.name.clone());

    json!({
        "on": is_on,
        "reachable": reachable,
        "appliance_type": "sound_machine",
        "operation_state": if is_on { "running" } else { "idle" },
        "program_name": program_name,
        "product": meta.product,
        "playing_source": playing_source,
        "current_routine_id": current_routine_id,
        "current_step": current_step,
        "active_routine_name": active_routine_name,
        "is_playing": is_playing,
        "is_light_on": is_light_on,
        "sound_id": sound_id,
        "sound_name": sound_name,
        "volume": volume,
        "brightness": brightness,
        "color_name": live_color_name,
        "rgb": rgb,
        "battery_level": battery_level,
        "charging_status": charging_status,
        "toddler_lock": toddler_lock,
        "clock_on": clock_on,
        "clock_brightness": clock_brightness,
        "firmware_version": firmware,
        "favorites": meta.favorites,
        "routines": meta.routines,
        "schedules": meta.schedules,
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
    prefer_mqtt: Arc<RwLock<HashSet<IntegrationInstanceId>>>,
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
            prefer_mqtt: Arc::new(RwLock::new(HashSet::new())),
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

            // Fetch Hatch's official sound & color catalog plus all favorites, routines, and schedules
            let mut sound_catalog: Vec<HatchSoundCatalogItem> = Vec::new();
            let mut color_catalog: HashMap<i64, HatchColorCatalogItem> = HashMap::new();
            let mut favorites: Vec<HatchRoutineDetail> = Vec::new();
            let mut routines: Vec<HatchRoutineDetail> = Vec::new();
            let mut schedules: Vec<HatchRoutineDetail> = Vec::new();

            if !mac.is_empty() && product != "restPlus" && product != "restMini" {
                let content_product = match product.as_str() {
                    "riot" | "riotPlus" | "restBaby" => "riot",
                    other => other,
                };
                if let Ok(cat_res) = self
                    .http
                    .get(format!(
                        "{HATCH_API_BASE}/service/app/content/v1/fetchByProduct"
                    ))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[
                        ("product", content_product),
                        ("contentTypes", "sound"),
                        ("contentTypes", "color"),
                    ])
                    .send()
                    .await
                    && let Ok(cat_json) = cat_res.json::<Value>().await
                    && let Some(items) = cat_json
                        .pointer("/payload/contentItems")
                        .and_then(Value::as_array)
                {
                    let mut seen_sounds = std::collections::HashSet::new();
                    for ci in items {
                        let Some(id) = ci.get("id").and_then(Value::as_i64) else {
                            continue;
                        };
                        let title = ci
                            .get("title")
                            .or_else(|| ci.get("name"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let ctype = ci
                            .get("contentType")
                            .or_else(|| ci.get("type"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let wav_url = ci
                            .get("wavUrl")
                            .or_else(|| ci.get("url"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);

                        if (ctype.contains("color")
                            || ci.get("hex").is_some()
                            || ci.get("r").is_some())
                            && wav_url.is_none()
                        {
                            if let Some(t) = title {
                                let rgb = ci
                                    .get("hex")
                                    .and_then(Value::as_str)
                                    .and_then(parse_hex_rgb)
                                    .or_else(|| {
                                        if let (Some(r), Some(g), Some(b)) = (
                                            ci.get("r").and_then(Value::as_i64),
                                            ci.get("g").and_then(Value::as_i64),
                                            ci.get("b").and_then(Value::as_i64),
                                        ) {
                                            Some(normalize_hatch_rgb(r, g, b))
                                        } else {
                                            None
                                        }
                                    });
                                color_catalog.insert(
                                    id,
                                    HatchColorCatalogItem {
                                        name: t.to_string(),
                                        rgb,
                                    },
                                );
                            }
                        } else if id != NO_SOUND_ID
                            && id != 0
                            && let Some(t) = title
                            && seen_sounds.insert(id)
                        {
                            let key = normalize_sound_key(t);
                            let fallback_url = RIOT_SOUNDS
                                .iter()
                                .find(|s| s.id == id || s.key == key)
                                .map(|s| s.url.to_string());
                            sound_catalog.push(HatchSoundCatalogItem {
                                id,
                                key,
                                label: t.to_string(),
                                url: wav_url.or(fallback_url),
                            });
                        }
                    }
                }
                // Ensure built-in RIOT_SOUNDS are always present in catalog even if Hatch omitted any
                for def in RIOT_SOUNDS {
                    if !sound_catalog.iter().any(|s| s.id == def.id) {
                        sound_catalog.push(HatchSoundCatalogItem {
                            id: def.id,
                            key: def.key.to_string(),
                            label: def.label.to_string(),
                            url: Some(def.url.to_string()),
                        });
                    }
                }

                // 1) Fetch touch-ring favorites (v2)
                let mut fav_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(fav_res) = self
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
                        if let Some(parsed) =
                            parse_hatch_routine_item(f, "favorite", &sound_catalog, &color_catalog)
                        {
                            fav_raw.push(parsed);
                        }
                    }
                }

                // 2) Fetch named routines (v2 types=routine)
                let mut routine_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(rt_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v2/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str()), ("types", "routine")])
                    .send()
                    .await
                    && let Ok(rt_json) = rt_res.json::<Value>().await
                    && let Some(rt_arr) = rt_json.get("payload").and_then(Value::as_array)
                {
                    for r in rt_arr {
                        if let Some(parsed) =
                            parse_hatch_routine_item(r, "routine", &sound_catalog, &color_catalog)
                        {
                            routine_raw.push(parsed);
                        }
                    }
                }

                // 3) Fetch v3 scheduled routines (schedules, Time-to-Rise, Time-for-Bed, alarms)
                let mut v3_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(v3_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v3/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str())])
                    .send()
                    .await
                    && let Ok(v3_json) = v3_res.json::<Value>().await
                    && let Some(v3_arr) = v3_json.get("payload").and_then(Value::as_array)
                {
                    for s in v3_arr {
                        if let Some(parsed) =
                            parse_hatch_routine_item(s, "schedule", &sound_catalog, &color_catalog)
                        {
                            v3_raw.push(parsed);
                        }
                    }
                }

                // Merge by ID, preferring the richer record (with steps / schedule metadata)
                let mut by_id: HashMap<i64, HatchRoutineDetail> = HashMap::new();
                let score_item = |d: &HatchRoutineDetail| -> usize {
                    d.steps.len() * 4
                        + usize::from(d.has_schedule) * 3
                        + usize::from(d.sound_name.is_some()) * 2
                        + usize::from(d.rgb.is_some())
                };
                for item in fav_raw.into_iter().chain(routine_raw).chain(v3_raw) {
                    by_id
                        .entry(item.id)
                        .and_modify(|existing| {
                            if score_item(&item) > score_item(existing) {
                                *existing = item.clone();
                            }
                        })
                        .or_insert(item);
                }

                let mut all_merged: Vec<HatchRoutineDetail> = by_id.into_values().collect();
                all_merged.sort_by_key(|r| (r.display_order.unwrap_or(i64::MAX), r.id));

                for item in all_merged {
                    if item.has_schedule {
                        schedules.push(item.clone());
                    }
                    if item.routine_type == "favorite" || !item.has_schedule {
                        favorites.push(item.clone());
                    }
                    routines.push(item);
                }
            }

            out.push(HatchDeviceMeta {
                name,
                thing_name: thing_name.to_string(),
                mac,
                product,
                favorites,
                routines,
                schedules,
                sound_catalog,
                color_catalog,
            });
        }
        Ok(out)
    }

    async fn get_shadow_http(
        &self,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        let encoded_thing = sigv4_uri_encode(thing_name);
        let wire_uri = format!("/things/{encoded_thing}/shadow");
        let canonical_uri = format!("/things/{}/shadow", sigv4_uri_encode(&encoded_thing));
        let url = format!("https://{}{}", sess.endpoint, wire_uri);
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "GET",
            &sess.endpoint,
            &canonical_uri,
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

    async fn update_shadow_http(
        &self,
        sess: &AwsSession,
        thing_name: &str,
        desired: &Value,
    ) -> IntegrationResult<Value> {
        let encoded_thing = sigv4_uri_encode(thing_name);
        let wire_uri = format!("/things/{encoded_thing}/shadow");
        let canonical_uri = format!("/things/{}/shadow", sigv4_uri_encode(&encoded_thing));
        let url = format!("https://{}{}", sess.endpoint, wire_uri);
        let body_val = json!({ "state": { "desired": desired } });
        let body_bytes =
            serde_json::to_vec(&body_val).map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "POST",
            &sess.endpoint,
            &canonical_uri,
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

    async fn mqtt_connect(
        &self,
        sess: &AwsSession,
        client_tag: &str,
    ) -> IntegrationResult<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    > {
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let wss_url = build_aws_iot_wss_url(sess, &amz_date);
        let mut ws_req = wss_url.into_client_request().map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch MQTT WS request error: {e}"))
        })?;
        ws_req
            .headers_mut()
            .insert("Sec-WebSocket-Protocol", HeaderValue::from_static("mqtt"));
        let (mut ws, _) = tokio_tungstenite::connect_async(ws_req)
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch MQTT WS connect error: {e}"))
            })?;
        let client_id = format!(
            "sentinel-{client_tag}-{}",
            Utc::now().timestamp_subsec_nanos() % 1_000_000
        );
        ws.send(Message::Binary(mqtt_build_connect(&client_id, 60).into()))
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch MQTT CONNECT send error: {e}"))
            })?;

        let mut buf: Vec<u8> = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        if (hdr >> 4) == 2 {
                            let rc = body.get(1).copied().unwrap_or(255);
                            if rc == 0 {
                                return Ok(ws);
                            }
                            return Err(IntegrationError::AuthFailed(format!(
                                "Hatch MQTT CONNACK rejected (rc={rc})"
                            )));
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => {
                    return Err(IntegrationError::ConnectionFailed(
                        "Hatch MQTT closed before CONNACK".into(),
                    ));
                }
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT read error before CONNACK: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        Err(IntegrationError::ConnectionFailed(
            "Hatch MQTT CONNACK timed out".into(),
        ))
    }

    async fn mqtt_get_shadow(
        &self,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        let mut ws = self.mqtt_connect(sess, "get").await?;
        let accepted = format!("$aws/things/{thing_name}/shadow/get/accepted");
        let rejected = format!("$aws/things/{thing_name}/shadow/get/rejected");
        let get_topic = format!("$aws/things/{thing_name}/shadow/get");
        ws.send(Message::Binary(
            mqtt_build_subscribe(1, &[accepted.clone(), rejected.clone()]).into(),
        ))
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Hatch MQTT SUB error: {e}")))?;

        let mut buf: Vec<u8> = Vec::new();
        let mut published_get = false;
        let deadline = Instant::now() + Duration::from_secs(7);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        match hdr >> 4 {
                            9 if !published_get => {
                                published_get = true;
                                ws.send(Message::Binary(
                                    mqtt_build_publish(&get_topic, b"{}").into(),
                                ))
                                .await
                                .map_err(|e| {
                                    IntegrationError::ConnectionFailed(format!(
                                        "Hatch MQTT shadow/get publish error: {e}"
                                    ))
                                })?;
                            }
                            3 => {
                                if let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body)
                                {
                                    if let Some(id) = pid {
                                        let _ = ws
                                            .send(Message::Binary(mqtt_build_puback(id).into()))
                                            .await;
                                    }
                                    if topic == accepted {
                                        let _ = ws.close(None).await;
                                        return serde_json::from_slice::<Value>(&payload).map_err(
                                            |e| {
                                                IntegrationError::Upstream(format!(
                                                    "Hatch MQTT shadow JSON parse error: {e}"
                                                ))
                                            },
                                        );
                                    }
                                    if topic == rejected {
                                        let _ = ws.close(None).await;
                                        return Err(IntegrationError::Upstream(format!(
                                            "Hatch MQTT shadow/get rejected: {}",
                                            String::from_utf8_lossy(&payload)
                                        )));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => break,
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT shadow/get stream error: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        let _ = ws.close(None).await;
        Err(IntegrationError::Upstream(
            "Hatch MQTT shadow/get timed out waiting for accepted shadow".into(),
        ))
    }

    async fn mqtt_update_shadow(
        &self,
        sess: &AwsSession,
        thing_name: &str,
        desired: &Value,
    ) -> IntegrationResult<Value> {
        let mut ws = self.mqtt_connect(sess, "upd").await?;
        let accepted = format!("$aws/things/{thing_name}/shadow/update/accepted");
        let rejected = format!("$aws/things/{thing_name}/shadow/update/rejected");
        let upd_topic = format!("$aws/things/{thing_name}/shadow/update");
        let payload = serde_json::to_vec(&json!({ "state": { "desired": desired } }))
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

        ws.send(Message::Binary(
            mqtt_build_subscribe(1, &[accepted.clone(), rejected.clone()]).into(),
        ))
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Hatch MQTT SUB error: {e}")))?;

        let mut buf: Vec<u8> = Vec::new();
        let mut published = false;
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        match hdr >> 4 {
                            9 if !published => {
                                published = true;
                                ws.send(Message::Binary(
                                    mqtt_build_publish(&upd_topic, &payload).into(),
                                ))
                                .await
                                .map_err(|e| {
                                    IntegrationError::ConnectionFailed(format!(
                                        "Hatch MQTT shadow/update publish error: {e}"
                                    ))
                                })?;
                            }
                            3 => {
                                if let Some((topic, pid, p)) = mqtt_parse_publish(hdr, &body) {
                                    if let Some(id) = pid {
                                        let _ = ws
                                            .send(Message::Binary(mqtt_build_puback(id).into()))
                                            .await;
                                    }
                                    if topic == accepted {
                                        let _ = ws.close(None).await;
                                        return Ok(serde_json::from_slice(&p)
                                            .unwrap_or_else(|_| json!({})));
                                    }
                                    if topic == rejected {
                                        let _ = ws.close(None).await;
                                        return Err(IntegrationError::Upstream(format!(
                                            "Hatch MQTT shadow/update rejected: {}",
                                            String::from_utf8_lossy(&p)
                                        )));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => break,
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT shadow/update stream error: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        let _ = ws.close(None).await;
        if published {
            Ok(json!({ "ok": true }))
        } else {
            Err(IntegrationError::Upstream(
                "Hatch MQTT shadow/update timed out".into(),
            ))
        }
    }

    async fn get_shadow(
        &self,
        instance_id: IntegrationInstanceId,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        let use_mqtt = self.prefer_mqtt.read().await.contains(&instance_id);
        if use_mqtt {
            return self.mqtt_get_shadow(sess, thing_name).await;
        }
        match self.get_shadow_http(sess, thing_name).await {
            Ok(val) => Ok(val),
            Err(http_err) => {
                tracing::warn!(
                    thing = %thing_name,
                    error = %http_err,
                    "Hatch HTTPS shadow GET failed; switching to native AWS IoT MQTT-over-WebSockets"
                );
                let val = self.mqtt_get_shadow(sess, thing_name).await?;
                self.prefer_mqtt.write().await.insert(instance_id);
                Ok(val)
            }
        }
    }

    async fn update_shadow(
        &self,
        instance_id: IntegrationInstanceId,
        sess: &AwsSession,
        thing_name: &str,
        desired: Value,
    ) -> IntegrationResult<Value> {
        let use_mqtt = self.prefer_mqtt.read().await.contains(&instance_id);
        if use_mqtt {
            return self.mqtt_update_shadow(sess, thing_name, &desired).await;
        }
        match self.update_shadow_http(sess, thing_name, &desired).await {
            Ok(val) => Ok(val),
            Err(http_err) => {
                tracing::warn!(
                    thing = %thing_name,
                    error = %http_err,
                    "Hatch HTTPS shadow POST failed; switching to native AWS IoT MQTT-over-WebSockets"
                );
                let val = self.mqtt_update_shadow(sess, thing_name, &desired).await?;
                self.prefer_mqtt.write().await.insert(instance_id);
                Ok(val)
            }
        }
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
            let shadow = match self.get_shadow(instance_id, &sess, &meta.thing_name).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(
                        thing = %meta.thing_name,
                        error = %e,
                        "Hatch discover_and_sync failed to fetch initial shadow"
                    );
                    json!({})
                }
            };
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
        let poll_interval_s = cfg.poll_interval_seconds.clamp(15, 300);

        loop {
            if cancel.is_cancelled() {
                break;
            }
            let sess = match self.ensure_session(instance_id, &cfg).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(error = %e, "Hatch session refresh failed; retrying in 15s");
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(15)) => continue,
                    }
                }
            };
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
                    Err(e) => {
                        tracing::warn!(error = %e, "Hatch device list fetch failed; retrying in 15s");
                        tokio::select! {
                            () = cancel.cancelled() => break,
                            () = tokio::time::sleep(Duration::from_secs(15)) => continue,
                        }
                    }
                }
            } else {
                metas
            };

            if metas.is_empty() {
                tokio::select! {
                    () = cancel.cancelled() => break,
                    () = tokio::time::sleep(Duration::from_secs(poll_interval_s)) => continue,
                }
            }

            // Primary real-time transport: persistent AWS IoT MQTT-over-WebSockets stream
            // so physical touch-ring taps, schedules, and Hatch app edits update Sentinel in <1s!
            match self.mqtt_connect(&sess, "sub").await {
                Ok(mut ws) => {
                    let mut meta_by_topic: HashMap<String, HatchDeviceMeta> = HashMap::new();
                    let mut topics: Vec<String> = Vec::with_capacity(metas.len() * 2);
                    for m in &metas {
                        let t_get = format!("$aws/things/{}/shadow/get/accepted", m.thing_name);
                        let t_doc = format!("$aws/things/{}/shadow/update/documents", m.thing_name);
                        meta_by_topic.insert(t_get.clone(), m.clone());
                        meta_by_topic.insert(t_doc.clone(), m.clone());
                        topics.push(t_get);
                        topics.push(t_doc);
                    }
                    if let Err(e) = ws
                        .send(Message::Binary(mqtt_build_subscribe(1, &topics).into()))
                        .await
                    {
                        tracing::warn!(error = %e, "Hatch MQTT subscribe failed");
                    } else {
                        let mut buf: Vec<u8> = Vec::new();
                        let mut requested_initial = false;
                        let mut ping_tick = tokio::time::interval(Duration::from_secs(25));
                        ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        ping_tick.tick().await;
                        let mut resync_tick = tokio::time::interval(Duration::from_secs(300));
                        resync_tick
                            .set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        resync_tick.tick().await;
                        let stream_started = Instant::now();

                        loop {
                            // Proactively recycle before STS credentials expire (~45 min)
                            if stream_started.elapsed() > Duration::from_secs(38 * 60) {
                                tracing::info!("Recycling Hatch MQTT stream before STS expiry");
                                break;
                            }
                            tokio::select! {
                                () = cancel.cancelled() => {
                                    let _ = ws.close(None).await;
                                    return Ok(());
                                }
                                _ = ping_tick.tick() => {
                                    if ws.send(Message::Binary(vec![0xC0, 0x00].into())).await.is_err() {
                                        break;
                                    }
                                }
                                _ = resync_tick.tick() => {
                                    for m in &metas {
                                        let topic = format!("$aws/things/{}/shadow/get", m.thing_name);
                                        if ws.send(Message::Binary(mqtt_build_publish(&topic, b"{}").into())).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                frame = ws.next() => {
                                    match frame {
                                        Some(Ok(Message::Binary(b))) => {
                                            buf.extend_from_slice(&b);
                                            while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                                                buf.drain(..used);
                                                match hdr >> 4 {
                                                    9 if !requested_initial => {
                                                        requested_initial = true;
                                                        for m in &metas {
                                                            let topic = format!("$aws/things/{}/shadow/get", m.thing_name);
                                                            let _ = ws.send(Message::Binary(mqtt_build_publish(&topic, b"{}").into())).await;
                                                        }
                                                    }
                                                    3 => {
                                                        if let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body) {
                                                            if let Some(id) = pid {
                                                                let _ = ws.send(Message::Binary(mqtt_build_puback(id).into())).await;
                                                            }
                                                            if let Some(meta) = meta_by_topic.get(&topic)
                                                                && let Ok(shadow) = serde_json::from_slice::<Value>(&payload)
                                                            {
                                                                let state = parse_hatch_shadow(meta, &shadow);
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
                                                    _ => {}
                                                }
                                            }
                                        }
                                        Some(Ok(Message::Ping(p))) => {
                                            let _ = ws.send(Message::Pong(p)).await;
                                        }
                                        Some(Ok(Message::Close(_))) | None => break,
                                        Some(Err(e)) => {
                                            tracing::warn!(error = %e, "Hatch MQTT stream disconnected; reconnecting");
                                            break;
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                    let _ = ws.close(None).await;
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(5)) => {}
                    }
                }
                Err(mqtt_err) => {
                    tracing::warn!(
                        error = %mqtt_err,
                        "Hatch MQTT-over-WebSockets connect failed; falling back to single poll cycle"
                    );
                    for meta in &metas {
                        match self.get_shadow_http(&sess, &meta.thing_name).await {
                            Ok(shadow) => {
                                let state = parse_hatch_shadow(meta, &shadow);
                                let health = if state
                                    .get("reachable")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(true)
                                {
                                    ResourceHealth::Healthy
                                } else {
                                    ResourceHealth::Unreachable
                                };
                                let _ = tx
                                    .send(ProviderEvent {
                                        external_resource_id: Some(meta.thing_name.clone()),
                                        event_type: "hatch.state.updated".into(),
                                        payload: state.clone(),
                                        state_patch: Some(state),
                                        health: Some(health),
                                    })
                                    .await;
                            }
                            Err(e) => {
                                tracing::warn!(
                                    thing = %meta.thing_name,
                                    error = %e,
                                    "Hatch fallback HTTPS shadow poll failed"
                                );
                            }
                        }
                    }
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(poll_interval_s)) => {}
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
                        let explicit_sound_id = input.get("sound_id").and_then(Value::as_i64);
                        let raw_sound = input
                            .get("sound")
                            .or_else(|| input.get("preset_mode"))
                            .and_then(Value::as_str)
                            .unwrap_or("white_noise");
                        let key = normalize_sound_key(raw_sound);
                        if key == "none" && explicit_sound_id.is_none() {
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
                            let tid = explicit_sound_id
                                .or_else(|| rest_plus_sound_id(&key))
                                .unwrap_or(3);
                            json!({ "isPowered": true, "a": { "t": tid } })
                        } else if product == "restMini" {
                            let tid = explicit_sound_id
                                .or_else(|| rest_mini_sound_id(&key))
                                .unwrap_or(10126);
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "step": 1,
                                    "sound": { "id": tid, "until": "indefinite" }
                                }
                            })
                        } else {
                            let cat_match = explicit_sound_id
                                .and_then(|sid| meta.sound_catalog.iter().find(|s| s.id == sid))
                                .or_else(|| meta.sound_catalog.iter().find(|s| s.key == key));
                            let (sid, surl) = if let Some(c) = cat_match {
                                (c.id, c.url.as_deref())
                            } else {
                                let def = RIOT_SOUNDS
                                    .iter()
                                    .find(|s| s.key == key)
                                    .unwrap_or(&RIOT_SOUNDS[0]);
                                (def.id, Some(def.url))
                            };
                            let mut sound_obj = json!({
                                "id": sid,
                                "mute": false,
                                "until": "indefinite",
                            });
                            if let Some(u) = surl
                                && let Some(m) = sound_obj.as_object_mut()
                            {
                                m.insert("url".into(), json!(u));
                            }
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
                    "play_favorite" | "play_routine" => {
                        let fav_id = input
                            .get("routine_id")
                            .or_else(|| input.get("favorite_id"))
                            .and_then(Value::as_i64)
                            .or_else(|| {
                                let name_q = input
                                    .get("routine_name")
                                    .or_else(|| input.get("favorite_name"))
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                meta.routines
                                    .iter()
                                    .chain(meta.favorites.iter())
                                    .chain(meta.schedules.iter())
                                    .find(|f| {
                                        f.name.to_ascii_lowercase().contains(&name_q)
                                            || f.display_name.to_ascii_lowercase().contains(&name_q)
                                    })
                                    .map(|f| f.id)
                            })
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(
                                    "Specify a valid routine_id, favorite_id, or routine_name"
                                        .into(),
                                )
                            })?;
                        let step = input.get("step").and_then(Value::as_i64).unwrap_or(1);
                        json!({ "current": { "srId": fav_id, "step": step, "playing": "routine" } })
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
                    "set_clock" => {
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let bri = input
                            .get("brightness")
                            .and_then(Value::as_u64)
                            .unwrap_or(50)
                            .min(100) as u8;
                        if enabled {
                            json!({ "clock": { "flags": RIOT_FLAG_CLOCK_ON, "i": pct_to_iot(bri) } })
                        } else {
                            json!({ "clock": { "flags": 0, "i": 655 } })
                        }
                    }
                    "set_routine_enabled" => {
                        let routine_id = input
                            .get("routine_id")
                            .and_then(Value::as_i64)
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig("routine_id is required".into())
                            })?;
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let target = meta
                            .routines
                            .iter()
                            .chain(meta.schedules.iter())
                            .chain(meta.favorites.iter())
                            .find(|r| r.id == routine_id)
                            .cloned()
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(format!(
                                    "Hatch routine {routine_id} not found"
                                ))
                            })?;
                        let mrd = json!({
                            "id": target.id,
                            "name": target.name,
                            "active": target.active,
                            "enabled": enabled,
                            "displayOrder": target.display_order,
                            "startTime": target.start_time_raw,
                            "endTime": target.end_time_raw,
                        });
                        let edit_res = self
                            .http
                            .post(format!(
                                "{HATCH_API_BASE}/service/app/routine/v2/editMultiple"
                            ))
                            .header("X-HatchBaby-Auth", &sess.auth_token)
                            .json(&json!({
                                "mrds": [mrd],
                                "type": target.routine_type,
                            }))
                            .send()
                            .await
                            .map_err(|e| {
                                IntegrationError::ConnectionFailed(format!(
                                    "Hatch routine update failed: {e}"
                                ))
                            })?;
                        if let Ok(edit_json) = edit_res.json::<Value>().await
                            && let Some(payload) = edit_json.get("payload")
                            && payload
                                .get("confirmDataVersion")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                            && let Some(dv) = payload.get("dataVersion").and_then(Value::as_str)
                        {
                            let _ = self
                                .http
                                .post(format!(
                                    "{HATCH_API_BASE}/service/app/routine/v2/confirmDataVersion"
                                ))
                                .header("X-HatchBaby-Auth", &sess.auth_token)
                                .json(&json!({
                                    "macAddress": meta.mac,
                                    "dataVersion": dv,
                                    "success": true,
                                    "returnAllRoutines": true,
                                }))
                                .send()
                                .await;
                        }
                        // Refresh cached metadata from Hatch Cloud so schedules reflect the change immediately
                        let refreshed_meta =
                            match self.fetch_account_devices(&sess.auth_token).await {
                                Ok(list) => {
                                    let found = list
                                        .iter()
                                        .find(|d| d.thing_name == meta.thing_name)
                                        .cloned();
                                    self.devices.write().await.insert(instance_id, list);
                                    found.unwrap_or_else(|| meta.clone())
                                }
                                Err(_) => meta.clone(),
                            };
                        let refreshed = self
                            .get_shadow(instance_id, &sess, &refreshed_meta.thing_name)
                            .await
                            .unwrap_or_else(|_| json!({}));
                        let state = parse_hatch_shadow(&refreshed_meta, &refreshed);
                        return Ok(ProviderCommandResult {
                            confirmed: true,
                            state_patch: Some(state.clone()),
                            output: state,
                        });
                    }
                    "refresh_routines" => {
                        let refreshed_meta =
                            match self.fetch_account_devices(&sess.auth_token).await {
                                Ok(list) => {
                                    let found = list
                                        .iter()
                                        .find(|d| d.thing_name == meta.thing_name)
                                        .cloned();
                                    self.devices.write().await.insert(instance_id, list);
                                    found.unwrap_or_else(|| meta.clone())
                                }
                                Err(_) => meta.clone(),
                            };
                        let refreshed = self
                            .get_shadow(instance_id, &sess, &refreshed_meta.thing_name)
                            .await
                            .unwrap_or_else(|_| json!({}));
                        let state = parse_hatch_shadow(&refreshed_meta, &refreshed);
                        return Ok(ProviderCommandResult {
                            confirmed: true,
                            state_patch: Some(state.clone()),
                            output: state,
                        });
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

        let _resp = self
            .update_shadow(instance_id, &sess, &meta.thing_name, desired)
            .await?;
        let refreshed = self
            .get_shadow(instance_id, &sess, &meta.thing_name)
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
        let fav = HatchRoutineDetail {
            id: 42,
            name: "Bedtime".into(),
            display_name: "Bedtime".into(),
            routine_type: "favorite".into(),
            active: true,
            enabled: true,
            display_order: Some(0),
            has_schedule: false,
            start_time: None,
            end_time: None,
            start_time_raw: None,
            end_time_raw: None,
            days_of_week: None,
            days_label: None,
            sound_id: Some(10137),
            sound_name: Some("White Noise".into()),
            volume: Some(40),
            color_name: Some("Amber".into()),
            rgb: Some([255, 130, 20]),
            brightness: Some(30),
            duration_minutes: None,
            steps: vec![],
        };
        let meta = HatchDeviceMeta {
            name: "Freddy's Hatch".into(),
            thing_name: "riot-abc".into(),
            mac: "AA:BB:CC:DD:EE:FF".into(),
            product: "riot".into(),
            favorites: vec![fav.clone()],
            routines: vec![fav],
            schedules: vec![],
            sound_catalog: vec![],
            color_catalog: HashMap::new(),
        };
        let shadow = json!({
            "state": {
                "reported": {
                    "connected": true,
                    "toddlerLockOn": true,
                    "deviceInfo": { "f": "3.1.2", "b": 88 },
                    "current": {
                        "playing": "routine",
                        "srId": 42,
                        "step": 1,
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
        assert_eq!(st["current_routine_id"], json!(42));
        assert_eq!(st["active_routine_name"], json!("Bedtime"));
    }

    #[test]
    fn parses_hatch_routines_steps_schedules_and_custom_labels() {
        let raw_custom = json!({
            "id": 153831635,
            "name": "Custom",
            "type": "routine",
            "active": true,
            "enabled": true,
            "startTime": "2025-07-20 19:30:00",
            "endTime": "2025-07-21 07:00:00",
            "daysOfWeek": 127,
            "steps": [
                {
                    "name": "Sleep",
                    "duration": 1800,
                    "sound": { "id": 10137, "v": 29491 },
                    "color": { "id": 9999, "r": 65535, "g": 7710, "b": 2570, "i": 16384 }
                }
            ]
        });
        let Some(parsed) = parse_hatch_routine_item(&raw_custom, "routine", &[], &HashMap::new())
        else {
            panic!("routine should parse");
        };
        assert!(parsed.has_schedule);
        assert_eq!(parsed.start_time.as_deref(), Some("7:30 PM"));
        assert_eq!(parsed.end_time.as_deref(), Some("7:00 AM"));
        assert_eq!(parsed.days_label.as_deref(), Some("Every day"));
        assert_eq!(parsed.sound_name.as_deref(), Some("White Noise"));
        assert_eq!(parsed.volume, Some(45));
        assert_eq!(parsed.brightness, Some(25));
        assert_eq!(parsed.duration_minutes, Some(30));
        assert!(parsed.display_name.contains("White Noise 45%"));
        assert!(parsed.display_name.contains("7:30 PM"));
    }

    #[test]
    fn sigv4_encodes_colons_and_builds_iot_wss_url() {
        assert_eq!(
            sigv4_uri_encode("00:11:22:33:44:55-riot"),
            "00%3A11%3A22%3A33%3A44%3A55-riot"
        );
        let sess = AwsSession {
            auth_token: "tok".into(),
            region: "us-east-1".into(),
            endpoint: "example-ats.iot.us-east-1.amazonaws.com".into(),
            access_key: "ASIAEXAMPLE".into(),
            secret_key: "secret".into(),
            session_token: "IQoJ+/=".into(),
            expires_at: Instant::now() + Duration::from_secs(60),
        };
        let url = build_aws_iot_wss_url(&sess, "20261205T235959Z");
        assert!(url.starts_with("wss://example-ats.iot.us-east-1.amazonaws.com/mqtt?"));
        assert!(url.contains("iotdevicegateway"));
        let sig_pos = url.find("&X-Amz-Signature=").unwrap_or(0);
        let tok_pos = url.find("&X-Amz-Security-Token=").unwrap_or(0);
        assert!(sig_pos > 0 && tok_pos > sig_pos);
        assert!(url.ends_with("IQoJ%2B%2F%3D"));
    }

    #[test]
    fn mqtt_packet_codec_roundtrips_publish() {
        let pkt = mqtt_build_publish(
            "$aws/things/00:11:22:33:44:55-riot/shadow/get/accepted",
            br#"{"state":{"reported":{"connected":true}}}"#,
        );
        let Some((hdr, body, used)) = mqtt_decode_packet(&pkt) else {
            panic!("mqtt packet should decode");
        };
        assert_eq!(used, pkt.len());
        assert_eq!(hdr >> 4, 3);
        let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body) else {
            panic!("publish should parse");
        };
        assert_eq!(
            topic,
            "$aws/things/00:11:22:33:44:55-riot/shadow/get/accepted"
        );
        assert!(pid.is_none());
        assert_eq!(payload, br#"{"state":{"reported":{"connected":true}}}"#);
    }

    #[test]
    fn parses_riot_scheduled_routine_update_documents_envelope() {
        let bedtime = HatchRoutineDetail {
            id: 292_582_827,
            name: "Calming Melody".into(),
            display_name: "Calming Melody".into(),
            routine_type: "sleep".into(),
            active: true,
            enabled: true,
            display_order: Some(5),
            has_schedule: true,
            start_time: Some("6:45 PM".into()),
            end_time: None,
            start_time_raw: None,
            end_time_raw: None,
            days_of_week: Some(127),
            days_label: Some("Every day".into()),
            sound_id: Some(30468),
            sound_name: Some("Calming Melody".into()),
            volume: Some(45),
            color_name: Some("Orange".into()),
            rgb: Some([255, 173, 50]),
            brightness: Some(40),
            duration_minutes: Some(15),
            steps: vec![
                HatchRoutineStep {
                    index: 1,
                    name: Some("Calming Melody".into()),
                    sound_id: Some(30468),
                    sound_name: Some("Calming Melody".into()),
                    volume: Some(45),
                    color_name: Some("Orange".into()),
                    rgb: Some([255, 173, 50]),
                    brightness: Some(40),
                    duration_minutes: Some(15),
                },
                HatchRoutineStep {
                    index: 2,
                    name: Some("Brown Noise".into()),
                    sound_id: Some(10200),
                    sound_name: Some("Brown Noise".into()),
                    volume: Some(38),
                    color_name: Some("Orange".into()),
                    rgb: Some([255, 173, 50]),
                    brightness: Some(66),
                    duration_minutes: None,
                },
            ],
        };
        let meta = HatchDeviceMeta {
            name: "Nursery Hatch".into(),
            thing_name: "00:11:22:33:44:55-riot".into(),
            mac: "00:11:22:33:44:55".into(),
            product: "riot".into(),
            favorites: vec![],
            routines: vec![bedtime.clone()],
            schedules: vec![bedtime],
            sound_catalog: vec![],
            color_catalog: HashMap::new(),
        };
        // Simulate AWS IoT `update/documents` where `current` only specifies routine/step
        let envelope = json!({
            "current": {
                "state": {
                    "reported": {
                        "connected": true,
                        "current": {
                            "playing": "routine",
                            "srId": 292_582_827,
                            "step": 2
                        }
                    }
                }
            }
        });
        let st = parse_hatch_shadow(&meta, &envelope);
        assert_eq!(st["on"], json!(true));
        assert_eq!(st["is_playing"], json!(true));
        assert_eq!(st["is_light_on"], json!(true));
        assert_eq!(st["sound_name"], json!("Brown Noise"));
        assert_eq!(st["volume"], json!(38));
        assert_eq!(st["brightness"], json!(66));
    }
}
