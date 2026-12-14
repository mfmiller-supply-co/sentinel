//! Sandboxed, default-deny Guest Portal HTTP API and Admin Configuration routes.
//!
//! Security invariants:
//! - Disabled by default until explicitly enabled by an admin.
//! - Public responses NEVER include admin secrets, pass tokens, PIN codes, internal IPs,
//!   integration IDs, or non-allowlisted devices.
//! - Guest commands are restricted to an explicit per-device allowlist and safe command subset
//!   (lights/switches and clamped thermostat setpoints only — never cameras, locks, reboots,
//!   network changes, or House Registry mutations).
//! - Failed PIN / pass attempts are rate-limited.

use std::collections::{BTreeMap, HashSet};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration as StdDuration;

use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::IntoResponse;
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;

use sentinel_application::RuntimeSignal;
use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, DomainEvent, PermissionScope, Resource,
};
use sentinel_storage::{GuestPassRecord, NewGuestPassRecord};

use crate::intelligence_routes::build_house_binder;
use crate::{ApiError, ApiState, LoginRateLimiter, authenticate, login_rate_key};

pub const GUEST_PORTAL_PREF_KEY: &str = "guest_portal_config";

#[derive(Debug, Clone, Default)]
pub struct GuestListenerInfo {
    pub listen_addr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GuestSearchEngine {
    pub prefix: String,
    pub name: String,
    pub url: String,
}

impl Default for GuestSearchEngine {
    fn default() -> Self {
        Self {
            prefix: "ddg".into(),
            name: "DuckDuckGo".into(),
            url: "https://duckduckgo.com/?q=%s".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GuestNote {
    pub id: String,
    pub title: String,
    pub body: String,
    pub icon: String,
    /// Card width on desktop grid: "half" (1 col) or "full" (2 cols).
    pub span: String,
}

impl Default for GuestNote {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            title: "House Info".into(),
            body: String::new(),
            icon: "info".into(),
            span: "half".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GuestLink {
    pub id: String,
    pub name: String,
    pub url: String,
    pub description: String,
    pub category: String,
}

impl Default for GuestLink {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name: String::new(),
            url: String::new(),
            description: String::new(),
            category: "Quick Link".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GuestAllowedDevice {
    pub resource_id: String,
    pub label: Option<String>,
    pub allow_power: bool,
    pub allow_brightness: bool,
    pub allow_climate: bool,
    pub allow_hatch: bool,
    pub read_only: bool,
    pub min_temp_f: Option<f64>,
    pub max_temp_f: Option<f64>,
}

impl Default for GuestAllowedDevice {
    fn default() -> Self {
        Self {
            resource_id: String::new(),
            label: None,
            allow_power: true,
            allow_brightness: true,
            allow_climate: false,
            allow_hatch: false,
            read_only: false,
            min_temp_f: Some(64.0),
            max_temp_f: Some(76.0),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct SitterContact {
    pub name: String,
    pub role: String,
    pub phone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BabysitterProfile {
    pub child_name: String,
    pub bedtime_hhmm: String,
    pub monitor_notes: String,
    pub bedtime_routine: String,
    pub allergies_notes: String,
    pub house_address: String,
    pub emergency_contacts: Vec<SitterContact>,
    pub allowed_devices: Vec<GuestAllowedDevice>,
}

impl Default for BabysitterProfile {
    fn default() -> Self {
        Self {
            child_name: String::new(),
            bedtime_hhmm: "19:00".into(),
            monitor_notes: "Dedicated audio/video monitor is plugged in on the kitchen counter — no nursery cameras are exposed here.".into(),
            bedtime_routine: "Dim lights, turn on Hatch sound machine, and check the room temperature sensor below.".into(),
            allergies_notes: String::new(),
            house_address: String::new(),
            emergency_contacts: Vec::new(),
            allowed_devices: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GuestPortalConfig {
    pub enabled: bool,
    pub hero_badge: String,
    pub title: String,
    pub subtitle: String,
    /// Access policy: "open" (for isolated Guest VLAN), "pass" (QR magic link), or "pin" (house PIN).
    pub access_mode: String,
    pub pass_token: String,
    pub pin_code: String,
    pub theme_id: String,
    pub show_clock: bool,
    pub show_weather: bool,
    pub footer_text: String,
    /// Display order of portal sections: "devices", "links", "notes", "wifi".
    pub section_order: Vec<String>,
    /// Optional list of section IDs explicitly hidden from guests.
    pub hidden_sections: Vec<String>,
    pub wifi_ssid: String,
    pub wifi_password: String,
    /// "WPA" or "nopass"
    pub wifi_security: String,
    pub search_enabled: bool,
    pub search_default_engine: String,
    pub search_engines: Vec<GuestSearchEngine>,
    pub house_notes: Vec<GuestNote>,
    pub links: Vec<GuestLink>,
    pub allowed_devices: Vec<GuestAllowedDevice>,
    /// Optional custom public URL for QR codes (e.g. "https://guest.yourdomain.com/guest").
    pub public_url: String,
    /// Automatically authorize UniFi External Portal clients once guest access is unlocked.
    pub captive_auto_authorize: bool,
    /// Wi-Fi authorization duration in minutes when acting as a UniFi External Portal Server.
    pub captive_session_minutes: u32,
    /// Babysitter / Sitter Mode profile (Hatch sleep machine, room temp sensor, approved lights, bedtime & emergency card).
    #[serde(default)]
    pub babysitter: BabysitterProfile,
}

fn default_section_order() -> Vec<String> {
    vec![
        "devices".into(),
        "links".into(),
        "notes".into(),
        "wifi".into(),
    ]
}

impl Default for GuestPortalConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hero_badge: "Guest Access".into(),
            title: "Welcome Home".into(),
            subtitle: "Everything you need for a comfortable stay.".into(),
            access_mode: "pass".into(),
            pass_token: generate_pass_token(),
            pin_code: "2468".into(),
            theme_id: "gruvbox-dark-medium".into(),
            show_clock: true,
            show_weather: true,
            footer_text: "Hosted privately on this home network · Powered by Sentinel".into(),
            section_order: default_section_order(),
            hidden_sections: vec![],
            wifi_ssid: String::new(),
            wifi_password: String::new(),
            wifi_security: "WPA".into(),
            search_enabled: true,
            search_default_engine: "ddg".into(),
            search_engines: vec![
                GuestSearchEngine {
                    prefix: "ddg".into(),
                    name: "DuckDuckGo".into(),
                    url: "https://duckduckgo.com/?q=%s".into(),
                },
                GuestSearchEngine {
                    prefix: "g".into(),
                    name: "Google".into(),
                    url: "https://www.google.com/search?q=%s".into(),
                },
                GuestSearchEngine {
                    prefix: "maps".into(),
                    name: "Maps".into(),
                    url: "https://www.google.com/maps/search/%s".into(),
                },
                GuestSearchEngine {
                    prefix: "w".into(),
                    name: "Wikipedia".into(),
                    url: "https://en.wikipedia.org/w/index.php?search=%s".into(),
                },
            ],
            house_notes: vec![
                GuestNote {
                    id: "welcome-tv".into(),
                    title: "TV & Streaming".into(),
                    body: "Use the Apple TV remote on the coffee table — all streaming apps are signed into the Guest profile.".into(),
                    icon: "tv".into(),
                    span: "half".into(),
                },
                GuestNote {
                    id: "welcome-coffee".into(),
                    title: "Coffee & Kitchen".into(),
                    body: "Help yourself to anything in the fridge, pantry, or coffee bar.".into(),
                    icon: "coffee".into(),
                    span: "half".into(),
                },
            ],
            links: vec![],
            allowed_devices: vec![],
            public_url: String::new(),
            captive_auto_authorize: true,
            captive_session_minutes: 1440,
            babysitter: BabysitterProfile::default(),
        }
    }
}

pub fn guest_public_router() -> Router<ApiState> {
    Router::new()
        .route("/guest/portal", get(get_guest_portal))
        .route("/guest/events", get(stream_guest_events))
        .route("/guest/command", post(post_guest_command))
        .route("/guest/unifi-authorize", post(post_guest_unifi_authorize))
}

pub fn guest_admin_router() -> Router<ApiState> {
    Router::new()
        .route(
            "/admin/guest-portal",
            get(get_admin_guest_portal).put(put_admin_guest_portal),
        )
        .route("/admin/guest-portal/rotate-pass", post(rotate_guest_pass))
        .route(
            "/admin/guest-passes",
            get(list_guest_passes).post(create_guest_pass),
        )
        .route("/admin/guest-passes/{id}/revoke", post(revoke_guest_pass))
        .route("/admin/guest-passes/{id}", delete(delete_guest_pass))
        .route(
            "/admin/babysitter-pass/quick",
            post(create_quick_babysitter_pass),
        )
}

fn generate_pass_token() -> String {
    let raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    raw[..24].to_string()
}

fn ct_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() || ab.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn load_guest_config(state: &ApiState) -> GuestPortalConfig {
    let Ok(Some(val)) = state
        .app
        .store()
        .get_preference(GUEST_PORTAL_PREF_KEY)
        .await
    else {
        return GuestPortalConfig::default();
    };
    let mut cfg: GuestPortalConfig = serde_json::from_value(val).unwrap_or_default();
    if cfg.pass_token.trim().is_empty() {
        cfg.pass_token = generate_pass_token();
    }
    if !matches!(cfg.access_mode.as_str(), "open" | "pass" | "pin") {
        cfg.access_mode = "pass".into();
    }
    cfg
}

fn sanitize_guest_config(mut cfg: GuestPortalConfig) -> Result<GuestPortalConfig, String> {
    cfg.hero_badge = cfg.hero_badge.trim().chars().take(48).collect();
    if cfg.hero_badge.is_empty() {
        cfg.hero_badge = "Guest Access".into();
    }
    cfg.title = cfg.title.trim().chars().take(80).collect();
    if cfg.title.is_empty() {
        cfg.title = "Welcome Home".into();
    }
    cfg.subtitle = cfg.subtitle.trim().chars().take(200).collect();
    cfg.footer_text = cfg.footer_text.trim().chars().take(160).collect();

    const VALID_SECTIONS: [&str; 4] = ["devices", "links", "notes", "wifi"];
    let mut normalized_order: Vec<String> = Vec::with_capacity(4);
    for s in &cfg.section_order {
        if VALID_SECTIONS.contains(&s.as_str()) && !normalized_order.contains(s) {
            normalized_order.push(s.clone());
        }
    }
    for s in VALID_SECTIONS {
        if !normalized_order.iter().any(|x| x == s) {
            normalized_order.push(s.into());
        }
    }
    cfg.section_order = normalized_order;
    cfg.hidden_sections
        .retain(|s| VALID_SECTIONS.contains(&s.as_str()));

    if !matches!(cfg.access_mode.as_str(), "open" | "pass" | "pin") {
        return Err("access_mode must be 'open', 'pass', or 'pin'".into());
    }
    if cfg.pass_token.trim().len() < 8 {
        cfg.pass_token = generate_pass_token();
    }
    cfg.pin_code = cfg
        .pin_code
        .trim()
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(12)
        .collect();
    if cfg.access_mode == "pin" && cfg.pin_code.len() < 4 {
        return Err("PIN code must be at least 4 characters when access_mode is 'pin'".into());
    }
    if !matches!(cfg.wifi_security.as_str(), "WPA" | "nopass") {
        cfg.wifi_security = "WPA".into();
    }
    cfg.search_engines.retain(|e| {
        !e.prefix.trim().is_empty()
            && !e.name.trim().is_empty()
            && (e.url.starts_with("http://") || e.url.starts_with("https://"))
    });
    cfg.links.retain(|l| {
        !l.name.trim().is_empty() && (l.url.starts_with("http://") || l.url.starts_with("https://"))
    });
    for note in &mut cfg.house_notes {
        if !matches!(note.span.as_str(), "half" | "full") {
            note.span = "half".into();
        }
    }
    cfg.house_notes.truncate(24);
    cfg.links.truncate(40);
    cfg.allowed_devices.truncate(40);
    for dev in &mut cfg.allowed_devices {
        if let (Some(min_t), Some(max_t)) = (dev.min_temp_f, dev.max_temp_f)
            && min_t > max_t
        {
            dev.min_temp_f = Some(max_t);
            dev.max_temp_f = Some(min_t);
        }
    }
    cfg.public_url = cfg.public_url.trim().chars().take(200).collect();
    if !cfg.public_url.is_empty()
        && !cfg.public_url.starts_with("http://")
        && !cfg.public_url.starts_with("https://")
    {
        return Err("public_url must start with http:// or https://".into());
    }
    cfg.captive_session_minutes = cfg.captive_session_minutes.clamp(5, 43_200);
    Ok(cfg)
}

#[derive(Deserialize)]
struct GuestPortalQuery {
    pass: Option<String>,
    pin: Option<String>,
}

enum GuestAccessResult {
    Allowed { named_pass: Option<GuestPassRecord> },
    Expired { label: String },
    Denied,
}

async fn resolve_guest_access(
    state: &ApiState,
    cfg: &GuestPortalConfig,
    headers: &HeaderMap,
    query_pass: Option<&str>,
    query_pin: Option<&str>,
    limiter: &LoginRateLimiter,
) -> Result<GuestAccessResult, u64> {
    let provided_pass = query_pass
        .or_else(|| {
            headers
                .get("x-guest-pass")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
        })
        .filter(|s| !s.is_empty());

    let provided_pin = query_pin
        .or_else(|| {
            headers
                .get("x-guest-pin")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
        })
        .filter(|s| !s.is_empty());

    // Always allow a valid named pass token even in pin/open modes so hosts can hand out
    // scoped sitter/contractor/weekend passes with auto-expiry & House Binder access.
    if let Some(candidate) = provided_pass
        && let Ok(Some(pass)) = state
            .app
            .store()
            .find_guest_pass_by_token(candidate.to_string())
            .await
    {
        let now = Utc::now();
        let expired = pass.revoked || pass.expires_at.is_some_and(|exp| exp <= now);
        if expired {
            return Ok(GuestAccessResult::Expired { label: pass.label });
        }
        let key = login_rate_key(headers, "guest-portal");
        limiter.clear(&key);
        let should_emit = pass
            .last_used_at
            .is_none_or(|ts| now - ts > Duration::minutes(15));
        let _ = state
            .app
            .store()
            .touch_guest_pass_used(pass.id.clone())
            .await;
        if should_emit {
            let ev = DomainEvent::new(
                "guest.pass_used",
                "sentinel.guest",
                None,
                json!({
                    "pass_id": pass.id,
                    "label": pass.label,
                    "pass_type": pass.pass_type,
                    "include_binder": pass.include_binder,
                }),
            );
            let _ = state.app.store().insert_event(&ev).await;
            state.app.events().publish(ev).await;
        }
        return Ok(GuestAccessResult::Allowed {
            named_pass: Some(pass),
        });
    }

    if cfg.access_mode == "open" {
        return Ok(GuestAccessResult::Allowed { named_pass: None });
    }

    let key = login_rate_key(headers, "guest-portal");
    limiter.check(&key)?;

    match cfg.access_mode.as_str() {
        "pass" => match provided_pass {
            Some(candidate) if ct_eq(candidate, &cfg.pass_token) => {
                limiter.clear(&key);
                Ok(GuestAccessResult::Allowed { named_pass: None })
            }
            Some(_) => {
                limiter.record_failure(key);
                Ok(GuestAccessResult::Denied)
            }
            None => Ok(GuestAccessResult::Denied),
        },
        "pin" => match provided_pin {
            Some(candidate) if ct_eq(candidate, &cfg.pin_code) => {
                limiter.clear(&key);
                Ok(GuestAccessResult::Allowed { named_pass: None })
            }
            Some(_) => {
                limiter.record_failure(key);
                Ok(GuestAccessResult::Denied)
            }
            None => Ok(GuestAccessResult::Denied),
        },
        _ => Ok(GuestAccessResult::Denied),
    }
}

fn project_safe_device_state(resource: &Resource, rule: &GuestAllowedDevice) -> Value {
    let mut safe_state = serde_json::Map::new();
    for key in [
        "online",
        "reachable",
        "on",
        "brightness",
        "color_temp_k",
        "temperature_f",
        "temperature_c",
        "current_temperature_f",
        "temperature",
        "target_temp_f",
        "target_temp_c",
        "heat_setpoint_f",
        "cool_setpoint_f",
        "humidity_pct",
        "humidity",
        "mode",
        "hvac_action",
        // Hatch Rest sleep machine safe telemetry
        "is_playing",
        "is_light_on",
        "volume",
        "sound_name",
        "sound_id",
        "rgb",
        "playing_source",
        "active_routine_name",
        "current_routine_id",
        "current_step",
        "toddler_lock",
        "clock_on",
        "clock_brightness",
        "favorites",
        "routines",
        "schedules",
        "available_sounds",
    ] {
        if let Some(v) = resource.state.get(key) {
            safe_state.insert(key.into(), v.clone());
        }
    }
    let min_f = rule.min_temp_f.unwrap_or(64.0).clamp(55.0, 80.0);
    let max_f = rule.max_temp_f.unwrap_or(76.0).clamp(min_f, 85.0);
    let is_hatch = resource
        .metadata
        .get("provider")
        .and_then(Value::as_str)
        .is_some_and(|p| p.contains("hatch"))
        || resource.name.to_ascii_lowercase().contains("hatch");
    json!({
        "id": resource.id,
        "name": rule.label.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&resource.name),
        "kind": resource.kind,
        "health": resource.health,
        "is_hatch": is_hatch,
        "allow_power": rule.allow_power,
        "allow_brightness": rule.allow_brightness,
        "allow_climate": rule.allow_climate,
        "allow_hatch": rule.allow_hatch || is_hatch,
        "read_only": rule.read_only,
        "min_temp_f": min_f,
        "max_temp_f": max_f,
        "state": Value::Object(safe_state),
    })
}

async fn get_guest_portal(
    State(state): State<ApiState>,
    Extension(limiter): Extension<Arc<LoginRateLimiter>>,
    headers: HeaderMap,
    Query(q): Query<GuestPortalQuery>,
) -> Result<Json<Value>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let cfg = load_guest_config(&state).await;

    if !cfg.enabled {
        return Ok(Json(json!({
            "enabled": false,
            "unlocked": false,
            "access_mode": cfg.access_mode,
            "title": cfg.title,
            "subtitle": cfg.subtitle,
            "theme_id": cfg.theme_id,
        })));
    }

    let active_pass = match resolve_guest_access(
        &state,
        &cfg,
        &headers,
        q.pass.as_deref(),
        q.pin.as_deref(),
        &limiter,
    )
    .await
    {
        Ok(GuestAccessResult::Allowed { named_pass }) => named_pass,
        Ok(GuestAccessResult::Expired { label }) => {
            return Ok(Json(json!({
                "enabled": true,
                "unlocked": false,
                "pass_expired": true,
                "expired_pass_label": label,
                "invalid_credential": true,
                "access_mode": cfg.access_mode,
                "title": cfg.title,
                "subtitle": cfg.subtitle,
                "theme_id": cfg.theme_id,
            })));
        }
        Ok(GuestAccessResult::Denied) => {
            let attempted = q.pass.is_some()
                || q.pin.is_some()
                || headers.contains_key("x-guest-pass")
                || headers.contains_key("x-guest-pin");
            return Ok(Json(json!({
                "enabled": true,
                "unlocked": false,
                "invalid_credential": attempted,
                "access_mode": cfg.access_mode,
                "title": cfg.title,
                "subtitle": cfg.subtitle,
                "theme_id": cfg.theme_id,
            })));
        }
        Err(wait_secs) => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                format!("Too many invalid attempts. Please try again in {wait_secs}s."),
                corr,
            ));
        }
    };

    let is_sitter_pass = active_pass
        .as_ref()
        .is_some_and(|p| p.pass_type.eq_ignore_ascii_case("sitter"));
    let effective_allowed_devices: &[GuestAllowedDevice] =
        if is_sitter_pass && !cfg.babysitter.allowed_devices.is_empty() {
            &cfg.babysitter.allowed_devices
        } else {
            &cfg.allowed_devices
        };

    // Load only explicitly allowlisted devices (strict default-deny!)
    let mut safe_devices = Vec::new();
    if !effective_allowed_devices.is_empty() {
        let sys_actor = ActorContext::system("guest-portal-read");
        if let Ok(all_resources) = state.app.list_resources(&sys_actor).await {
            let by_id: BTreeMap<String, Resource> = all_resources
                .into_iter()
                .map(|r| (r.id.to_string(), r))
                .collect();
            for rule in effective_allowed_devices {
                if let Some(res) = by_id.get(rule.resource_id.trim()) {
                    // Never expose cameras/doorbells inside Babysitter Mode
                    if is_sitter_pass
                        && matches!(
                            res.kind,
                            sentinel_core::ResourceKind::Camera
                                | sentinel_core::ResourceKind::Doorbell
                        )
                    {
                        continue;
                    }
                    safe_devices.push(project_safe_device_state(res, rule));
                }
            }
        }
    }

    let weather_location = if cfg.show_weather {
        state
            .app
            .store()
            .get_preference("home_location")
            .await
            .ok()
            .flatten()
    } else {
        None
    };

    let allow_wifi = active_pass.as_ref().is_none_or(|p| p.include_wifi);
    let wifi = if allow_wifi && !cfg.wifi_ssid.trim().is_empty() {
        Some(json!({
            "ssid": cfg.wifi_ssid,
            "password": cfg.wifi_password,
            "security": cfg.wifi_security,
        }))
    } else {
        None
    };

    let house_binder = if active_pass.as_ref().is_some_and(|p| p.include_binder) {
        build_house_binder(state.app.store(), true).await.ok()
    } else {
        None
    };

    let active_pass_meta = active_pass.as_ref().map(|p| {
        json!({
            "label": p.label,
            "pass_type": p.pass_type,
            "expires_at": p.expires_at,
            "include_binder": p.include_binder,
        })
    });

    Ok(Json(json!({
        "enabled": true,
        "unlocked": true,
        "access_mode": cfg.access_mode,
        "hero_badge": cfg.hero_badge,
        "title": cfg.title,
        "subtitle": cfg.subtitle,
        "theme_id": cfg.theme_id,
        "show_clock": cfg.show_clock,
        "footer_text": cfg.footer_text,
        "section_order": cfg.section_order,
        "hidden_sections": cfg.hidden_sections,
        "weather_location": weather_location,
        "wifi": wifi,
        "active_pass": active_pass_meta,
        "babysitter": if is_sitter_pass {
            Some(&cfg.babysitter)
        } else {
            None
        },
        "house_binder": house_binder,
        "search": {
            "enabled": cfg.search_enabled,
            "default_engine": cfg.search_default_engine,
            "engines": cfg.search_engines,
        },
        "house_notes": cfg.house_notes,
        "links": cfg.links,
        "devices": safe_devices,
        "captive": {
            "auto_authorize": cfg.captive_auto_authorize,
            "session_minutes": cfg.captive_session_minutes,
        },
    })))
}

#[derive(Deserialize)]
struct GuestUniFiAuthorizeRequest {
    mac: String,
    #[serde(default)]
    ap_mac: Option<String>,
    #[serde(default)]
    pass: Option<String>,
    #[serde(default)]
    pin: Option<String>,
}

fn normalize_guest_mac(raw: &str) -> Option<String> {
    let cleaned = raw.trim().replace('-', ":").to_ascii_lowercase();
    let parts: Vec<&str> = cleaned.split(':').collect();
    if parts.len() != 6
        || !parts
            .iter()
            .all(|p| p.len() == 2 && p.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return None;
    }
    Some(parts.join(":"))
}

/// Authorizes a guest client MAC address via the local UniFi Network gateway when Sentinel
/// is configured as UniFi's External Portal Server (`/guest/s/<site>/?id=<mac>&ap=<ap>`).
async fn post_guest_unifi_authorize(
    State(state): State<ApiState>,
    Extension(limiter): Extension<Arc<LoginRateLimiter>>,
    headers: HeaderMap,
    Json(req): Json<GuestUniFiAuthorizeRequest>,
) -> Result<Json<Value>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let cfg = load_guest_config(&state).await;

    if !cfg.enabled {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "guest_portal_disabled",
            "Guest Portal is currently disabled".to_string(),
            corr,
        ));
    }

    let unlocked = match resolve_guest_access(
        &state,
        &cfg,
        &headers,
        req.pass.as_deref(),
        req.pin.as_deref(),
        &limiter,
    )
    .await
    {
        Ok(GuestAccessResult::Allowed { .. }) => true,
        Ok(GuestAccessResult::Expired { .. } | GuestAccessResult::Denied) => false,
        Err(wait_secs) => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                format!("Too many invalid attempts. Please try again in {wait_secs}s."),
                corr,
            ));
        }
    };
    if !unlocked {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "guest_unauthorized",
            "Valid guest pass or PIN is required before Wi-Fi authorization".to_string(),
            corr,
        ));
    }

    let Some(mac) = normalize_guest_mac(&req.mac) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_mac",
            "Valid client MAC address is required".to_string(),
            corr,
        ));
    };
    let ap_mac = req.ap_mac.as_deref().and_then(normalize_guest_mac);

    let sys_actor = ActorContext::system("guest-captive-portal");
    let resources = state
        .app
        .list_resources(&sys_actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;

    let gateway = resources.into_iter().find(|r| {
        r.has_capability(sentinel_core::CapabilityKind::NetworkGateway)
            || r.has_capability(sentinel_core::CapabilityKind::GuestWifi)
            || r.capabilities.iter().any(|c| {
                c.supported_commands
                    .iter()
                    .any(|cmd| cmd == "network.authorize_guest")
            })
            || (r.kind == sentinel_core::ResourceKind::NetworkDevice
                && r.state
                    .get("device_role")
                    .and_then(Value::as_str)
                    .is_some_and(|role| role == "gateway"))
    });

    let Some(gw) = gateway else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "unifi_gateway_not_found",
            "No connected network gateway found in Sentinel to authorize guest Wi-Fi".to_string(),
            corr,
        ));
    };

    let minutes = u64::from(cfg.captive_session_minutes.clamp(5, 43_200));
    let mut input = json!({
        "mac": mac,
        "minutes": minutes,
    });
    if let (Some(ap), Some(obj)) = (ap_mac, input.as_object_mut()) {
        obj.insert("ap_mac".into(), json!(ap));
    }

    let mut guest_actor = ActorContext::system("guest-captive-portal");
    guest_actor.label = "Guest Captive Portal".into();

    let execution = state
        .app
        .execute_command(
            &guest_actor,
            CommandRequest {
                command_name: "network.authorize_guest".to_string(),
                resource_id: Some(gw.id),
                input,
                idempotency_key: None,
                correlation_id: CorrelationId::new(),
                deadline_ms: None,
                confirmation_token: None,
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(json!({
        "authorized": true,
        "status": execution.status,
        "mac": mac,
        "minutes": minutes,
    })))
}

#[derive(Deserialize)]
struct GuestCommandRequest {
    resource_id: String,
    command_name: String,
    #[serde(default)]
    input: Value,
    pass: Option<String>,
    pin: Option<String>,
}

async fn post_guest_command(
    State(state): State<ApiState>,
    Extension(limiter): Extension<Arc<LoginRateLimiter>>,
    headers: HeaderMap,
    Json(req): Json<GuestCommandRequest>,
) -> Result<Json<Value>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let cfg = load_guest_config(&state).await;

    if !cfg.enabled {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "guest_portal_disabled",
            "Guest Portal is currently disabled".to_string(),
            corr,
        ));
    }

    let (unlocked, active_pass) = match resolve_guest_access(
        &state,
        &cfg,
        &headers,
        req.pass.as_deref(),
        req.pin.as_deref(),
        &limiter,
    )
    .await
    {
        Ok(GuestAccessResult::Allowed { named_pass }) => (true, named_pass),
        Ok(GuestAccessResult::Expired { .. } | GuestAccessResult::Denied) => (false, None),
        Err(wait_secs) => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                format!("Too many invalid attempts. Please try again in {wait_secs}s."),
                corr,
            ));
        }
    };
    if !unlocked {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "guest_unauthorized",
            "Valid guest pass or PIN is required".to_string(),
            corr,
        ));
    }

    let is_sitter_pass = active_pass
        .as_ref()
        .is_some_and(|p| p.pass_type.eq_ignore_ascii_case("sitter"));
    let effective_allowed_devices: &[GuestAllowedDevice] =
        if is_sitter_pass && !cfg.babysitter.allowed_devices.is_empty() {
            &cfg.babysitter.allowed_devices
        } else {
            &cfg.allowed_devices
        };

    let Some(rule) = effective_allowed_devices
        .iter()
        .find(|d| d.resource_id.trim() == req.resource_id.trim())
    else {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "guest_device_not_allowed",
            "This device is not available in the Guest Portal".to_string(),
            corr,
        ));
    };
    if rule.read_only {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "guest_device_read_only",
            "This sensor is read-only".to_string(),
            corr,
        ));
    }

    let resource_uuid: sentinel_core::ResourceId =
        req.resource_id.trim().parse().map_err(|_| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_resource_id",
                "Invalid resource ID".to_string(),
                corr.clone(),
            )
        })?;

    // Strictly validate and clamp command + input against the per-device allowlist
    let sanitized_input = match req.command_name.as_str() {
        "switch.set_state" if rule.allow_power => {
            let on = req
                .input
                .get("on")
                .and_then(Value::as_bool)
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Missing boolean 'on'".to_string(),
                        corr.clone(),
                    )
                })?;
            json!({ "on": on })
        }
        "light.set_brightness" if rule.allow_brightness => {
            let b = req
                .input
                .get("brightness")
                .and_then(Value::as_u64)
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Missing integer 'brightness'".to_string(),
                        corr.clone(),
                    )
                })?;
            json!({ "brightness": b.min(100) })
        }
        "light.set_color_temp" if rule.allow_brightness => {
            let k = req
                .input
                .get("color_temp_k")
                .and_then(Value::as_u64)
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Missing integer 'color_temp_k'".to_string(),
                        corr.clone(),
                    )
                })?;
            json!({ "color_temp_k": k.clamp(2000, 6500) })
        }
        "climate.set_mode" if rule.allow_climate => {
            let mode = req
                .input
                .get("mode")
                .and_then(Value::as_str)
                .filter(|m| matches!(*m, "off" | "heat" | "cool" | "auto"))
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Invalid HVAC mode".to_string(),
                        corr.clone(),
                    )
                })?;
            json!({ "mode": mode })
        }
        "climate.set_target_temperature" if rule.allow_climate => {
            let min_f = rule.min_temp_f.unwrap_or(64.0).clamp(55.0, 80.0);
            let max_f = rule.max_temp_f.unwrap_or(76.0).clamp(min_f, 85.0);
            let mut out = serde_json::Map::new();
            if let Some(f) = req.input.get("target_temp_f").and_then(Value::as_f64) {
                out.insert("target_temp_f".into(), json!(f.clamp(min_f, max_f)));
            }
            if let Some(f) = req.input.get("heat_setpoint_f").and_then(Value::as_f64) {
                out.insert("heat_setpoint_f".into(), json!(f.clamp(min_f, max_f)));
            }
            if let Some(f) = req.input.get("cool_setpoint_f").and_then(Value::as_f64) {
                out.insert("cool_setpoint_f".into(), json!(f.clamp(min_f, max_f)));
            }
            if let Some(c) = req.input.get("target_temp_c").and_then(Value::as_f64) {
                let min_c = (min_f - 32.0) * 5.0 / 9.0;
                let max_c = (max_f - 32.0) * 5.0 / 9.0;
                out.insert("target_temp_c".into(), json!(c.clamp(min_c, max_c)));
            }
            if let Some(mode) = req
                .input
                .get("mode")
                .and_then(Value::as_str)
                .filter(|m| matches!(*m, "off" | "heat" | "cool" | "auto"))
            {
                out.insert("mode".into(), json!(mode));
            }
            if out.is_empty() {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "Missing target temperature".to_string(),
                    corr,
                ));
            }
            Value::Object(out)
        }
        "appliance.control" if rule.allow_hatch => {
            let action = req
                .input
                .get("action")
                .and_then(Value::as_str)
                .filter(|a| {
                    matches!(
                        *a,
                        "on" | "off"
                            | "stop_sound"
                            | "turn_light_off"
                            | "set_volume"
                            | "set_brightness"
                            | "set_sound"
                            | "set_color"
                            | "play_favorite"
                            | "set_toddler_lock"
                    )
                })
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Unsupported Hatch action for Babysitter Mode".to_string(),
                        corr.clone(),
                    )
                })?;
            let mut out = serde_json::Map::new();
            out.insert("action".into(), json!(action));
            if let Some(v) = req.input.get("volume").and_then(Value::as_u64) {
                out.insert("volume".into(), json!(v.min(100)));
            }
            if let Some(b) = req.input.get("brightness").and_then(Value::as_u64) {
                out.insert("brightness".into(), json!(b.min(100)));
            }
            if let Some(s) = req.input.get("sound").and_then(Value::as_str) {
                out.insert(
                    "sound".into(),
                    json!(s.chars().take(48).collect::<String>()),
                );
            }
            if let Some(sid) = req.input.get("sound_id").and_then(Value::as_i64) {
                out.insert("sound_id".into(), json!(sid));
            }
            if let Some(fid) = req.input.get("favorite_id").and_then(Value::as_i64) {
                out.insert("favorite_id".into(), json!(fid));
            }
            if let Some(r) = req.input.get("r").and_then(Value::as_u64) {
                out.insert("r".into(), json!(r.min(255)));
            }
            if let Some(g) = req.input.get("g").and_then(Value::as_u64) {
                out.insert("g".into(), json!(g.min(255)));
            }
            if let Some(b) = req.input.get("b").and_then(Value::as_u64) {
                out.insert("b".into(), json!(b.min(255)));
            }
            if let Some(tl) = req.input.get("enabled").and_then(Value::as_bool) {
                out.insert("enabled".into(), json!(tl));
            }
            Value::Object(out)
        }
        _ => {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "guest_command_forbidden",
                "This command is not permitted from the Guest Portal".to_string(),
                corr,
            ));
        }
    };

    let mut guest_actor = ActorContext::system("guest-portal");
    guest_actor.label = "Guest Portal".into();

    let execution = state
        .app
        .execute_command(
            &guest_actor,
            CommandRequest {
                command_name: req.command_name,
                resource_id: Some(resource_uuid),
                input: sanitized_input,
                idempotency_key: None,
                correlation_id: CorrelationId::new(),
                deadline_ms: None,
                confirmation_token: None,
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(json!({
        "status": execution.status,
        "command_name": execution.command_name,
        "resource_id": execution.resource_id,
    })))
}

async fn get_admin_guest_portal(
    State(state): State<ApiState>,
    Extension(info): Extension<GuestListenerInfo>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to configure the Guest Portal".to_string(),
            corr,
        ));
    }
    let cfg = load_guest_config(&state).await;
    Ok(Json(json!({
        "config": cfg,
        "dedicated_guest_listen_addr": info.listen_addr,
    })))
}

async fn put_admin_guest_portal(
    State(state): State<ApiState>,
    Extension(info): Extension<GuestListenerInfo>,
    headers: HeaderMap,
    method: Method,
    Json(raw_cfg): Json<GuestPortalConfig>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to configure the Guest Portal".to_string(),
            corr,
        ));
    }
    let clean = sanitize_guest_config(raw_cfg).map_err(|msg| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_guest_config",
            msg,
            corr.clone(),
        )
    })?;
    let val = serde_json::to_value(&clean).map_err(|e| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "serialize_error",
            e.to_string(),
            corr.clone(),
        )
    })?;
    state
        .app
        .store()
        .set_preference(GUEST_PORTAL_PREF_KEY.to_string(), val)
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "storage_error",
                e.to_string(),
                corr,
            )
        })?;

    state
        .app
        .events()
        .publish(DomainEvent::new(
            "guest.portal_updated",
            "sentinel.guest",
            None,
            json!({
                "enabled": clean.enabled,
                "theme_id": clean.theme_id,
            }),
        ))
        .await;

    Ok(Json(json!({
        "config": clean,
        "dedicated_guest_listen_addr": info.listen_addr,
    })))
}

async fn rotate_guest_pass(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to rotate the guest pass".to_string(),
            corr,
        ));
    }
    let mut cfg = load_guest_config(&state).await;
    cfg.pass_token = generate_pass_token();
    let val = serde_json::to_value(&cfg).map_err(|e| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "serialize_error",
            e.to_string(),
            corr.clone(),
        )
    })?;
    state
        .app
        .store()
        .set_preference(GUEST_PORTAL_PREF_KEY.to_string(), val)
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "storage_error",
                e.to_string(),
                corr,
            )
        })?;
    state
        .app
        .events()
        .publish(DomainEvent::new(
            "guest.portal_updated",
            "sentinel.guest",
            None,
            json!({ "rotated": true }),
        ))
        .await;
    Ok(Json(json!({ "pass_token": cfg.pass_token })))
}

#[derive(Debug, Deserialize)]
struct CreateGuestPassRequest {
    label: String,
    #[serde(default)]
    pass_type: Option<String>,
    #[serde(default)]
    expires_in_hours: Option<i64>,
    #[serde(default)]
    expires_at: Option<DateTime<Utc>>,
    #[serde(default = "default_true")]
    include_wifi: bool,
    #[serde(default)]
    include_binder: bool,
}

fn default_true() -> bool {
    true
}

async fn list_guest_passes(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<GuestPassRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to list guest passes".to_string(),
            corr,
        ));
    }
    let passes = state
        .app
        .store()
        .list_guest_passes()
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(passes))
}

async fn create_guest_pass(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateGuestPassRequest>,
) -> Result<(StatusCode, Json<GuestPassRecord>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to create guest passes".to_string(),
            corr,
        ));
    }
    let label = req.label.trim();
    if label.is_empty() {
        return Err(ApiError::bad_request("pass label is required", corr));
    }
    let pass_type = match req
        .pass_type
        .as_deref()
        .unwrap_or("guest")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "sitter" => "sitter".to_string(),
        "contractor" => "contractor".to_string(),
        _ => "guest".to_string(),
    };
    let expires_at = req.expires_at.or_else(|| {
        req.expires_in_hours
            .filter(|&h| h > 0)
            .map(|h| Utc::now() + Duration::hours(h.clamp(1, 24 * 90)))
    });

    let created = state
        .app
        .store()
        .create_guest_pass(NewGuestPassRecord {
            label: label.chars().take(64).collect(),
            pass_type,
            token: generate_pass_token(),
            expires_at,
            include_wifi: req.include_wifi,
            include_binder: req.include_binder,
            created_by: actor.label.clone(),
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;

    let ev = DomainEvent::new(
        "guest.pass_created",
        "sentinel.guest",
        None,
        json!({
            "pass_id": created.id,
            "label": created.label,
            "pass_type": created.pass_type,
            "expires_at": created.expires_at,
            "include_binder": created.include_binder,
            "created_by": created.created_by,
        }),
    );
    let _ = state.app.store().insert_event(&ev).await;
    state.app.events().publish(ev).await;

    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Debug, Deserialize)]
struct QuickBabysitterPassRequest {
    #[serde(default)]
    label: Option<String>,
    #[serde(default = "default_sitter_hours")]
    expires_in_hours: i64,
    #[serde(default = "default_true_flag")]
    include_wifi: bool,
    #[serde(default)]
    babysitter: Option<BabysitterProfile>,
}

fn default_sitter_hours() -> i64 {
    6
}

fn default_true_flag() -> bool {
    true
}

async fn create_quick_babysitter_pass(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<QuickBabysitterPassRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required to create a Babysitter Pass".to_string(),
            corr,
        ));
    }

    let mut cfg = load_guest_config(&state).await;
    let mut cfg_changed = false;
    if !cfg.enabled {
        cfg.enabled = true;
        cfg_changed = true;
    }
    if let Some(profile) = req.babysitter {
        cfg.babysitter = profile;
        cfg_changed = true;
    }

    // If no sitter devices are configured yet, auto-pick Hatch Rest + any nursery/child temperature sensor
    if cfg.babysitter.allowed_devices.is_empty()
        && let Ok(all) = state.app.list_resources(&actor).await
    {
        for res in &all {
            let lname = res.name.to_ascii_lowercase();
            let is_hatch = res
                .metadata
                .get("provider")
                .and_then(Value::as_str)
                .is_some_and(|p| p.contains("hatch"))
                || lname.contains("hatch");
            let is_temp_sensor = res.kind == sentinel_core::ResourceKind::Sensor
                && (res.state.get("temperature_f").is_some()
                    || res.state.get("temperature").is_some());
            if is_hatch {
                cfg.babysitter.allowed_devices.push(GuestAllowedDevice {
                    resource_id: res.id.to_string(),
                    label: Some(res.name.clone()),
                    allow_power: true,
                    allow_brightness: true,
                    allow_climate: false,
                    allow_hatch: true,
                    read_only: false,
                    min_temp_f: None,
                    max_temp_f: None,
                });
                cfg_changed = true;
            } else if is_temp_sensor
                && (lname.contains("nursery")
                    || lname.contains("kid")
                    || lname.contains("baby")
                    || (!cfg.babysitter.child_name.trim().is_empty()
                        && lname.contains(&cfg.babysitter.child_name.trim().to_ascii_lowercase())))
            {
                cfg.babysitter.allowed_devices.push(GuestAllowedDevice {
                    resource_id: res.id.to_string(),
                    label: Some(res.name.clone()),
                    allow_power: false,
                    allow_brightness: false,
                    allow_climate: false,
                    allow_hatch: false,
                    read_only: true,
                    min_temp_f: None,
                    max_temp_f: None,
                });
                cfg_changed = true;
            }
        }
    }

    if cfg_changed && let Ok(val) = serde_json::to_value(&cfg) {
        let _ = state
            .app
            .store()
            .set_preference(GUEST_PORTAL_PREF_KEY.to_string(), val)
            .await;
    }

    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Babysitter · {}", Utc::now().format("%b %d")));
    let hours = req.expires_in_hours.clamp(1, 72);
    let expires_at = Some(Utc::now() + Duration::hours(hours));

    let created = state
        .app
        .store()
        .create_guest_pass(NewGuestPassRecord {
            label: label.chars().take(64).collect(),
            pass_type: "sitter".into(),
            token: generate_pass_token(),
            expires_at,
            include_wifi: req.include_wifi,
            include_binder: false,
            created_by: actor.label.clone(),
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "pass": created,
            "babysitter": cfg.babysitter,
            "portal_enabled": cfg.enabled,
        })),
    ))
}

async fn revoke_guest_pass(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required".to_string(),
            corr,
        ));
    }
    let ok = state
        .app
        .store()
        .revoke_guest_pass(id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    if ok {
        state
            .app
            .events()
            .publish(DomainEvent::new(
                "guest.portal_updated",
                "sentinel.guest",
                None,
                json!({ "pass_revoked": true }),
            ))
            .await;
        Ok(StatusCode::NO_CONTENT)
    } else {
        Ok(StatusCode::NOT_FOUND)
    }
}

async fn delete_guest_pass(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.scopes.contains(&PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "admin_required",
            "Admin permission required".to_string(),
            corr,
        ));
    }
    let ok = state
        .app
        .store()
        .delete_guest_pass(id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    if ok {
        state
            .app
            .events()
            .publish(DomainEvent::new(
                "guest.portal_updated",
                "sentinel.guest",
                None,
                json!({ "pass_deleted": true }),
            ))
            .await;
        Ok(StatusCode::NO_CONTENT)
    } else {
        Ok(StatusCode::NOT_FOUND)
    }
}

/// Sandboxed, zero-secret Server-Sent Events stream for live Guest Portal updates
/// (theme changes, title/notes/links/Wi-Fi edits, enable/disable, and allowlisted device state).
async fn stream_guest_events(State(state): State<ApiState>) -> impl IntoResponse {
    let (tx, rx) = mpsc::channel::<Result<SseEvent, Infallible>>(32);
    let mut sig_rx = state.app.runtime().subscribe_signals();
    let state_clone = state.clone();

    tokio::spawn(async move {
        let mut allowed_ids: HashSet<String> = load_guest_config(&state_clone)
            .await
            .allowed_devices
            .into_iter()
            .map(|d| d.resource_id)
            .collect();

        // Initial hello event so EventSource opens cleanly immediately
        if tx
            .send(Ok(SseEvent::default().event("ready").data("{}")))
            .await
            .is_err()
        {
            return;
        }

        loop {
            match sig_rx.recv().await {
                Ok(RuntimeSignal::Event { event, .. })
                    if event.event_type == "guest.portal_updated" =>
                {
                    allowed_ids = load_guest_config(&state_clone)
                        .await
                        .allowed_devices
                        .into_iter()
                        .map(|d| d.resource_id)
                        .collect();
                    if tx
                        .send(Ok(SseEvent::default().event("portal_updated").data("{}")))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(RuntimeSignal::StateUpdate { resource_id, .. })
                    if allowed_ids.contains(&resource_id.to_string()) =>
                {
                    if tx
                        .send(Ok(SseEvent::default().event("device_updated").data("{}")))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    if tx
                        .send(Ok(SseEvent::default().event("portal_updated").data("{}")))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let sse = Sse::new(ReceiverStream::new(rx)).keep_alive(
        KeepAlive::new()
            .interval(StdDuration::from_secs(20))
            .text("keepalive"),
    );

    let mut resp = sse.into_response();
    resp.headers_mut().insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-store, must-revalidate"),
    );
    resp
}
