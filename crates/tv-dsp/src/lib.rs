//! Pure-Rust real-time DSP pipeline for `sentinel-tv`:
//! - Fixed-capacity 15s 16 kHz mono PCM ring buffer (`PcmRingBuffer`)
//! - `rustfft` spectral-peak constellation audio fingerprinter (`ConstellationFingerprinter`, `FingerprintStore`)
//! - Pure-Rust `ebur128` short-term LUFS/LRA + 150-400 ms silence-drop + Mel-band spectral flux detector
//! - Zero-ping-pong commercial hysteresis state machine with hard `max_commercial_secs` failsafe

pub mod classifier;
pub mod fingerprint;
pub mod metrics;
pub mod ring_buffer;
pub mod state_machine;

pub use classifier::{
    apply_feedback_update, normalized_signal_importance, predict_commercial_probability,
};
pub use fingerprint::{
    ConstellationConfig, ConstellationFingerprinter, FingerprintMatch, FingerprintStore,
};
pub use metrics::{AudioTransitionDetector, FrameMetrics, TransitionDetectorConfig};
pub use ring_buffer::PcmRingBuffer;
pub use state_machine::{
    CommercialStateMachine, StateMachineConfig, StateMachineEvent, StateMachineInput,
};
