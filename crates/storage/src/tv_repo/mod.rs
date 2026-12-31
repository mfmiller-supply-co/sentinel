//! SQLite WAL repository for `sentinel-tv` split by responsibility:
//! - `nodes`: `tv_nodes` & `tv_show_profiles`
//! - `fingerprints`: `tv_ad_fingerprints` (LRU-bounded) & `tv_events` (14-day retention)
//! - `training`: `tv_classifier_models` & `tv_feedback_samples` (90-day retention)

mod fingerprints;
mod nodes;
mod training;

pub use training::{TvClassifierModelRecord, TvFeedbackSampleRecord};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// Maximum number of ad fingerprints retained in SQLite (LRU evicted).
pub const MAX_TV_AD_FINGERPRINTS: usize = 512;

/// Default bounded retention window for `tv_events` rows (14 days).
pub const TV_EVENTS_RETENTION_DAYS: i64 = 14;

/// Bounded retention window for `tv_feedback_samples` rows (90 days).
pub const TV_FEEDBACK_RETENTION_DAYS: i64 = 90;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvNodeRecord {
    pub id: String,
    pub room_slug: String,
    pub display_name: String,
    pub hdmi_primary_phys_addr: String,
    pub hdmi_intermission_phys_addr: String,
    pub tv_driver: String,
    pub tv_ip: Option<String>,
    pub infer_url: Option<String>,
    pub status: String,
    pub active_state: String,
    pub detected_program_json: Option<String>,
    pub active_profile_id: Option<String>,
    pub snoozed_until: Option<DateTime<Utc>>,
    pub last_seen_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvShowProfileRecord {
    pub id: String,
    pub name: String,
    pub priority: i32,
    pub match_rules_json: String,
    pub action_mode: String,
    pub intermission_layout: String,
    pub lighting_scene_on_ad: Option<String>,
    pub auto_skip_max_jumps: i32,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvAdFingerprintRecord {
    pub id: String,
    pub hashes: Vec<u64>,
    pub label: String,
    pub source_room: String,
    pub hit_count: i64,
    pub last_matched_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvEventRecord {
    pub id: String,
    pub node_id: String,
    pub room_slug: String,
    pub event_type: String,
    pub from_state: Option<String>,
    pub to_state: Option<String>,
    pub reason: String,
    pub confidence: f64,
    pub payload_json: String,
    pub created_at: DateTime<Utc>,
}

pub(crate) fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

pub(crate) fn parse_dt(raw: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(raw)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

#[must_use]
pub fn pack_hashes_blob(hashes: &[u64]) -> Vec<u8> {
    let mut out = Vec::with_capacity(hashes.len() * 8);
    for &h in hashes {
        out.extend_from_slice(&h.to_le_bytes());
    }
    out
}

#[must_use]
pub fn unpack_hashes_blob(blob: &[u8]) -> Vec<u64> {
    blob.as_chunks::<8>()
        .0
        .iter()
        .map(|c| u64::from_le_bytes(*c))
        .collect()
}
