//! Zero-ping-pong commercial detection state machine:
//! `Dormant` <-> `ProgramActive` -> `CommercialCandidate` (2.0-3.0s) -> `CommercialActive`
//! -> `ProgramReturnCandidate` (2.5-3.0s) -> `ProgramActive`
//!
//! Guarantees:
//! - Exact ad fingerprint fast-path confirms in `<1.5s`.
//! - Hard `max_commercial_secs` failsafe (default `270s`) unconditionally snaps back to HDMI 1.
//! - Active Plex/Infuse ad-free sessions or manual snooze hold `Dormant` (zero movie-night false triggers).

use tv_protocol::{DEFAULT_MAX_COMMERCIAL_SECS, TvPlaybackState};

#[derive(Debug, Clone)]
pub struct StateMachineConfig {
    /// Sustained commercial candidate confirmation window (default 2.4s, range 2.0-3.0s).
    pub candidate_confirm_secs: f64,
    /// Sustained program return confirmation window (default 2.7s, range 2.5-3.0s).
    pub return_confirm_secs: f64,
    /// Fast-path confirmation when an exact ad fingerprint hits (default 1.0s -> <1.5s total).
    pub fingerprint_fast_confirm_secs: f64,
    /// Hard maximum duration in `CommercialActive` before mandatory snap-back (default 270s).
    pub max_commercial_secs: u64,
    /// Score threshold to enter/sustain commercial detection.
    pub enter_score_threshold: f64,
    /// Score threshold below which audio looks like returned program content.
    pub exit_score_threshold: f64,
    /// Weight applied to LAN Whisper verbal commercial cues (`0.0..=1.0`).
    pub verbal_cue_weight: f64,
    /// Cooldown (seconds) after manual `"Return to TV"` or `"Not an Ad"` before auto-re-entering.
    pub manual_return_cooldown_secs: f64,
}

impl Default for StateMachineConfig {
    fn default() -> Self {
        Self {
            candidate_confirm_secs: 2.4,
            return_confirm_secs: 2.7,
            fingerprint_fast_confirm_secs: 1.0,
            max_commercial_secs: DEFAULT_MAX_COMMERCIAL_SECS,
            enter_score_threshold: 0.62,
            exit_score_threshold: 0.38,
            verbal_cue_weight: 0.35,
            manual_return_cooldown_secs: 15.0,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct StateMachineInput {
    /// Elapsed wall/stream time since last tick in seconds.
    pub dt_secs: f64,
    /// Local DSP transition score (`0.0..=1.0`).
    pub commercial_score: f64,
    /// Optional matched ad fingerprint ID from `FingerprintStore`.
    pub matched_fingerprint_id: Option<String>,
    /// Optional LAN inference verbal commercial cue boost (`0.0..=1.0`).
    pub verbal_cue_score: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StateMachineEvent {
    pub from: TvPlaybackState,
    pub to: TvPlaybackState,
    pub reason: String,
    pub confidence: f64,
    pub matched_fingerprint_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CommercialStateMachine {
    cfg: StateMachineConfig,
    state: TvPlaybackState,
    state_elapsed_secs: f64,
    commercial_total_secs: f64,
    cooldown_remaining_secs: f64,
    dormant_reason: Option<String>,
    active_fingerprint_id: Option<String>,
}

impl CommercialStateMachine {
    #[must_use]
    pub fn new(cfg: StateMachineConfig) -> Self {
        Self {
            cfg,
            state: TvPlaybackState::ProgramActive,
            state_elapsed_secs: 0.0,
            commercial_total_secs: 0.0,
            cooldown_remaining_secs: 0.0,
            dormant_reason: None,
            active_fingerprint_id: None,
        }
    }

    #[must_use]
    pub fn with_defaults() -> Self {
        Self::new(StateMachineConfig::default())
    }

    #[must_use]
    pub const fn state(&self) -> TvPlaybackState {
        self.state
    }

    #[must_use]
    pub fn state_elapsed_secs(&self) -> u64 {
        self.state_elapsed_secs.max(0.0).floor() as u64
    }

    #[must_use]
    pub fn commercial_elapsed_secs(&self) -> u64 {
        self.commercial_total_secs.max(0.0).floor() as u64
    }

    #[must_use]
    pub fn dormant_reason(&self) -> Option<&str> {
        self.dormant_reason.as_deref()
    }

    #[must_use]
    pub fn active_fingerprint_id(&self) -> Option<&str> {
        self.active_fingerprint_id.as_deref()
    }

    pub fn set_max_commercial_secs(&mut self, secs: u64) {
        self.cfg.max_commercial_secs = secs.max(15);
    }

    pub fn set_thresholds(&mut self, enter_threshold: f64, exit_threshold: f64) {
        self.cfg.enter_score_threshold = enter_threshold.clamp(0.50, 0.85);
        self.cfg.exit_score_threshold =
            exit_threshold.clamp(0.25, self.cfg.enter_score_threshold - 0.14);
    }

    /// Enters or exits `Dormant` bypass mode (Plex/Infuse movie night, manual snooze, or bypass profile).
    pub fn set_dormant(
        &mut self,
        dormant: bool,
        reason: Option<String>,
    ) -> Option<StateMachineEvent> {
        if dormant {
            self.dormant_reason = reason.clone();
            if self.state == TvPlaybackState::Dormant {
                return None;
            }
            let from = self.state;
            self.state = TvPlaybackState::Dormant;
            self.state_elapsed_secs = 0.0;
            self.commercial_total_secs = 0.0;
            self.active_fingerprint_id = None;
            Some(StateMachineEvent {
                from,
                to: TvPlaybackState::Dormant,
                reason: reason.unwrap_or_else(|| "dormant_bypass".into()),
                confidence: 1.0,
                matched_fingerprint_id: None,
            })
        } else {
            self.dormant_reason = None;
            if self.state != TvPlaybackState::Dormant {
                return None;
            }
            self.state = TvPlaybackState::ProgramActive;
            self.state_elapsed_secs = 0.0;
            self.commercial_total_secs = 0.0;
            Some(StateMachineEvent {
                from: TvPlaybackState::Dormant,
                to: TvPlaybackState::ProgramActive,
                reason: "dormant_cleared".into(),
                confidence: 1.0,
                matched_fingerprint_id: None,
            })
        }
    }

    /// Immediately snaps back to `ProgramActive` with a brief cooldown (user tapped "Return to TV" or "Not an Ad").
    pub fn force_return_to_tv(&mut self, reason: &str) -> Option<StateMachineEvent> {
        if self.state == TvPlaybackState::Dormant {
            return None;
        }
        self.cooldown_remaining_secs = self.cfg.manual_return_cooldown_secs;
        let from = self.state;
        self.state = TvPlaybackState::ProgramActive;
        self.state_elapsed_secs = 0.0;
        self.commercial_total_secs = 0.0;
        self.active_fingerprint_id = None;
        if from == TvPlaybackState::ProgramActive {
            return None;
        }
        Some(StateMachineEvent {
            from,
            to: TvPlaybackState::ProgramActive,
            reason: reason.to_string(),
            confidence: 1.0,
            matched_fingerprint_id: None,
        })
    }

    /// Immediately enters `CommercialActive` (manual override or "Mark Last 5s as Commercial").
    pub fn force_commercial_active(
        &mut self,
        reason: &str,
        fingerprint_id: Option<String>,
    ) -> Option<StateMachineEvent> {
        if self.state == TvPlaybackState::Dormant {
            return None;
        }
        self.cooldown_remaining_secs = 0.0;
        let from = self.state;
        self.state = TvPlaybackState::CommercialActive;
        self.state_elapsed_secs = 0.0;
        self.commercial_total_secs = 0.0;
        self.active_fingerprint_id = fingerprint_id.clone();
        if from == TvPlaybackState::CommercialActive {
            return None;
        }
        Some(StateMachineEvent {
            from,
            to: TvPlaybackState::CommercialActive,
            reason: reason.to_string(),
            confidence: 1.0,
            matched_fingerprint_id: fingerprint_id,
        })
    }

    /// Advances the state machine by `input.dt_secs` and returns any state transition.
    pub fn step(&mut self, input: &StateMachineInput) -> Option<StateMachineEvent> {
        let dt = input.dt_secs.max(0.0);
        if self.state == TvPlaybackState::Dormant {
            self.state_elapsed_secs += dt;
            return None;
        }

        if self.cooldown_remaining_secs > 0.0 {
            self.cooldown_remaining_secs = (self.cooldown_remaining_secs - dt).max(0.0);
        }

        let fused_score = (input.commercial_score
            + input.verbal_cue_score.clamp(0.0, 1.0) * self.cfg.verbal_cue_weight)
            .clamp(0.0, 1.0);
        let has_fp = input.matched_fingerprint_id.is_some();

        match self.state {
            TvPlaybackState::Dormant => None,

            TvPlaybackState::ProgramActive => {
                self.state_elapsed_secs += dt;
                if self.cooldown_remaining_secs > 0.0 {
                    return None;
                }
                if has_fp || fused_score >= self.cfg.enter_score_threshold {
                    self.active_fingerprint_id = input.matched_fingerprint_id.clone();
                    // Exact fingerprint fast-path if confirmation window is already satisfied in this tick
                    if has_fp && dt >= self.cfg.fingerprint_fast_confirm_secs {
                        return self.transition(
                            TvPlaybackState::CommercialActive,
                            "fingerprint_fast_path",
                            0.98,
                            input.matched_fingerprint_id.clone(),
                        );
                    }
                    return self.transition(
                        TvPlaybackState::CommercialCandidate,
                        if has_fp {
                            "fingerprint_candidate"
                        } else {
                            "dsp_commercial_candidate"
                        },
                        if has_fp { 0.92 } else { fused_score },
                        input.matched_fingerprint_id.clone(),
                    );
                }
                None
            }

            TvPlaybackState::CommercialCandidate => {
                self.state_elapsed_secs += dt;
                if has_fp {
                    self.active_fingerprint_id = input.matched_fingerprint_id.clone();
                }
                let still_commercial = has_fp || fused_score >= self.cfg.enter_score_threshold;
                if !still_commercial {
                    self.active_fingerprint_id = None;
                    return self.transition(
                        TvPlaybackState::ProgramActive,
                        "candidate_aborted_hysteresis",
                        1.0 - fused_score,
                        None,
                    );
                }
                let required = if self.active_fingerprint_id.is_some() {
                    self.cfg.fingerprint_fast_confirm_secs
                } else {
                    self.cfg.candidate_confirm_secs
                };
                if self.state_elapsed_secs >= required {
                    let fp_id = self.active_fingerprint_id.clone();
                    let reason = if fp_id.is_some() {
                        "fingerprint_fast_path"
                    } else {
                        "commercial_confirmed"
                    };
                    let conf = if fp_id.is_some() {
                        0.98
                    } else {
                        fused_score.max(0.75)
                    };
                    return self.transition(TvPlaybackState::CommercialActive, reason, conf, fp_id);
                }
                None
            }

            TvPlaybackState::CommercialActive => {
                self.state_elapsed_secs += dt;
                self.commercial_total_secs += dt;

                // Hard failsafe: TV can NEVER stay stuck on HDMI 2 or muted past `max_commercial_secs`.
                if self.commercial_total_secs >= (self.cfg.max_commercial_secs as f64) {
                    self.active_fingerprint_id = None;
                    self.cooldown_remaining_secs = self.cfg.manual_return_cooldown_secs;
                    return self.transition(
                        TvPlaybackState::ProgramActive,
                        "max_commercial_secs_failsafe",
                        1.0,
                        None,
                    );
                }

                if !has_fp && fused_score <= self.cfg.exit_score_threshold {
                    return self.transition(
                        TvPlaybackState::ProgramReturnCandidate,
                        "program_return_candidate",
                        1.0 - fused_score,
                        None,
                    );
                }
                None
            }

            TvPlaybackState::ProgramReturnCandidate => {
                self.state_elapsed_secs += dt;
                self.commercial_total_secs += dt;

                if self.commercial_total_secs >= (self.cfg.max_commercial_secs as f64) {
                    self.active_fingerprint_id = None;
                    self.cooldown_remaining_secs = self.cfg.manual_return_cooldown_secs;
                    return self.transition(
                        TvPlaybackState::ProgramActive,
                        "max_commercial_secs_failsafe",
                        1.0,
                        None,
                    );
                }

                // Back-to-back commercial resumed before return confirmation elapsed: prevent ping-pong!
                if has_fp || fused_score > self.cfg.exit_score_threshold {
                    if has_fp {
                        self.active_fingerprint_id = input.matched_fingerprint_id.clone();
                    }
                    let fp_id = self.active_fingerprint_id.clone();
                    return self.transition(
                        TvPlaybackState::CommercialActive,
                        "back_to_back_ad_hysteresis",
                        fused_score.max(0.7),
                        fp_id,
                    );
                }

                if self.state_elapsed_secs >= self.cfg.return_confirm_secs {
                    self.active_fingerprint_id = None;
                    return self.transition(
                        TvPlaybackState::ProgramActive,
                        "program_return_confirmed",
                        (1.0 - fused_score).max(0.75),
                        None,
                    );
                }
                None
            }
        }
    }

    fn transition(
        &mut self,
        to: TvPlaybackState,
        reason: &str,
        confidence: f64,
        matched_fingerprint_id: Option<String>,
    ) -> Option<StateMachineEvent> {
        let from = self.state;
        self.state = to;
        self.state_elapsed_secs = 0.0;
        if to == TvPlaybackState::ProgramActive || to == TvPlaybackState::Dormant {
            self.commercial_total_secs = 0.0;
        }
        Some(StateMachineEvent {
            from,
            to,
            reason: reason.to_string(),
            confidence: confidence.clamp(0.0, 1.0),
            matched_fingerprint_id,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hysteresis_blocks_brief_spikes_and_prevents_ping_pong() {
        let mut sm = CommercialStateMachine::with_defaults();

        // Brief 1.0s spike should enter CommercialCandidate then cleanly abort back to ProgramActive
        let ev1 = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.85,
            ..Default::default()
        });
        assert_eq!(
            ev1.map(|e| e.to),
            Some(TvPlaybackState::CommercialCandidate)
        );
        assert!(
            sm.step(&StateMachineInput {
                dt_secs: 0.5,
                commercial_score: 0.82,
                ..Default::default()
            })
            .is_none()
        );
        let ev_abort = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.15,
            ..Default::default()
        });
        assert_eq!(ev_abort.map(|e| e.to), Some(TvPlaybackState::ProgramActive));

        // Sustained 2.5s commercial score confirms CommercialActive
        let _ = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.80,
            ..Default::default()
        });
        for _ in 0..4 {
            let _ = sm.step(&StateMachineInput {
                dt_secs: 0.5,
                commercial_score: 0.80,
                ..Default::default()
            });
        }
        let confirmed = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.80,
            ..Default::default()
        });
        assert_eq!(
            confirmed.map(|e| e.to),
            Some(TvPlaybackState::CommercialActive)
        );

        // Brief 1.0s quiet gap between back-to-back ads must NOT exit CommercialActive
        let ret_cand = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.20,
            ..Default::default()
        });
        assert_eq!(
            ret_cand.map(|e| e.to),
            Some(TvPlaybackState::ProgramReturnCandidate)
        );
        let back_to_ad = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.78,
            ..Default::default()
        });
        assert_eq!(
            back_to_ad.map(|e| e.to),
            Some(TvPlaybackState::CommercialActive)
        );

        // Sustained 3.0s program return cleanly exits back to ProgramActive
        let mut returned = false;
        for _ in 0..8 {
            if let Some(ev) = sm.step(&StateMachineInput {
                dt_secs: 0.5,
                commercial_score: 0.12,
                ..Default::default()
            }) && ev.to == TvPlaybackState::ProgramActive
            {
                returned = true;
                break;
            }
        }
        assert!(returned, "expected sustained return to ProgramActive");
    }

    #[test]
    fn exact_fingerprint_fast_path_confirms_under_1_5s() {
        let mut sm = CommercialStateMachine::with_defaults();
        let ev1 = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.30,
            matched_fingerprint_id: Some("fp-1".into()),
            verbal_cue_score: 0.0,
        });
        assert_eq!(
            ev1.map(|e| e.to),
            Some(TvPlaybackState::CommercialCandidate)
        );
        let ev2 = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.30,
            matched_fingerprint_id: Some("fp-1".into()),
            verbal_cue_score: 0.0,
        });
        assert!(ev2.is_none());
        let ev3 = sm.step(&StateMachineInput {
            dt_secs: 0.5,
            commercial_score: 0.30,
            matched_fingerprint_id: Some("fp-1".into()),
            verbal_cue_score: 0.0,
        });
        assert_eq!(ev3.map(|e| e.to), Some(TvPlaybackState::CommercialActive));
    }

    #[test]
    fn hard_max_commercial_secs_failsafe_always_snaps_back() {
        let mut sm = CommercialStateMachine::new(StateMachineConfig {
            max_commercial_secs: 270,
            ..StateMachineConfig::default()
        });
        let _ = sm.force_commercial_active("test", None);
        assert_eq!(sm.state(), TvPlaybackState::CommercialActive);

        let mut tripped_reason = None;
        for _ in 0..550 {
            if let Some(ev) = sm.step(&StateMachineInput {
                dt_secs: 0.5,
                commercial_score: 0.95,
                matched_fingerprint_id: Some("sticky-ad".into()),
                verbal_cue_score: 0.5,
            }) {
                tripped_reason = Some((ev.to, ev.reason));
                break;
            }
        }
        assert_eq!(
            tripped_reason,
            Some((
                TvPlaybackState::ProgramActive,
                "max_commercial_secs_failsafe".into()
            ))
        );
    }

    #[test]
    fn dormant_blocks_all_movie_night_triggers() {
        let mut sm = CommercialStateMachine::with_defaults();
        let ev = sm.set_dormant(true, Some("plex_session_active".into()));
        assert_eq!(ev.map(|e| e.to), Some(TvPlaybackState::Dormant));
        for _ in 0..20 {
            assert!(
                sm.step(&StateMachineInput {
                    dt_secs: 0.5,
                    commercial_score: 1.0,
                    matched_fingerprint_id: Some("fp-any".into()),
                    verbal_cue_score: 1.0,
                })
                .is_none()
            );
        }
        assert_eq!(sm.state(), TvPlaybackState::Dormant);
    }
}
