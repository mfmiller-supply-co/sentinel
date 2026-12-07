use std::collections::HashMap;
use std::time::Instant;

use serde::{Deserialize, Serialize};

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
pub(super) struct AwsSession {
    pub(super) auth_token: String,
    pub(super) region: String,
    pub(super) endpoint: String,
    pub(super) access_key: String,
    pub(super) secret_key: String,
    pub(super) session_token: String,
    pub(super) expires_at: Instant,
}

#[derive(Debug, Clone)]
pub(super) struct HatchDeviceMeta {
    pub(super) name: String,
    pub(super) thing_name: String,
    pub(super) mac: String,
    pub(super) product: String,
    pub(super) favorites: Vec<HatchRoutineDetail>,
    pub(super) routines: Vec<HatchRoutineDetail>,
    pub(super) schedules: Vec<HatchRoutineDetail>,
    pub(super) sound_catalog: Vec<HatchSoundCatalogItem>,
    pub(super) color_catalog: HashMap<i64, HatchColorCatalogItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct HatchSoundCatalogItem {
    pub(super) id: i64,
    pub(super) key: String,
    pub(super) label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) url: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct HatchColorCatalogItem {
    pub(super) name: String,
    pub(super) rgb: Option<[u8; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct HatchRoutineStep {
    pub(super) index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sound_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sound_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) color_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) rgb: Option<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) brightness: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) duration_minutes: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct HatchRoutineDetail {
    pub(super) id: i64,
    pub(super) name: String,
    pub(super) display_name: String,
    pub(super) routine_type: String,
    pub(super) active: bool,
    pub(super) enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) display_order: Option<i64>,
    pub(super) has_schedule: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) start_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) end_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) start_time_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) end_time_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) days_of_week: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) days_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sound_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sound_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) color_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) rgb: Option<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) brightness: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) duration_minutes: Option<u32>,
    #[serde(default)]
    pub(super) steps: Vec<HatchRoutineStep>,
}
