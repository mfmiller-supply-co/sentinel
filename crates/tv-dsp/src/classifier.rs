//! Pure-Rust online L2-regularized logistic regression classifier for commercial detection.
//!
//! Learns directly from 👍 ("Good switch"), 👎 ("Wrong switch / Not an ad"), and 🚩 ("Missed ad")
//! feedback taps in `<0.05 ms` with bounded safe weight/threshold clamps so no single noisy tap
//! can ever destabilize detection.

use chrono::Utc;
use tv_protocol::{TvClassifierModel, TvFeatureVector, TvFeedbackVerdict};

/// L2 prior pull toward default physics weights so small sample counts never overfit.
const L2_PRIOR_PULL: f64 = 0.03;

/// Base learning rate for positive feedback (`👍` / `MissedAd`).
const LEARNING_RATE_POS: f64 = 0.14;

/// Cost-sensitive learning rate for negative feedback (`👎` false triggers hurt more than misses).
const LEARNING_RATE_NEG: f64 = 0.22;

#[must_use]
fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z.clamp(-20.0, 20.0)).exp())
}

/// Evaluates commercial probability (`0.0..=1.0`) from an 8-D DSP feature vector.
#[must_use]
pub fn predict_commercial_probability(
    model: &TvClassifierModel,
    features: &TvFeatureVector,
) -> f64 {
    let x = features.as_array();
    let mut z = model.bias;
    for (w, xi) in model.weights.iter().zip(x.iter()) {
        z += w * xi.clamp(0.0, 1.0);
    }
    sigmoid(z)
}

/// Applies one online feedback update (`ThumbsUp`, `ThumbsDown`, or `MissedAd`) to `model`
/// and returns the updated model with incremented `version`.
#[must_use]
pub fn apply_feedback_update(
    model: &TvClassifierModel,
    features: &TvFeatureVector,
    verdict: TvFeedbackVerdict,
) -> TvClassifierModel {
    let mut next = model.clone();
    let prior = TvClassifierModel::default_for_room(&model.room_slug);
    let x = features.as_array();
    let pred = predict_commercial_probability(model, features);

    let (target, lr) = match verdict {
        TvFeedbackVerdict::ThumbsUp => {
            next.true_positives = next.true_positives.saturating_add(1);
            (1.0_f64, LEARNING_RATE_POS)
        }
        TvFeedbackVerdict::MissedAd => {
            next.false_negatives = next.false_negatives.saturating_add(1);
            (1.0_f64, LEARNING_RATE_POS * 1.15)
        }
        TvFeedbackVerdict::ThumbsDown => {
            next.false_positives = next.false_positives.saturating_add(1);
            (0.0_f64, LEARNING_RATE_NEG)
        }
    };

    // Gradient of binary cross-entropy: (target - pred) * x_i, plus gentle L2 anchor to physics prior.
    let err = target - pred;
    for ((weight, &prior_weight), &raw_x) in next
        .weights
        .iter_mut()
        .zip(prior.weights.iter())
        .zip(x.iter())
    {
        let xi = raw_x.clamp(0.0, 1.0);
        let grad = err * xi - L2_PRIOR_PULL * (*weight - prior_weight);
        *weight = (*weight + lr * grad).clamp(-0.5, 4.5);
    }
    next.bias =
        (next.bias + lr * (err - L2_PRIOR_PULL * (next.bias - prior.bias))).clamp(-3.5, 0.5);

    // Gentle threshold calibration: false triggers tighten enter_threshold slightly;
    // missed ads relax it slightly (always preserving clean hysteresis gap >= 0.16).
    match verdict {
        TvFeedbackVerdict::ThumbsDown => {
            next.enter_threshold = (next.enter_threshold + 0.015).clamp(0.50, 0.82);
        }
        TvFeedbackVerdict::MissedAd => {
            next.enter_threshold = (next.enter_threshold - 0.012).clamp(0.50, 0.82);
        }
        TvFeedbackVerdict::ThumbsUp => {
            // Pull gently back toward balanced center when user confirms accurate switches
            next.enter_threshold = (next.enter_threshold * 0.98 + 0.62 * 0.02).clamp(0.50, 0.82);
        }
    }
    next.exit_threshold = (next.enter_threshold - 0.22).clamp(0.28, 0.55);
    next.version = next.version.saturating_add(1);
    next.updated_at = Utc::now();
    next
}

/// Human-readable relative signal importance (0..=100%) for UI visualization.
#[must_use]
pub fn normalized_signal_importance(model: &TvClassifierModel) -> Vec<(&'static str, f64)> {
    const LABELS: [&str; TvFeatureVector::DIM] = [
        "Silence Drops",
        "Loudness Jump",
        "Audio Texture Shift",
        "Ad Compression",
        "Spoken Ad Cues",
        "Known Ad Fingerprints",
        "Volume Floor",
        "Dynamic Range",
    ];
    let max_w = model
        .weights
        .iter()
        .map(|w| w.max(0.0))
        .fold(0.001_f64, f64::max);
    LABELS
        .iter()
        .zip(model.weights.iter())
        .map(|(&label, &w)| (label, ((w.max(0.0) / max_w) * 100.0).round()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn online_feedback_improves_separation_and_tightens_on_false_positives() {
        let mut model = TvClassifierModel::default_for_room("living-room");

        // False positive pattern: excited sports crowd (high loudness jump, zero silence drop, zero verbal cue)
        let crowd_roar = TvFeatureVector {
            silence_drop_cue: 0.0,
            loudness_jump_norm: 0.78,
            spectral_flux_norm: 0.55,
            compression_cue: 0.0,
            verbal_cue_score: 0.0,
            fingerprint_confidence: 0.0,
            rms_norm: 0.7,
            lra_tightness: 0.2,
        };

        // True commercial pattern: silence drop + loudness jump + compression + verbal cue
        let real_ad = TvFeatureVector {
            silence_drop_cue: 0.9,
            loudness_jump_norm: 0.85,
            spectral_flux_norm: 0.75,
            compression_cue: 1.0,
            verbal_cue_score: 0.6,
            fingerprint_confidence: 0.0,
            rms_norm: 0.85,
            lra_tightness: 0.85,
        };

        let before_crowd = predict_commercial_probability(&model, &crowd_roar);
        let before_threshold = model.enter_threshold;

        // User taps Thumbs Down 4 times on crowd roar, Thumbs Up 4 times on real ads
        for _ in 0..4 {
            model = apply_feedback_update(&model, &crowd_roar, TvFeedbackVerdict::ThumbsDown);
            model = apply_feedback_update(&model, &real_ad, TvFeedbackVerdict::ThumbsUp);
        }

        let after_crowd = predict_commercial_probability(&model, &crowd_roar);
        let after_ad = predict_commercial_probability(&model, &real_ad);

        assert!(
            after_crowd < before_crowd,
            "thumbs down should lower crowd roar probability ({before_crowd:.3} -> {after_crowd:.3})"
        );
        assert!(
            after_ad > 0.85,
            "thumbs up should keep real commercial probability high ({after_ad:.3})"
        );
        assert!(
            model.enter_threshold >= before_threshold,
            "false positives should tighten decision threshold"
        );
        assert_eq!(model.true_positives, 4);
        assert_eq!(model.false_positives, 4);
        assert_eq!(model.precision_pct(), Some(50.0));
    }
}
