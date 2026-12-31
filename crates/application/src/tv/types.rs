//! Public API and 10-foot 4K canvas DTOs for `sentinel-tv`.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tv_protocol::{
    ActionMode, DetectedProgram, DspTelemetrySnapshot, IntermissionLayout, ProfileMatchRules,
    ShowProfileConfig, TvDriverKind, TvPlaybackState,
};
use utoipa::ToSchema;

use super::sports::{GolfLeaderboardView, LeagueTickerItem, SportsGameView};

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TvRoomSummary {
    pub id: String,
    pub room_slug: String,
    pub display_name: String,
    pub status: String,
    pub connected: bool,
    pub active_state: TvPlaybackState,
    pub active_hdmi_input: String,
    pub muted: bool,
    pub hdmi_primary_phys_addr: String,
    pub hdmi_intermission_phys_addr: String,
    pub tv_driver: TvDriverKind,
    pub detected_program: Option<DetectedProgram>,
    pub active_profile: Option<ShowProfileConfig>,
    pub dormant_reason: Option<String>,
    pub snoozed_until: Option<DateTime<Utc>>,
    pub telemetry: DspTelemetrySnapshot,
    pub last_seen_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TvCameraMotionCard {
    pub camera_name: String,
    pub event_label: String,
    pub thumbnail_url: String,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TvCanvasWeatherSummary {
    pub temp_f: f64,
    pub condition: String,
    pub high_f: Option<f64>,
    pub low_f: Option<f64>,
    pub location_label: Option<String>,
}

/// Zero-internal-IP-leaking payload served to `/tv/:room` (initial HTTP + live SSE stream).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TvCanvasPayload {
    pub room_slug: String,
    pub display_name: String,
    pub node_connected: bool,
    pub active_state: TvPlaybackState,
    pub audio_armed: bool,
    pub auto_return_ready: bool,
    pub commercial_elapsed_secs: u64,
    pub max_commercial_secs: u64,
    pub layout: IntermissionLayout,
    pub action_mode: ActionMode,
    pub active_profile_name: String,
    pub detected_program: Option<DetectedProgram>,
    pub dormant_reason: Option<String>,
    pub snoozed_until: Option<DateTime<Utc>>,
    pub golf_leaderboard: Option<GolfLeaderboardView>,
    pub active_game: Option<SportsGameView>,
    pub league_ticker: Vec<LeagueTickerItem>,
    pub weather: Option<TvCanvasWeatherSummary>,
    pub recent_camera_motion: Option<TvCameraMotionCard>,
    pub household_status_label: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveTvShowProfileRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_profile_priority")]
    pub priority: i32,
    #[serde(default)]
    pub match_rules: ProfileMatchRules,
    #[serde(default)]
    pub action_mode: ActionMode,
    #[serde(default)]
    pub intermission_layout: IntermissionLayout,
    #[serde(default)]
    pub lighting_scene_on_ad: Option<String>,
    #[serde(default = "default_skip_jumps")]
    pub auto_skip_max_jumps: u32,
    #[serde(default = "default_enabled_true")]
    pub enabled: bool,
}

const fn default_profile_priority() -> i32 {
    50
}
const fn default_skip_jumps() -> u32 {
    6
}
const fn default_enabled_true() -> bool {
    true
}
