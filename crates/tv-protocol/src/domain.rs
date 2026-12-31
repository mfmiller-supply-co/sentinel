//! Core domain enums, profile matching rules, DSP telemetry, and ad fingerprint records.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum TvPlaybackState {
    /// Bypassed (active Plex/Infuse ad-free session, manual snooze, or bypass profile).
    #[default]
    Dormant,
    /// Normal program audio detected; HDMI 1 active and unmuted.
    ProgramActive,
    /// Candidate commercial transition undergoing hysteresis confirmation (2.0-3.0s).
    CommercialCandidate,
    /// Commercial break confirmed; intermission / auto-skip / auto-mute active.
    CommercialActive,
    /// Candidate return to program undergoing sustained return confirmation (2.5-3.0s).
    ProgramReturnCandidate,
}

impl TvPlaybackState {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Dormant => "dormant",
            Self::ProgramActive => "program_active",
            Self::CommercialCandidate => "commercial_candidate",
            Self::CommercialActive => "commercial_active",
            Self::ProgramReturnCandidate => "program_return_candidate",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "program_active" => Self::ProgramActive,
            "commercial_candidate" => Self::CommercialCandidate,
            "commercial_active" => Self::CommercialActive,
            "program_return_candidate" => Self::ProgramReturnCandidate,
            _ => Self::Dormant,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum ActionMode {
    #[default]
    SmartSwap,
    AutoSkip,
    AutoMute,
    CalmIntermission,
    Bypass,
}

impl ActionMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SmartSwap => "smart_swap",
            Self::AutoSkip => "auto_skip",
            Self::AutoMute => "auto_mute",
            Self::CalmIntermission => "calm_intermission",
            Self::Bypass => "bypass",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "smart_swap" => Some(Self::SmartSwap),
            "auto_skip" => Some(Self::AutoSkip),
            "auto_mute" => Some(Self::AutoMute),
            "calm_intermission" => Some(Self::CalmIntermission),
            "bypass" => Some(Self::Bypass),
            _ => None,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum IntermissionLayout {
    GolfLeaderboard,
    SportsGamecast,
    MultiLeagueTicker,
    HighlightsAndStats,
    #[default]
    CalmAmbientHouse,
}

impl IntermissionLayout {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::GolfLeaderboard => "golf_leaderboard",
            Self::SportsGamecast => "sports_gamecast",
            Self::MultiLeagueTicker => "multi_league_ticker",
            Self::HighlightsAndStats => "highlights_and_stats",
            Self::CalmAmbientHouse => "calm_ambient_house",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "golf_leaderboard" => Some(Self::GolfLeaderboard),
            "sports_gamecast" => Some(Self::SportsGamecast),
            "multi_league_ticker" => Some(Self::MultiLeagueTicker),
            "highlights_and_stats" => Some(Self::HighlightsAndStats),
            "calm_ambient_house" => Some(Self::CalmAmbientHouse),
            _ => None,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum TvDriverKind {
    Cec,
    SamsungWs,
    #[default]
    Composite,
    Mock,
}

impl TvDriverKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cec => "cec",
            Self::SamsungWs => "samsung_ws",
            Self::Composite => "composite",
            Self::Mock => "mock",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cec" => Self::Cec,
            "samsung_ws" => Self::SamsungWs,
            "mock" => Self::Mock,
            _ => Self::Composite,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DetectedProgram {
    pub title: String,
    pub sport: Option<String>,
    pub league: Option<String>,
    #[serde(default)]
    pub teams: Vec<String>,
    pub event_id: Option<String>,
    pub network: Option<String>,
    pub confidence: f64,
    pub raw_transcript_snippet: Option<String>,
    pub identified_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ProfileMatchRules {
    #[serde(default)]
    pub sports: Vec<String>,
    #[serde(default)]
    pub leagues: Vec<String>,
    #[serde(default)]
    pub teams: Vec<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub networks: Vec<String>,
    #[serde(default)]
    pub default_fallback: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ShowProfileConfig {
    pub id: String,
    pub name: String,
    pub priority: i32,
    pub match_rules: ProfileMatchRules,
    pub action_mode: ActionMode,
    pub intermission_layout: IntermissionLayout,
    pub lighting_scene_on_ad: Option<String>,
    pub auto_skip_max_jumps: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AdFingerprintRecord {
    pub id: String,
    pub label: String,
    pub source_room: String,
    pub hashes: Vec<u64>,
    pub hit_count: u64,
    pub last_matched_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct FingerprintDelta {
    #[serde(default)]
    pub upsert: Vec<AdFingerprintRecord>,
    #[serde(default)]
    pub remove_ids: Vec<String>,
    pub revision: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DspTelemetrySnapshot {
    pub short_term_lufs: f64,
    pub lra_lu: f64,
    pub rms_db: f64,
    pub silence_ms: u32,
    pub recent_silence_drop_ms: u32,
    pub spectral_flux: f64,
    pub commercial_score: f64,
    pub matched_fingerprint_id: Option<String>,
    pub state_elapsed_secs: u64,
}
