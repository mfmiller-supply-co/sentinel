//! Shared strongly-typed WebSocket and HTTP schemas for `sentinel-tv`.

pub mod domain;
pub mod messages;
pub mod model;

pub use domain::{
    ActionMode, AdFingerprintRecord, DetectedProgram, DspTelemetrySnapshot, FingerprintDelta,
    IntermissionLayout, ProfileMatchRules, ShowProfileConfig, TvDriverKind, TvPlaybackState,
};
pub use messages::{
    CoreToNodeMessage, InferHealthResponse, NodeToCoreMessage, TranscribeRequest,
    TranscribeResponse, TranscriptEntities, TvOverrideAction,
};
pub use model::{TvClassifierModel, TvFeatureVector, TvFeedbackVerdict};

/// Canonical 16 kHz mono PCM sample rate shared across node DSP and inference.
pub const TV_AUDIO_SAMPLE_RATE_HZ: u32 = 16_000;

/// Default maximum time a TV may remain in `CommercialActive` before snapping back to HDMI 1.
pub const DEFAULT_MAX_COMMERCIAL_SECS: u64 = 270;

/// Default rolling PCM ring buffer window retained on the node for retroactive ad learning.
pub const DEFAULT_RING_BUFFER_SECS: u32 = 15;
