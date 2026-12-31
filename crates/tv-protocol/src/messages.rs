//! WebSocket & HTTP wire envelopes between `sentinel-tv-node`, `sentinel-tv-infer`, and Sentinel Core.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::TV_AUDIO_SAMPLE_RATE_HZ;
use crate::domain::{
    DetectedProgram, DspTelemetrySnapshot, FingerprintDelta, ShowProfileConfig, TvDriverKind,
    TvPlaybackState,
};
use crate::model::{TvClassifierModel, TvFeatureVector};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TranscriptEntities {
    #[serde(default)]
    pub sports: Vec<String>,
    #[serde(default)]
    pub leagues: Vec<String>,
    #[serde(default)]
    pub teams: Vec<String>,
    #[serde(default)]
    pub shows: Vec<String>,
    #[serde(default)]
    pub networks: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum TvOverrideAction {
    ReturnToTv,
    ForceIntermission,
    MarkLastSecondsAsCommercial {
        #[serde(default = "default_mark_seconds")]
        seconds: u32,
        #[serde(default)]
        label: Option<String>,
    },
    MarkFalsePositive,
    Snooze {
        #[serde(default = "default_snooze_minutes")]
        minutes: u32,
    },
    ClearSnooze,
    AutoSkipStep {
        #[serde(default = "default_auto_skip_jumps")]
        jumps: u32,
    },
}

const fn default_mark_seconds() -> u32 {
    5
}
const fn default_snooze_minutes() -> u32 {
    120
}
const fn default_auto_skip_jumps() -> u32 {
    1
}

/// Messages sent from `sentinel-tv-node` -> Sentinel Core over `/api/v1/tv/ws`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NodeToCoreMessage {
    Register {
        node_id: String,
        room_slug: String,
        display_name: String,
        hdmi_primary_phys_addr: String,
        hdmi_intermission_phys_addr: String,
        tv_driver: TvDriverKind,
        #[serde(default)]
        tv_ip: Option<String>,
        #[serde(default)]
        infer_url: Option<String>,
        #[serde(default)]
        capabilities: Vec<String>,
        firmware_version: String,
    },
    Heartbeat {
        node_id: String,
        room_slug: String,
        state: TvPlaybackState,
        telemetry: DspTelemetrySnapshot,
        active_hdmi_input: String,
        muted: bool,
        timestamp: DateTime<Utc>,
    },
    StateTransition {
        node_id: String,
        room_slug: String,
        from: TvPlaybackState,
        to: TvPlaybackState,
        reason: String,
        confidence: f64,
        #[serde(default)]
        matched_fingerprint_id: Option<String>,
        #[serde(default)]
        detected_program: Option<DetectedProgram>,
        #[serde(default)]
        features: Option<TvFeatureVector>,
        timestamp: DateTime<Utc>,
    },
    FingerprintLearned {
        node_id: String,
        room_slug: String,
        label: String,
        hashes: Vec<u64>,
        source_window_secs: u32,
        timestamp: DateTime<Utc>,
    },
    FalsePositiveReported {
        node_id: String,
        room_slug: String,
        #[serde(default)]
        fingerprint_id: Option<String>,
        reason: String,
        timestamp: DateTime<Utc>,
    },
    ProgramTranscriptHint {
        node_id: String,
        room_slug: String,
        transcript: String,
        #[serde(default)]
        commercial_cues: Vec<String>,
        commercial_cue_score: f64,
        entities: TranscriptEntities,
        timestamp: DateTime<Utc>,
    },
    CommandAck {
        command_id: String,
        ok: bool,
        #[serde(default)]
        message: Option<String>,
        timestamp: DateTime<Utc>,
    },
}

/// Messages sent from Sentinel Core -> `sentinel-tv-node` over `/api/v1/tv/ws`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)]
pub enum CoreToNodeMessage {
    Welcome {
        node_id: String,
        room_slug: String,
        #[serde(default)]
        active_profile: Option<ShowProfileConfig>,
        #[serde(default)]
        profiles: Vec<ShowProfileConfig>,
        fingerprint_delta: FingerprintDelta,
        #[serde(default)]
        dormant: bool,
        #[serde(default)]
        dormant_reason: Option<String>,
        #[serde(default)]
        snoozed_until: Option<DateTime<Utc>>,
        #[serde(default)]
        classifier_model: Option<TvClassifierModel>,
        max_commercial_secs: u64,
    },
    ModelSync {
        model: TvClassifierModel,
    },
    ProfileSync {
        #[serde(default)]
        active_profile: Option<ShowProfileConfig>,
        #[serde(default)]
        profiles: Vec<ShowProfileConfig>,
    },
    FingerprintSync {
        delta: FingerprintDelta,
    },
    SetDormant {
        dormant: bool,
        #[serde(default)]
        reason: Option<String>,
        #[serde(default)]
        snoozed_until: Option<DateTime<Utc>>,
    },
    OverrideCommand {
        command_id: String,
        action: TvOverrideAction,
    },
    Ping {
        timestamp: DateTime<Utc>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TranscribeRequest {
    pub room_slug: String,
    #[serde(default = "default_sample_rate")]
    pub sample_rate: u32,
    pub audio_base64: String,
    #[serde(default)]
    pub mock_transcript_override: Option<String>,
}

const fn default_sample_rate() -> u32 {
    TV_AUDIO_SAMPLE_RATE_HZ
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TranscribeResponse {
    pub transcript: String,
    #[serde(default)]
    pub commercial_cues: Vec<String>,
    pub commercial_cue_score: f64,
    pub entities: TranscriptEntities,
    pub backend: String,
    pub inference_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct InferHealthResponse {
    pub status: String,
    pub backend: String,
    pub max_concurrency: usize,
    pub active_jobs: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_node_and_core_messages() {
        let now = Utc::now();
        let reg = NodeToCoreMessage::Register {
            node_id: "node-1".into(),
            room_slug: "living-room".into(),
            display_name: "Living Room TV".into(),
            hdmi_primary_phys_addr: "1.0.0.0".into(),
            hdmi_intermission_phys_addr: "2.0.0.0".into(),
            tv_driver: TvDriverKind::Composite,
            tv_ip: None,
            infer_url: None,
            capabilities: vec!["cec".into(), "ble_hid".into()],
            firmware_version: "0.1.0".into(),
        };
        let encoded = serde_json::to_string(&reg);
        assert!(encoded.is_ok());
        if let Ok(raw) = encoded {
            let decoded: Result<NodeToCoreMessage, _> = serde_json::from_str(&raw);
            assert_eq!(decoded.ok(), Some(reg));
        }

        let cmd = CoreToNodeMessage::OverrideCommand {
            command_id: "cmd-42".into(),
            action: TvOverrideAction::MarkLastSecondsAsCommercial {
                seconds: 5,
                label: Some("Car Insurance Ad".into()),
            },
        };
        let raw_cmd = serde_json::to_string(&cmd);
        assert!(raw_cmd.is_ok());
        if let Ok(s) = raw_cmd {
            let dec: Result<CoreToNodeMessage, _> = serde_json::from_str(&s);
            assert_eq!(dec.ok(), Some(cmd));
        }

        let ack = NodeToCoreMessage::CommandAck {
            command_id: "cmd-42".into(),
            ok: true,
            message: Some("learned".into()),
            timestamp: now,
        };
        assert!(serde_json::to_string(&ack).is_ok());
    }
}
