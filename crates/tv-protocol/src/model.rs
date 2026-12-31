//! Shared online-learning feature vector, classifier model weights, and user feedback verdicts
//! synced between Sentinel Core and every `sentinel-tv-node`.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Normalized 8-dimensional DSP feature snapshot captured at a commercial transition or manual mark.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TvFeatureVector {
    /// Decayed 140-450 ms digital silence-drop cue (`0.0..=1.0`).
    pub silence_drop_cue: f64,
    /// Normalized positive loudness jump above rolling program baseline (`0.0..=1.0`).
    pub loudness_jump_norm: f64,
    /// Normalized 16-band Mel spectral flux (`0.0..=1.0`).
    pub spectral_flux_norm: f64,
    /// Broadcast ad compression cue (`0.0..=1.0`, hot LUFS + tight LRA).
    pub compression_cue: f64,
    /// LAN Whisper verbal commercial cue score (`0.0..=1.0`).
    pub verbal_cue_score: f64,
    /// Shared cross-TV ad fingerprint match confidence (`0.0..=1.0`).
    pub fingerprint_confidence: f64,
    /// Normalized RMS floor (`0.0..=1.0`).
    pub rms_norm: f64,
    /// Inverse loudness range (`0.0..=1.0`, tighter dynamic range -> higher).
    pub lra_tightness: f64,
}

impl TvFeatureVector {
    pub const DIM: usize = 8;

    #[must_use]
    pub const fn as_array(&self) -> [f64; Self::DIM] {
        [
            self.silence_drop_cue,
            self.loudness_jump_norm,
            self.spectral_flux_norm,
            self.compression_cue,
            self.verbal_cue_score,
            self.fingerprint_confidence,
            self.rms_norm,
            self.lra_tightness,
        ]
    }
}

/// User rating on a commercial switch/skip or retroactive miss.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TvFeedbackVerdict {
    ThumbsUp,
    ThumbsDown,
    MissedAd,
}

impl TvFeedbackVerdict {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ThumbsUp => "thumbs_up",
            Self::ThumbsDown => "thumbs_down",
            Self::MissedAd => "missed_ad",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "thumbs_up" | "up" | "good" => Some(Self::ThumbsUp),
            "thumbs_down" | "down" | "bad" | "false_positive" => Some(Self::ThumbsDown),
            "missed_ad" | "missed" => Some(Self::MissedAd),
            _ => None,
        }
    }
}

/// Pure-Rust online logistic regression model calibrated per room / house from 👍 / 👎 taps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TvClassifierModel {
    pub room_slug: String,
    pub version: u64,
    /// Weights aligned with `TvFeatureVector::as_array()`.
    pub weights: [f64; TvFeatureVector::DIM],
    pub bias: f64,
    pub enter_threshold: f64,
    pub exit_threshold: f64,
    pub true_positives: u64,
    pub false_positives: u64,
    pub false_negatives: u64,
    pub updated_at: DateTime<Utc>,
}

impl TvClassifierModel {
    /// Physically grounded baseline weights matching Sentinel TV's default DSP cues.
    #[must_use]
    pub fn default_for_room(room_slug: impl Into<String>) -> Self {
        Self {
            room_slug: room_slug.into(),
            version: 1,
            // [silence_drop, loudness_jump, spectral_flux, compression, verbal_cue, fingerprint, rms, lra_tightness]
            weights: [1.55, 1.80, 1.05, 0.75, 1.65, 3.20, 0.25, 0.45],
            bias: -1.65,
            enter_threshold: 0.62,
            exit_threshold: 0.38,
            true_positives: 0,
            false_positives: 0,
            false_negatives: 0,
            updated_at: Utc::now(),
        }
    }

    #[must_use]
    pub fn total_rated(&self) -> u64 {
        self.true_positives + self.false_positives + self.false_negatives
    }

    #[must_use]
    pub fn precision_pct(&self) -> Option<f64> {
        let denom = self.true_positives + self.false_positives;
        if denom == 0 {
            None
        } else {
            Some(((self.true_positives as f64) / (denom as f64)) * 100.0)
        }
    }
}
