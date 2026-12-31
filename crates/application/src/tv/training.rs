//! Online precision training service for `sentinel-tv`:
//! - Manages per-room `TvClassifierModel` weights in SQLite
//! - Surfaces recent switch/skip activity joined with 👍/👎 user ratings
//! - Applies cost-sensitive L2 logistic updates on feedback taps and pushes live `ModelSync`
//!   to the room's `sentinel-tv-node` over WebSocket.

use std::collections::HashMap;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tv_dsp::{apply_feedback_update, normalized_signal_importance};
use tv_protocol::{
    CoreToNodeMessage, FingerprintDelta, TvClassifierModel, TvFeatureVector, TvFeedbackVerdict,
    TvOverrideAction, TvPlaybackState,
};
use uuid::Uuid;

use sentinel_core::{ActorContext, DomainError, DomainResult, PermissionScope};
use sentinel_storage::{TvClassifierModelRecord, TvEventRecord, TvFeedbackSampleRecord};

use crate::service::AppService;

fn map_storage_err(err: sentinel_storage::StorageError) -> DomainError {
    DomainError::Internal(format!("storage_error: {err}"))
}

fn require_scope(actor: &ActorContext, scope: PermissionScope) -> DomainResult<()> {
    if actor.has_scope(scope) || actor.has_scope(PermissionScope::Admin) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(format!(
            "Missing required permission scope: {scope:?}"
        )))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvSwitchActivityItem {
    pub event_id: String,
    pub room_slug: String,
    pub room_name: String,
    pub event_type: String,
    pub program_title: Option<String>,
    pub action_label: String,
    pub reason: String,
    pub confidence: f64,
    pub duration_secs: Option<i64>,
    pub verdict: Option<TvFeedbackVerdict>,
    pub rateable: bool,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvSignalWeightView {
    pub label: String,
    pub importance_pct: f64,
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvTrainingSummary {
    pub room_slug: String,
    pub model: TvClassifierModel,
    pub precision_pct: Option<f64>,
    pub total_rated: u64,
    pub learned_fingerprints_count: usize,
    pub ad_seconds_saved_today: i64,
    pub switches_today: usize,
    pub signals: Vec<TvSignalWeightView>,
}

fn record_to_model(rec: TvClassifierModelRecord) -> TvClassifierModel {
    let default = TvClassifierModel::default_for_room(&rec.room_slug);
    let weights: [f64; TvFeatureVector::DIM] = serde_json::from_str::<Vec<f64>>(&rec.weights_json)
        .ok()
        .and_then(|v| v.try_into().ok())
        .unwrap_or(default.weights);
    TvClassifierModel {
        room_slug: rec.room_slug,
        version: rec.version.max(1) as u64,
        weights,
        bias: rec.bias,
        enter_threshold: rec.enter_threshold,
        exit_threshold: rec.exit_threshold,
        true_positives: rec.true_positives.max(0) as u64,
        false_positives: rec.false_positives.max(0) as u64,
        false_negatives: rec.false_negatives.max(0) as u64,
        updated_at: rec.updated_at,
    }
}

fn model_to_record(model: &TvClassifierModel) -> TvClassifierModelRecord {
    let weights_json =
        serde_json::to_string(&model.weights.to_vec()).unwrap_or_else(|_| "[]".into());
    TvClassifierModelRecord {
        room_slug: model.room_slug.trim().to_ascii_lowercase(),
        version: model.version as i64,
        weights_json,
        bias: model.bias,
        enter_threshold: model.enter_threshold,
        exit_threshold: model.exit_threshold,
        true_positives: model.true_positives as i64,
        false_positives: model.false_positives as i64,
        false_negatives: model.false_negatives as i64,
        updated_at: model.updated_at,
    }
}

fn action_label_for_event(ev: &TvEventRecord) -> (&'static str, bool) {
    match ev.event_type.as_str() {
        "tv.commercial.started" => ("Switched for commercial break", true),
        "tv.commercial.ended" => ("Returned to your show", true),
        "tv.fingerprint.learned" => ("Learned ad fingerprint", false),
        "tv.false_positive.reported" => ("Marked not an ad", false),
        "tv.program.identified" => ("Identified show", false),
        _ => ("TV state update", false),
    }
}

fn fallback_features_from_event(ev: &TvEventRecord, payload: &Value) -> TvFeatureVector {
    if let Some(fv) = payload
        .get("features")
        .and_then(|v| serde_json::from_value::<TvFeatureVector>(v.clone()).ok())
    {
        return fv;
    }
    let has_fp = payload
        .get("matched_fingerprint_id")
        .and_then(Value::as_str)
        .is_some();
    let conf = ev.confidence.clamp(0.0, 1.0);
    TvFeatureVector {
        silence_drop_cue: if ev.reason.contains("silence") {
            0.85
        } else {
            conf * 0.5
        },
        loudness_jump_norm: conf * 0.7,
        spectral_flux_norm: conf * 0.6,
        compression_cue: if conf > 0.7 { 0.7 } else { 0.3 },
        verbal_cue_score: if ev.reason.contains("verbal") {
            0.8
        } else {
            0.0
        },
        fingerprint_confidence: if has_fp { 0.95 } else { 0.0 },
        rms_norm: 0.65,
        lra_tightness: 0.55,
    }
}

impl AppService {
    /// Loads a room's persisted classifier model or returns physics-grounded defaults.
    pub async fn get_or_default_tv_model(
        &self,
        room_slug: &str,
    ) -> DomainResult<TvClassifierModel> {
        let slug = room_slug.trim().to_ascii_lowercase();
        let existing = self
            .store
            .get_tv_classifier_model(&slug)
            .await
            .map_err(map_storage_err)?;
        Ok(existing
            .map(record_to_model)
            .unwrap_or_else(|| TvClassifierModel::default_for_room(slug)))
    }

    /// Lists recent human-readable switch/skip/identification activity joined with user ratings.
    pub async fn list_tv_activity(
        &self,
        actor: &ActorContext,
        room_slug: Option<&str>,
        limit: i64,
    ) -> DomainResult<Vec<TvSwitchActivityItem>> {
        require_scope(actor, PermissionScope::Observe)?;
        let nodes = self.store.list_tv_nodes().await.map_err(map_storage_err)?;
        let room_names: HashMap<String, String> = nodes
            .into_iter()
            .map(|n| (n.room_slug, n.display_name))
            .collect();

        let events = self
            .store
            .list_tv_events(room_slug, limit.clamp(1, 100))
            .await
            .map_err(map_storage_err)?;
        let feedback = self
            .store
            .list_tv_feedback_samples(room_slug, 200)
            .await
            .map_err(map_storage_err)?;

        let mut verdicts_by_event: HashMap<String, TvFeedbackVerdict> = HashMap::new();
        for sample in feedback {
            if let Some(ev_id) = sample.event_id
                && let Some(v) = TvFeedbackVerdict::parse(&sample.verdict)
            {
                verdicts_by_event.entry(ev_id).or_insert(v);
            }
        }

        let mut out = Vec::with_capacity(events.len());
        for ev in events {
            // Skip low-level intermediate hysteresis ticks so the phone feed stays calm & useful.
            if ev.event_type == "tv.state.transition" {
                continue;
            }
            let payload: Value = serde_json::from_str(&ev.payload_json).unwrap_or(Value::Null);
            let program_title = payload
                .get("program_title")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    payload
                        .get("program")
                        .and_then(|p| p.get("title"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                });
            let duration_secs = payload.get("duration_secs").and_then(Value::as_i64);
            let (action_label, rateable) = action_label_for_event(&ev);
            let room_name = room_names
                .get(&ev.room_slug)
                .cloned()
                .unwrap_or_else(|| ev.room_slug.clone());
            let verdict = verdicts_by_event.get(&ev.id).copied();

            out.push(TvSwitchActivityItem {
                event_id: ev.id,
                room_slug: ev.room_slug,
                room_name,
                event_type: ev.event_type,
                program_title,
                action_label: action_label.into(),
                reason: ev.reason,
                confidence: ev.confidence,
                duration_secs,
                verdict,
                rateable,
                occurred_at: ev.created_at,
            });
        }
        Ok(out)
    }

    /// Returns a room's precision metrics, learned signal weights, and today's ad-time saved.
    pub async fn get_tv_training_summary(
        &self,
        actor: &ActorContext,
        room_slug: &str,
    ) -> DomainResult<TvTrainingSummary> {
        require_scope(actor, PermissionScope::Observe)?;
        self.build_tv_training_summary(room_slug).await
    }

    async fn build_tv_training_summary(&self, room_slug: &str) -> DomainResult<TvTrainingSummary> {
        let slug = room_slug.trim().to_ascii_lowercase();
        let model = self.get_or_default_tv_model(&slug).await?;
        let fps = self
            .store
            .list_tv_ad_fingerprints()
            .await
            .map_err(map_storage_err)?;
        let recent_events = self
            .store
            .list_tv_events(Some(&slug), 150)
            .await
            .map_err(map_storage_err)?;

        let day_cutoff = Utc::now() - Duration::hours(24);
        let mut ad_seconds_saved_today: i64 = 0;
        let mut switches_today: usize = 0;
        for ev in &recent_events {
            if ev.created_at < day_cutoff {
                continue;
            }
            if ev.event_type == "tv.commercial.started" {
                switches_today += 1;
            } else if ev.event_type == "tv.commercial.ended" {
                let payload: Value = serde_json::from_str(&ev.payload_json).unwrap_or(Value::Null);
                if let Some(secs) = payload.get("duration_secs").and_then(Value::as_i64) {
                    ad_seconds_saved_today += secs.clamp(0, 600);
                }
            }
        }

        let signals = normalized_signal_importance(&model)
            .into_iter()
            .zip(model.weights.iter())
            .map(|((label, importance_pct), &weight)| TvSignalWeightView {
                label: label.into(),
                importance_pct,
                weight,
            })
            .collect();

        Ok(TvTrainingSummary {
            room_slug: slug,
            precision_pct: model.precision_pct(),
            total_rated: model.total_rated(),
            learned_fingerprints_count: fps.len(),
            ad_seconds_saved_today,
            switches_today,
            signals,
            model,
        })
    }

    /// Applies a user 👍 / 👎 rating on a recorded switch event, persists the updated online
    /// classifier model + feedback sample, and pushes `CoreToNodeMessage::ModelSync` live.
    pub async fn rate_tv_event(
        &self,
        actor: &ActorContext,
        event_id: &str,
        verdict: TvFeedbackVerdict,
    ) -> DomainResult<TvTrainingSummary> {
        require_scope(actor, PermissionScope::Control)?;
        let ev = self
            .store
            .get_tv_event_by_id(event_id)
            .await
            .map_err(map_storage_err)?
            .ok_or_else(|| DomainError::NotFound(format!("TV event not found: {event_id}")))?;

        let payload: Value = serde_json::from_str(&ev.payload_json).unwrap_or(Value::Null);
        let features = fallback_features_from_event(&ev, &payload);
        let program_title = payload
            .get("program_title")
            .and_then(Value::as_str)
            .map(str::to_string);
        let duration_secs = payload.get("duration_secs").and_then(Value::as_i64);
        let matched_fp_id = payload
            .get("matched_fingerprint_id")
            .and_then(Value::as_str)
            .map(str::to_string);

        let current_model = self.get_or_default_tv_model(&ev.room_slug).await?;
        let updated_model = apply_feedback_update(&current_model, &features, verdict);

        self.store
            .upsert_tv_classifier_model(model_to_record(&updated_model))
            .await
            .map_err(map_storage_err)?;
        self.store
            .insert_tv_feedback_sample(TvFeedbackSampleRecord {
                id: format!("tvfb-{}", Uuid::new_v4()),
                event_id: Some(ev.id.clone()),
                room_slug: ev.room_slug.clone(),
                verdict: verdict.as_str().into(),
                features_json: serde_json::to_string(&features).unwrap_or_else(|_| "{}".into()),
                program_title,
                duration_secs,
                created_at: Utc::now(),
            })
            .await
            .map_err(map_storage_err)?;

        // Live-sync the newly calibrated weights to the room node immediately.
        let _ = self
            .tv
            .send_to_room(
                &ev.room_slug,
                CoreToNodeMessage::ModelSync {
                    model: updated_model.clone(),
                },
            )
            .await;

        // Reinforce or prune any matched ad fingerprint and immediately rescue false triggers.
        match verdict {
            TvFeedbackVerdict::ThumbsUp => {
                if let Some(ref fp_id) = matched_fp_id {
                    let _ = self.store.record_tv_fingerprint_hit(fp_id).await;
                }
            }
            TvFeedbackVerdict::ThumbsDown => {
                if let Some(ref fp_id) = matched_fp_id {
                    let _ = self.store.delete_tv_ad_fingerprint(fp_id).await;
                    let rev = self.tv.next_fingerprint_revision();
                    let _ = self
                        .tv
                        .broadcast_to_all_nodes(
                            CoreToNodeMessage::FingerprintSync {
                                delta: FingerprintDelta {
                                    upsert: Vec::new(),
                                    remove_ids: vec![fp_id.clone()],
                                    revision: rev,
                                },
                            },
                            None,
                        )
                        .await;
                }
                if let Ok(Some(node)) = self.store.get_tv_node_by_slug(&ev.room_slug).await
                    && node.active_state == TvPlaybackState::CommercialActive.as_str()
                {
                    let _ = self
                        .trigger_tv_override(actor, &ev.room_slug, TvOverrideAction::ReturnToTv)
                        .await;
                }
            }
            TvFeedbackVerdict::MissedAd => {}
        }

        self.build_tv_training_summary(&ev.room_slug).await
    }

    /// Resets a room's online classifier model back to its baseline physics weights.
    pub async fn reset_tv_model(
        &self,
        actor: &ActorContext,
        room_slug: &str,
    ) -> DomainResult<TvTrainingSummary> {
        require_scope(actor, PermissionScope::Control)?;
        let slug = room_slug.trim().to_ascii_lowercase();
        let baseline = TvClassifierModel::default_for_room(&slug);
        self.store
            .upsert_tv_classifier_model(model_to_record(&baseline))
            .await
            .map_err(map_storage_err)?;
        let _ = self
            .tv
            .send_to_room(&slug, CoreToNodeMessage::ModelSync { model: baseline })
            .await;
        self.build_tv_training_summary(&slug).await
    }
}
