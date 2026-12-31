//! End-to-end integration tests replaying synthetic `Program -> Silence -> Commercial -> Program`
//! WAV fixtures through `WavReplaySource` + `MockTvController` + `MockRemote`, asserting exact
//! `SmartSwap` and `AutoSkip` hardware actions with zero ping-pong.

use std::f32::consts::PI;
use std::sync::Arc;

use chrono::Utc;
use sentinel_tv_node::{NodeConfig, TvNodeEngine};
use tv_hw::{MockRemote, MockRemoteAction, MockTvAction, MockTvController, WavReplaySource};
use tv_protocol::{
    ActionMode, AdFingerprintRecord, CoreToNodeMessage, FingerprintDelta, IntermissionLayout,
    ProfileMatchRules, ShowProfileConfig, TV_AUDIO_SAMPLE_RATE_HZ, TvPlaybackState,
};

fn synth_tone(secs: f32, freq: f32, amp: f32) -> Vec<f32> {
    let n = (TV_AUDIO_SAMPLE_RATE_HZ as f32 * secs) as usize;
    (0..n)
        .map(|i| amp * (2.0 * PI * freq * (i as f32) / (TV_AUDIO_SAMPLE_RATE_HZ as f32)).sin())
        .collect()
}

fn synth_commercial_jingle(secs: f32, amp: f32) -> Vec<f32> {
    let n = (TV_AUDIO_SAMPLE_RATE_HZ as f32 * secs) as usize;
    (0..n)
        .map(|i| {
            let t = (i as f32) / (TV_AUDIO_SAMPLE_RATE_HZ as f32);
            let seg = ((t / 0.35) as usize) % 4;
            let (f1, f2, f3) = match seg {
                0 => (620.0_f32, 1650.0_f32, 3200.0_f32),
                1 => (880.0_f32, 2240.0_f32, 3900.0_f32),
                2 => (540.0_f32, 1880.0_f32, 3450.0_f32),
                _ => (740.0_f32, 2100.0_f32, 4100.0_f32),
            };
            amp * (0.45 * (2.0 * PI * f1 * t).sin()
                + 0.35 * (2.0 * PI * f2 * t).sin()
                + 0.20 * (2.0 * PI * f3 * t).sin())
        })
        .collect()
}

/// Builds a synthetic broadcast fixture:
/// - 5.0s calm program baseline
/// - 0.24s digital black / silence drop
/// - 7.0s loud spectrally-shifted commercial break
/// - 6.0s returned calm program audio
fn build_program_silence_commercial_program_wav() -> Vec<f32> {
    let mut pcm = Vec::new();
    pcm.extend_from_slice(&synth_tone(5.0, 290.0, 0.055));
    pcm.extend(std::iter::repeat_n(
        0.0_f32,
        (TV_AUDIO_SAMPLE_RATE_HZ as f32 * 0.24) as usize,
    ));
    pcm.extend_from_slice(&synth_commercial_jingle(7.0, 0.52));
    pcm.extend_from_slice(&synth_tone(6.0, 290.0, 0.055));
    pcm
}

#[tokio::test]
async fn e2e_wav_replay_smart_swap_zero_ping_pong() {
    let dir = tempfile::tempdir();
    assert!(dir.is_ok());
    let Ok(dir) = dir else {
        return;
    };
    let wav_path = dir.path().join("broadcast_fixture.wav");
    let pcm = build_program_silence_commercial_program_wav();
    let write_res = WavReplaySource::write_mono_16k_wav(&wav_path, &pcm);
    assert!(write_res.is_ok());

    let tv = Arc::new(MockTvController::new());
    let remote = Arc::new(MockRemote::new());
    let cfg = NodeConfig {
        default_action_mode: ActionMode::SmartSwap,
        hdmi_primary_phys_addr: "1.0.0.0".into(),
        hdmi_intermission_phys_addr: "2.0.0.0".into(),
        ..NodeConfig::default()
    };
    let engine_res = TvNodeEngine::new(cfg, tv.clone(), remote.clone());
    assert!(engine_res.is_ok());
    let Ok(mut engine) = engine_res else {
        return;
    };

    let src_res = WavReplaySource::from_wav_path(&wav_path, 500, false);
    assert!(src_res.is_ok());
    let Ok(mut source) = src_res else {
        return;
    };

    let summary_res = engine.run_audio_source_to_eof(&mut source).await;
    assert!(summary_res.is_ok());
    let Ok(summary) = summary_res else {
        return;
    };

    let entered_commercial = summary
        .transitions
        .iter()
        .filter(|t| t.to == TvPlaybackState::CommercialActive)
        .count();
    let returned_program = summary
        .transitions
        .iter()
        .filter(|t| {
            t.from == TvPlaybackState::ProgramReturnCandidate
                && t.to == TvPlaybackState::ProgramActive
        })
        .count();

    assert_eq!(
        entered_commercial, 1,
        "expected exactly 1 confirmed CommercialActive entry (zero ping-pong), transitions={:?}",
        summary.transitions
    );
    assert_eq!(
        returned_program, 1,
        "expected exactly 1 confirmed ProgramActive return, transitions={:?}",
        summary.transitions
    );

    let actions = tv.actions();
    assert_eq!(
        actions,
        vec![
            MockTvAction::SetMute(true),
            MockTvAction::SetActiveSource("2.0.0.0".into()),
            MockTvAction::SetActiveSource("1.0.0.0".into()),
            MockTvAction::SetMute(false),
        ]
    );
    assert!(remote.actions().is_empty());
}

#[tokio::test]
async fn e2e_wav_replay_auto_skip_and_cross_tv_fingerprint_fast_path() {
    let tv = Arc::new(MockTvController::new());
    let remote = Arc::new(MockRemote::new());
    let cfg = NodeConfig {
        default_action_mode: ActionMode::AutoSkip,
        auto_skip_max_jumps: 4,
        ..NodeConfig::default()
    };
    let engine_res = TvNodeEngine::new(cfg, tv.clone(), remote.clone());
    assert!(engine_res.is_ok());
    let Ok(mut engine) = engine_res else {
        return;
    };

    // Simulate TV #1 learning an ad and syncing its fingerprint delta to TV #2!
    let learned_ad_audio = synth_commercial_jingle(3.0, 0.45);
    let hashes = engine.fingerprinter().extract_hashes(&learned_ad_audio);
    assert!(!hashes.is_empty());
    engine
        .handle_core_message(
            CoreToNodeMessage::FingerprintSync {
                delta: FingerprintDelta {
                    upsert: vec![AdFingerprintRecord {
                        id: "shared-ad-1".into(),
                        label: "Shared Network Promo".into(),
                        source_room: "den".into(),
                        hashes,
                        hit_count: 1,
                        last_matched_at: None,
                        created_at: Utc::now(),
                    }],
                    remove_ids: Vec::new(),
                    revision: 1,
                },
            },
            None,
        )
        .await;

    engine.set_active_profile(ShowProfileConfig {
        id: "dvr-nfl".into(),
        name: "DVR Sports Auto-Skip".into(),
        priority: 100,
        match_rules: ProfileMatchRules {
            leagues: vec!["NFL".into()],
            ..Default::default()
        },
        action_mode: ActionMode::AutoSkip,
        intermission_layout: IntermissionLayout::SportsGamecast,
        lighting_scene_on_ad: None,
        auto_skip_max_jumps: 3,
        enabled: true,
    });

    // Replay: 2s calm program -> 4s known ad (at lower gain) -> 4s calm program
    let mut pcm = synth_tone(2.0, 260.0, 0.05);
    pcm.extend_from_slice(&synth_commercial_jingle(4.0, 0.25));
    pcm.extend_from_slice(&synth_tone(4.5, 260.0, 0.05));

    let mut source = WavReplaySource::from_mono_16k(pcm, 500, false);
    let summary_res = engine.run_audio_source_to_eof(&mut source).await;
    assert!(summary_res.is_ok());
    let Ok(summary) = summary_res else {
        return;
    };

    let fast_hit = summary.transitions.iter().any(|t| {
        t.to == TvPlaybackState::CommercialActive
            && t.matched_fingerprint_id.as_deref() == Some("shared-ad-1")
    });
    assert!(
        fast_hit,
        "expected cross-TV fingerprint fast-path hit, transitions={:?}",
        summary.transitions
    );
    assert!(
        !remote.actions().is_empty()
            && remote
                .actions()
                .iter()
                .all(|a| *a == MockRemoteAction::SkipForward15s),
        "expected BLE HID +15s skip pulses, got {:?}",
        remote.actions()
    );
    assert!(
        tv.actions().is_empty(),
        "AutoSkip mode should not swap HDMI inputs"
    );
}
