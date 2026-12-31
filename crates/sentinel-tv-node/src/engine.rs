//! Real-time DSP, fingerprinting, state machine, and TV/remote execution engine.

use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use chrono::Utc;
use tokio::sync::mpsc;
use tracing::warn;
use tv_dsp::{
    AudioTransitionDetector, CommercialStateMachine, ConstellationFingerprinter, FingerprintStore,
    PcmRingBuffer, StateMachineConfig, StateMachineEvent, StateMachineInput,
    predict_commercial_probability,
};
use tv_hw::{AudioSource, StreamerRemote, TvController};
use tv_protocol::{
    ActionMode, AdFingerprintRecord, CoreToNodeMessage, DspTelemetrySnapshot, IntermissionLayout,
    NodeToCoreMessage, ProfileMatchRules, ShowProfileConfig, TV_AUDIO_SAMPLE_RATE_HZ,
    TranscribeResponse, TvClassifierModel, TvFeatureVector, TvOverrideAction, TvPlaybackState,
};

use crate::config::NodeConfig;

#[derive(Debug, Clone, Default)]
pub struct NodeRunSummary {
    pub chunks_processed: usize,
    pub transitions: Vec<StateMachineEvent>,
    pub auto_skips_sent: u32,
}

pub struct TvNodeEngine {
    cfg: NodeConfig,
    ring: PcmRingBuffer,
    fingerprinter: ConstellationFingerprinter,
    fingerprints: FingerprintStore,
    detector: AudioTransitionDetector,
    state_machine: CommercialStateMachine,
    active_profile: ShowProfileConfig,
    tv: Arc<dyn TvController>,
    remote: Arc<dyn StreamerRemote>,
    active_hdmi_input: String,
    muted: bool,
    auto_skip_jumps_used: u32,
    auto_skip_cooldown_secs: f64,
    last_verbal_cue_score: f64,
    verbal_cue_ttl_secs: f64,
    classifier_model: Option<TvClassifierModel>,
    last_features: TvFeatureVector,
    last_infer_dispatch: Instant,
    http_client: reqwest::Client,
}

impl TvNodeEngine {
    pub fn new(
        cfg: NodeConfig,
        tv: Arc<dyn TvController>,
        remote: Arc<dyn StreamerRemote>,
    ) -> Result<Self> {
        let detector = AudioTransitionDetector::with_defaults()
            .map_err(|e| anyhow::anyhow!("ebur128 init failed: {e:?}"))?;
        let state_machine = CommercialStateMachine::new(StateMachineConfig {
            max_commercial_secs: cfg.max_commercial_secs,
            ..StateMachineConfig::default()
        });
        let active_profile = ShowProfileConfig {
            id: "default".into(),
            name: "Default".into(),
            priority: 0,
            match_rules: ProfileMatchRules {
                default_fallback: true,
                ..Default::default()
            },
            action_mode: cfg.default_action_mode,
            intermission_layout: IntermissionLayout::CalmAmbientHouse,
            lighting_scene_on_ad: None,
            auto_skip_max_jumps: cfg.auto_skip_max_jumps,
            enabled: true,
        };
        let active_hdmi = cfg.hdmi_primary_phys_addr.clone();
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .build()?;

        Ok(Self {
            cfg,
            ring: PcmRingBuffer::default_15s(),
            fingerprinter: ConstellationFingerprinter::with_defaults(),
            fingerprints: FingerprintStore::default(),
            detector,
            state_machine,
            active_profile,
            tv,
            remote,
            active_hdmi_input: active_hdmi,
            muted: false,
            auto_skip_jumps_used: 0,
            auto_skip_cooldown_secs: 0.0,
            last_verbal_cue_score: 0.0,
            verbal_cue_ttl_secs: 0.0,
            classifier_model: None,
            last_features: TvFeatureVector::default(),
            last_infer_dispatch: Instant::now(),
            http_client,
        })
    }

    pub fn fingerprints_mut(&mut self) -> &mut FingerprintStore {
        &mut self.fingerprints
    }

    #[must_use]
    pub fn fingerprinter(&self) -> &ConstellationFingerprinter {
        &self.fingerprinter
    }

    #[must_use]
    pub const fn state(&self) -> TvPlaybackState {
        self.state_machine.state()
    }

    pub fn set_active_profile(&mut self, profile: ShowProfileConfig) {
        let bypass = profile.action_mode == ActionMode::Bypass;
        self.active_profile = profile;
        if bypass {
            let _ = self
                .state_machine
                .set_dormant(true, Some("profile_bypass".into()));
        } else if self.state_machine.dormant_reason() == Some("profile_bypass") {
            let _ = self.state_machine.set_dormant(false, None);
        }
    }

    pub async fn process_chunk(
        &mut self,
        samples: &[f32],
        outbound_tx: Option<&mpsc::Sender<NodeToCoreMessage>>,
    ) -> Result<(DspTelemetrySnapshot, Option<StateMachineEvent>)> {
        self.ring.push_samples(samples);
        let dt_secs = (samples.len() as f64) / f64::from(TV_AUDIO_SAMPLE_RATE_HZ);
        let metrics = self.detector.process_chunk(samples);

        let matched_fp = if !self.fingerprints.is_empty() && self.ring.len() >= 16_000 {
            let recent = self.ring.latest_seconds(1.5);
            let q_hashes = self.fingerprinter.extract_hashes(&recent);
            self.fingerprints.match_hashes(&q_hashes)
        } else {
            None
        };

        if self.verbal_cue_ttl_secs > 0.0 {
            self.verbal_cue_ttl_secs = (self.verbal_cue_ttl_secs - dt_secs).max(0.0);
            if self.verbal_cue_ttl_secs <= 0.0 {
                self.last_verbal_cue_score = 0.0;
            }
        }

        let fp_conf = matched_fp.as_ref().map(|m| m.confidence).unwrap_or(0.0);
        let features = metrics.to_feature_vector(self.last_verbal_cue_score, fp_conf);
        self.last_features = features;

        // Once the user has rated >= 3 switches, blend the room's trained logistic model
        // with the physics detector so precision improves continuously without cold-start drift.
        let effective_score = if let Some(ref model) = self.classifier_model
            && model.total_rated() >= 3
        {
            let learned = predict_commercial_probability(model, &features);
            let weight = ((model.total_rated() as f64) / 12.0).clamp(0.25, 0.85);
            metrics.commercial_score * (1.0 - weight) + learned * weight
        } else {
            metrics.commercial_score
        };

        let sm_event = self.state_machine.step(&StateMachineInput {
            dt_secs,
            commercial_score: effective_score,
            matched_fingerprint_id: matched_fp.as_ref().map(|m| m.fingerprint_id.clone()),
            verbal_cue_score: self.last_verbal_cue_score,
        });

        if let Some(ref ev) = sm_event {
            self.apply_transition_actions(ev).await;
            if let Some(tx) = outbound_tx {
                let _ = tx.try_send(NodeToCoreMessage::StateTransition {
                    node_id: self.cfg.node_id.clone(),
                    room_slug: self.cfg.room_slug.clone(),
                    from: ev.from,
                    to: ev.to,
                    reason: ev.reason.clone(),
                    confidence: ev.confidence,
                    matched_fingerprint_id: ev.matched_fingerprint_id.clone(),
                    detected_program: None,
                    features: Some(features),
                    timestamp: Utc::now(),
                });
            }
        } else if self.state_machine.state() == TvPlaybackState::CommercialActive
            && self.active_profile.action_mode == ActionMode::AutoSkip
        {
            self.auto_skip_cooldown_secs = (self.auto_skip_cooldown_secs - dt_secs).max(0.0);
            if self.auto_skip_cooldown_secs <= 0.0
                && self.auto_skip_jumps_used < self.active_profile.auto_skip_max_jumps
            {
                if let Err(err) = self.remote.skip_forward_15s().await {
                    warn!(error = %err, "auto-skip pulse failed");
                } else {
                    self.auto_skip_jumps_used += 1;
                    self.auto_skip_cooldown_secs = 2.0;
                }
            }
        }

        let telemetry = DspTelemetrySnapshot {
            short_term_lufs: metrics.short_term_lufs,
            lra_lu: metrics.lra_lu,
            rms_db: metrics.rms_db,
            silence_ms: metrics.silence_ms,
            recent_silence_drop_ms: metrics.recent_silence_drop_ms,
            spectral_flux: metrics.spectral_flux,
            commercial_score: metrics.commercial_score,
            matched_fingerprint_id: matched_fp.map(|m| m.fingerprint_id),
            state_elapsed_secs: self.state_machine.state_elapsed_secs(),
        };

        self.maybe_dispatch_lan_inference(outbound_tx).await;
        Ok((telemetry, sm_event))
    }

    async fn maybe_dispatch_lan_inference(
        &mut self,
        outbound_tx: Option<&mpsc::Sender<NodeToCoreMessage>>,
    ) {
        let Some(ref infer_url) = self.cfg.infer_url else {
            return;
        };
        if self.last_infer_dispatch.elapsed()
            < Duration::from_secs(self.cfg.infer_interval_secs.max(4))
            || self.ring.len() < (TV_AUDIO_SAMPLE_RATE_HZ as usize) * 8
        {
            return;
        }
        self.last_infer_dispatch = Instant::now();
        let pcm_bytes = self.ring.latest_s16le_bytes(9.0);
        let url = format!(
            "{}/v1/transcribe?room_slug={}&sample_rate={}",
            infer_url.trim_end_matches('/'),
            self.cfg.room_slug,
            TV_AUDIO_SAMPLE_RATE_HZ
        );
        if let Ok(resp) = self
            .http_client
            .post(&url)
            .header(http::header::CONTENT_TYPE, "application/octet-stream")
            .body(pcm_bytes)
            .send()
            .await
            && resp.status().is_success()
            && let Ok(tr) = resp.json::<TranscribeResponse>().await
        {
            if tr.commercial_cue_score > 0.0 {
                self.last_verbal_cue_score = tr.commercial_cue_score;
                self.verbal_cue_ttl_secs = 12.0;
            }
            if let Some(tx) = outbound_tx
                && (!tr.transcript.trim().is_empty()
                    || !tr.entities.leagues.is_empty()
                    || !tr.entities.teams.is_empty())
            {
                let _ = tx.try_send(NodeToCoreMessage::ProgramTranscriptHint {
                    node_id: self.cfg.node_id.clone(),
                    room_slug: self.cfg.room_slug.clone(),
                    transcript: tr.transcript,
                    commercial_cues: tr.commercial_cues,
                    commercial_cue_score: tr.commercial_cue_score,
                    entities: tr.entities,
                    timestamp: Utc::now(),
                });
            }
        }
    }

    async fn apply_transition_actions(&mut self, ev: &StateMachineEvent) {
        match ev.to {
            TvPlaybackState::CommercialActive => {
                if ev.from == TvPlaybackState::ProgramReturnCandidate {
                    return;
                }
                self.auto_skip_jumps_used = 0;
                self.auto_skip_cooldown_secs = 2.0;
                match self.active_profile.action_mode {
                    ActionMode::SmartSwap | ActionMode::CalmIntermission => {
                        if let Err(e) = self.tv.set_mute(true).await {
                            warn!(error = %e, "failed to mute TV on commercial start");
                        } else {
                            self.muted = true;
                        }
                        if let Err(e) = self
                            .tv
                            .set_active_source(&self.cfg.hdmi_intermission_phys_addr)
                            .await
                        {
                            warn!(error = %e, "failed to switch to intermission HDMI");
                        } else {
                            self.active_hdmi_input = self.cfg.hdmi_intermission_phys_addr.clone();
                        }
                    }
                    ActionMode::AutoMute => {
                        if self.tv.set_mute(true).await.is_ok() {
                            self.muted = true;
                        }
                    }
                    ActionMode::AutoSkip => {
                        if self.active_profile.auto_skip_max_jumps > 0
                            && self.remote.skip_forward_15s().await.is_ok()
                        {
                            self.auto_skip_jumps_used = 1;
                        }
                    }
                    ActionMode::Bypass => {}
                }
            }
            TvPlaybackState::ProgramActive | TvPlaybackState::Dormant => {
                if self.active_hdmi_input != self.cfg.hdmi_primary_phys_addr
                    && self
                        .tv
                        .set_active_source(&self.cfg.hdmi_primary_phys_addr)
                        .await
                        .is_ok()
                {
                    self.active_hdmi_input = self.cfg.hdmi_primary_phys_addr.clone();
                }
                if self.muted && self.tv.set_mute(false).await.is_ok() {
                    self.muted = false;
                }
                self.auto_skip_jumps_used = 0;
            }
            TvPlaybackState::CommercialCandidate | TvPlaybackState::ProgramReturnCandidate => {}
        }
    }

    pub async fn handle_core_message(
        &mut self,
        msg: CoreToNodeMessage,
        outbound_tx: Option<&mpsc::Sender<NodeToCoreMessage>>,
    ) {
        match msg {
            CoreToNodeMessage::Welcome {
                active_profile,
                fingerprint_delta,
                dormant,
                dormant_reason,
                classifier_model,
                max_commercial_secs,
                ..
            } => {
                self.state_machine
                    .set_max_commercial_secs(max_commercial_secs);
                if let Some(model) = classifier_model {
                    self.state_machine
                        .set_thresholds(model.enter_threshold, model.exit_threshold);
                    self.classifier_model = Some(model);
                }
                self.fingerprints.apply_delta(&fingerprint_delta);
                if let Some(prof) = active_profile {
                    self.set_active_profile(prof);
                }
                if let Some(ev) = self.state_machine.set_dormant(dormant, dormant_reason) {
                    self.apply_transition_actions(&ev).await;
                }
            }
            CoreToNodeMessage::ModelSync { model } => {
                self.state_machine
                    .set_thresholds(model.enter_threshold, model.exit_threshold);
                self.classifier_model = Some(model);
            }
            CoreToNodeMessage::ProfileSync { active_profile, .. } => {
                if let Some(prof) = active_profile {
                    self.set_active_profile(prof);
                }
            }
            CoreToNodeMessage::FingerprintSync { delta } => {
                self.fingerprints.apply_delta(&delta);
            }
            CoreToNodeMessage::SetDormant {
                dormant, reason, ..
            } => {
                if let Some(ev) = self.state_machine.set_dormant(dormant, reason) {
                    self.apply_transition_actions(&ev).await;
                }
            }
            CoreToNodeMessage::OverrideCommand { command_id, action } => {
                let (ok, message) = self.execute_override(action, outbound_tx).await;
                if let Some(tx) = outbound_tx {
                    let _ = tx.try_send(NodeToCoreMessage::CommandAck {
                        command_id,
                        ok,
                        message,
                        timestamp: Utc::now(),
                    });
                }
            }
            CoreToNodeMessage::Ping { .. } => {}
        }
    }

    async fn execute_override(
        &mut self,
        action: TvOverrideAction,
        outbound_tx: Option<&mpsc::Sender<NodeToCoreMessage>>,
    ) -> (bool, Option<String>) {
        match action {
            TvOverrideAction::ReturnToTv => {
                if let Some(ev) = self.state_machine.force_return_to_tv("manual_return_to_tv") {
                    self.apply_transition_actions(&ev).await;
                } else {
                    let _ = self
                        .tv
                        .set_active_source(&self.cfg.hdmi_primary_phys_addr)
                        .await;
                    let _ = self.tv.set_mute(false).await;
                    self.active_hdmi_input = self.cfg.hdmi_primary_phys_addr.clone();
                    self.muted = false;
                }
                (true, Some("returned to primary TV input".into()))
            }
            TvOverrideAction::ForceIntermission => {
                if let Some(ev) = self
                    .state_machine
                    .force_commercial_active("manual_force_intermission", None)
                {
                    self.apply_transition_actions(&ev).await;
                }
                (true, Some("intermission activated".into()))
            }
            TvOverrideAction::MarkLastSecondsAsCommercial { seconds, label } => {
                let clamped = seconds.clamp(2, 15);
                let audio = self.ring.latest_seconds(clamped as f32);
                let hashes = self.fingerprinter.extract_hashes(&audio);
                let fp_label = label.unwrap_or_else(|| format!("Learned Ad ({clamped}s)"));
                let fp_id = format!("local-{}", uuid::Uuid::new_v4());
                if !hashes.is_empty() {
                    self.fingerprints.upsert(AdFingerprintRecord {
                        id: fp_id.clone(),
                        label: fp_label.clone(),
                        source_room: self.cfg.room_slug.clone(),
                        hashes: hashes.clone(),
                        hit_count: 1,
                        last_matched_at: Some(Utc::now()),
                        created_at: Utc::now(),
                    });
                    if let Some(tx) = outbound_tx {
                        let _ = tx.try_send(NodeToCoreMessage::FingerprintLearned {
                            node_id: self.cfg.node_id.clone(),
                            room_slug: self.cfg.room_slug.clone(),
                            label: fp_label,
                            hashes,
                            source_window_secs: clamped,
                            timestamp: Utc::now(),
                        });
                    }
                }
                if let Some(ev) = self
                    .state_machine
                    .force_commercial_active("user_marked_commercial", Some(fp_id))
                {
                    self.apply_transition_actions(&ev).await;
                }
                (true, Some(format!("learned last {clamped}s as commercial")))
            }
            TvOverrideAction::MarkFalsePositive => {
                let fp_id = self
                    .state_machine
                    .active_fingerprint_id()
                    .map(ToOwned::to_owned);
                if let Some(ref id) = fp_id {
                    self.fingerprints.remove(id);
                }
                if let Some(ev) = self
                    .state_machine
                    .force_return_to_tv("user_marked_false_positive")
                {
                    self.apply_transition_actions(&ev).await;
                }
                if let Some(tx) = outbound_tx {
                    let _ = tx.try_send(NodeToCoreMessage::FalsePositiveReported {
                        node_id: self.cfg.node_id.clone(),
                        room_slug: self.cfg.room_slug.clone(),
                        fingerprint_id: fp_id,
                        reason: "user_not_an_ad".into(),
                        timestamp: Utc::now(),
                    });
                }
                (
                    true,
                    Some("returned to TV and logged false positive".into()),
                )
            }
            TvOverrideAction::Snooze { minutes } => {
                if let Some(ev) = self
                    .state_machine
                    .set_dormant(true, Some(format!("manual_snooze_{minutes}m")))
                {
                    self.apply_transition_actions(&ev).await;
                }
                (true, Some(format!("snoozed for {minutes}m")))
            }
            TvOverrideAction::ClearSnooze => {
                if let Some(ev) = self.state_machine.set_dormant(false, None) {
                    self.apply_transition_actions(&ev).await;
                }
                (true, Some("snooze cleared".into()))
            }
            TvOverrideAction::AutoSkipStep { jumps } => {
                for _ in 0..jumps.clamp(1, 10) {
                    if let Err(e) = self.remote.skip_forward_15s().await {
                        return (false, Some(e.to_string()));
                    }
                }
                (true, Some(format!("sent {jumps} skip pulse(s)")))
            }
        }
    }

    pub async fn run_audio_source_to_eof<S: AudioSource>(
        &mut self,
        source: &mut S,
    ) -> Result<NodeRunSummary> {
        let mut summary = NodeRunSummary::default();
        while let Some(chunk) = source.next_chunk().await? {
            summary.chunks_processed += 1;
            let (_, ev) = self.process_chunk(&chunk, None).await?;
            if let Some(e) = ev {
                summary.transitions.push(e);
            }
        }
        summary.auto_skips_sent = self.auto_skip_jumps_used;
        Ok(summary)
    }

    #[must_use]
    pub fn register_message(&self) -> NodeToCoreMessage {
        NodeToCoreMessage::Register {
            node_id: self.cfg.node_id.clone(),
            room_slug: self.cfg.room_slug.clone(),
            display_name: self.cfg.display_name.clone(),
            hdmi_primary_phys_addr: self.cfg.hdmi_primary_phys_addr.clone(),
            hdmi_intermission_phys_addr: self.cfg.hdmi_intermission_phys_addr.clone(),
            tv_driver: self.cfg.tv_driver,
            tv_ip: self.cfg.samsung_tv_host.clone(),
            infer_url: self.cfg.infer_url.clone(),
            capabilities: vec![
                self.tv.driver_name().to_string(),
                self.remote.remote_name().to_string(),
            ],
            firmware_version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }

    #[must_use]
    pub fn heartbeat_message(&self, telemetry: DspTelemetrySnapshot) -> NodeToCoreMessage {
        NodeToCoreMessage::Heartbeat {
            node_id: self.cfg.node_id.clone(),
            room_slug: self.cfg.room_slug.clone(),
            state: self.state_machine.state(),
            telemetry,
            active_hdmi_input: self.active_hdmi_input.clone(),
            muted: self.muted,
            timestamp: Utc::now(),
        }
    }
}
