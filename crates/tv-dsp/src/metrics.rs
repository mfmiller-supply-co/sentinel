//! Pure-Rust EBU R128 loudness (`ebur128`, zero C FFI) + 150-400 ms silence-drop +
//! 16-band Mel spectral-flux transition detector.

use std::f32::consts::PI;
use std::sync::Arc;

use ebur128::{EbuR128, Mode};
use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use tv_protocol::TV_AUDIO_SAMPLE_RATE_HZ;

const MEL_FFT_SIZE: usize = 512;
const MEL_BANDS: usize = 16;

#[derive(Debug, Clone)]
pub struct TransitionDetectorConfig {
    pub sample_rate: u32,
    /// RMS dBFS below which audio is treated as digital silence / broadcast black.
    pub silence_threshold_db: f64,
    /// Minimum silence gap (ms) characteristic of a commercial break boundary.
    pub min_silence_drop_ms: u32,
    /// Maximum silence gap (ms) characteristic of a commercial break boundary.
    pub max_silence_drop_ms: u32,
    /// How long (ms) a detected silence drop remains active as a transition cue.
    pub silence_drop_memory_ms: u32,
    /// Positive loudness jump (dB) above rolling program baseline signaling compressed ad audio.
    pub loudness_jump_threshold_db: f64,
}

impl Default for TransitionDetectorConfig {
    fn default() -> Self {
        Self {
            sample_rate: TV_AUDIO_SAMPLE_RATE_HZ,
            silence_threshold_db: -48.0,
            min_silence_drop_ms: 140,
            max_silence_drop_ms: 450,
            silence_drop_memory_ms: 6_000,
            loudness_jump_threshold_db: 2.5,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FrameMetrics {
    pub short_term_lufs: f64,
    pub lra_lu: f64,
    pub rms_db: f64,
    pub silence_ms: u32,
    pub recent_silence_drop_ms: u32,
    pub spectral_flux: f64,
    pub loudness_jump_db: f64,
    pub commercial_score: f64,
}

impl FrameMetrics {
    /// Projects instantaneous DSP metrics + optional verbal/fingerprint cues into the
    /// canonical 8-D normalized feature vector used by `tv_dsp::classifier`.
    #[must_use]
    pub fn to_feature_vector(
        &self,
        verbal_cue_score: f64,
        fingerprint_confidence: f64,
    ) -> tv_protocol::TvFeatureVector {
        let silence_drop_cue = if self.recent_silence_drop_ms > 0 {
            1.0
        } else {
            0.0
        };
        let loudness_jump_norm = ((self.loudness_jump_db - 0.8) / 5.5).clamp(0.0, 1.0);
        let spectral_flux_norm = (self.spectral_flux / 0.85).clamp(0.0, 1.0);
        let compression_cue =
            if self.short_term_lufs > -16.0 && self.lra_lu < 4.5 && self.rms_db > -22.0 {
                1.0
            } else {
                0.0
            };
        let rms_norm = ((self.rms_db + 50.0) / 40.0).clamp(0.0, 1.0);
        let lra_tightness = (1.0 - (self.lra_lu / 14.0)).clamp(0.0, 1.0);
        tv_protocol::TvFeatureVector {
            silence_drop_cue,
            loudness_jump_norm,
            spectral_flux_norm,
            compression_cue,
            verbal_cue_score: verbal_cue_score.clamp(0.0, 1.0),
            fingerprint_confidence: fingerprint_confidence.clamp(0.0, 1.0),
            rms_norm,
            lra_tightness,
        }
    }
}

pub struct AudioTransitionDetector {
    cfg: TransitionDetectorConfig,
    ebu: EbuR128,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    mel_edges: [usize; MEL_BANDS + 1],
    prev_mel: [f32; MEL_BANDS],
    has_prev_mel: bool,
    baseline_lufs: f64,
    has_baseline: bool,
    current_silence_ms: u32,
    recent_silence_drop_ms: u32,
    drop_age_ms: u32,
}

impl AudioTransitionDetector {
    pub fn new(cfg: TransitionDetectorConfig) -> Result<Self, ebur128::Error> {
        let ebu = EbuR128::new(1, cfg.sample_rate, Mode::M | Mode::S | Mode::LRA | Mode::I)?;
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(MEL_FFT_SIZE);
        let window = (0..MEL_FFT_SIZE)
            .map(|i| {
                let phase = (2.0 * PI * (i as f32)) / ((MEL_FFT_SIZE - 1) as f32);
                0.5 * (1.0 - phase.cos())
            })
            .collect();
        let mel_edges = build_mel_bin_edges(cfg.sample_rate, MEL_FFT_SIZE);
        Ok(Self {
            cfg,
            ebu,
            fft,
            window,
            mel_edges,
            prev_mel: [0.0; MEL_BANDS],
            has_prev_mel: false,
            baseline_lufs: -24.0,
            has_baseline: false,
            current_silence_ms: 0,
            recent_silence_drop_ms: 0,
            drop_age_ms: 0,
        })
    }

    pub fn with_defaults() -> Result<Self, ebur128::Error> {
        Self::new(TransitionDetectorConfig::default())
    }

    /// Processes a chunk of mono `f32` PCM samples (typically 100-500 ms) and returns
    /// instantaneous loudness, silence-drop, spectral-flux, and commercial transition score.
    pub fn process_chunk(&mut self, samples: &[f32]) -> FrameMetrics {
        if samples.is_empty() {
            return FrameMetrics::default();
        }
        let _ = self.ebu.add_frames_f32(samples);
        let short_term_lufs = self
            .ebu
            .loudness_shortterm()
            .ok()
            .filter(|v| v.is_finite())
            .unwrap_or(-70.0);
        let lra_lu = self
            .ebu
            .loudness_range()
            .ok()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);

        let chunk_ms = (((samples.len() as u64) * 1000) / u64::from(self.cfg.sample_rate.max(1)))
            .max(1) as u32;

        // Track RMS & 150-400 ms silence-drop transitions using 20 ms subframes so short drops
        // inside a larger chunk (e.g. 250 ms or 500 ms) are captured accurately.
        let sub_len = ((self.cfg.sample_rate as usize) / 50).max(1); // 20 ms
        let mut last_rms_db = -90.0_f64;
        for sub in samples.chunks(sub_len) {
            let sub_ms = (((sub.len() as u64) * 1000) / u64::from(self.cfg.sample_rate.max(1)))
                .max(1) as u32;
            let rms = (sub
                .iter()
                .map(|s| f64::from(*s) * f64::from(*s))
                .sum::<f64>()
                / (sub.len() as f64))
                .sqrt();
            let rms_db = if rms > 1e-9 {
                20.0 * rms.log10()
            } else {
                -90.0
            };
            last_rms_db = rms_db;

            if rms_db <= self.cfg.silence_threshold_db {
                self.current_silence_ms = self.current_silence_ms.saturating_add(sub_ms);
            } else {
                if self.current_silence_ms >= self.cfg.min_silence_drop_ms
                    && self.current_silence_ms <= self.cfg.max_silence_drop_ms
                {
                    self.recent_silence_drop_ms = self.current_silence_ms;
                    self.drop_age_ms = 0;
                }
                self.current_silence_ms = 0;
            }
        }

        if self.recent_silence_drop_ms > 0 {
            self.drop_age_ms = self.drop_age_ms.saturating_add(chunk_ms);
            if self.drop_age_ms > self.cfg.silence_drop_memory_ms {
                self.recent_silence_drop_ms = 0;
                self.drop_age_ms = 0;
            }
        }

        // Compute 16-band Mel-spaced spectral flux across the chunk.
        let spectral_flux = self.compute_mel_spectral_flux(samples);

        // Use 400 ms momentary loudness alongside 3 s short-term loudness so baseline converges
        // immediately on startup (no 3 s zero-padding dip) and program return responds in <1 s.
        let momentary_lufs = self
            .ebu
            .loudness_momentary()
            .ok()
            .filter(|v| v.is_finite())
            .unwrap_or(short_term_lufs);
        let active_lufs = if short_term_lufs > -55.0 {
            short_term_lufs.min(momentary_lufs + 1.5)
        } else {
            momentary_lufs
        };

        // Update rolling program loudness baseline whenever audio is active.
        // Converges quickly when at/below baseline and very slowly during sustained louder segments.
        if momentary_lufs > -45.0 {
            if !self.has_baseline {
                self.baseline_lufs = momentary_lufs;
                self.has_baseline = true;
            } else if active_lufs <= self.baseline_lufs + self.cfg.loudness_jump_threshold_db {
                self.baseline_lufs = self.baseline_lufs * 0.90 + active_lufs * 0.10;
            }
        }

        let loudness_jump_db = if self.has_baseline && active_lufs > -55.0 {
            (active_lufs - self.baseline_lufs).max(0.0)
        } else {
            0.0
        };

        // Composite commercial transition score (0.0..=1.0):
        // - Silence-drop cue (150-400 ms digital black): +0.35 (decays smoothly over memory window)
        // - Loudness jump (compressed ad hotter than program baseline): up to +0.40
        // - Compressed dynamic range / hot RMS + elevated Mel spectral flux: up to +0.25
        let silence_cue = if self.recent_silence_drop_ms > 0 {
            let decay = 1.0
                - (f64::from(self.drop_age_ms) / f64::from(self.cfg.silence_drop_memory_ms.max(1)))
                    .clamp(0.0, 1.0);
            0.38 * (0.4 + 0.6 * decay)
        } else {
            0.0
        };
        let loudness_cue = ((loudness_jump_db - 1.0) / 5.0).clamp(0.0, 1.0) * 0.42;
        let flux_cue = (spectral_flux / 0.85).clamp(0.0, 1.0) * 0.25;
        let compression_cue = if short_term_lufs > -16.0 && lra_lu < 4.5 && last_rms_db > -22.0 {
            0.12
        } else {
            0.0
        };

        let commercial_score =
            (silence_cue + loudness_cue + flux_cue + compression_cue).clamp(0.0, 1.0);

        FrameMetrics {
            short_term_lufs,
            lra_lu,
            rms_db: last_rms_db,
            silence_ms: self.current_silence_ms,
            recent_silence_drop_ms: self.recent_silence_drop_ms,
            spectral_flux,
            loudness_jump_db,
            commercial_score,
        }
    }

    fn compute_mel_spectral_flux(&mut self, samples: &[f32]) -> f64 {
        if samples.len() < MEL_FFT_SIZE {
            return 0.0;
        }
        let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); MEL_FFT_SIZE];
        let mut mags = [0.0_f32; MEL_FFT_SIZE / 2];
        let mut flux_sum = 0.0_f64;
        let mut frames = 0usize;

        let mut offset = 0usize;
        while offset + MEL_FFT_SIZE <= samples.len() {
            for i in 0..MEL_FFT_SIZE {
                buf[i] = Complex::new(samples[offset + i] * self.window[i], 0.0);
            }
            self.fft.process(&mut buf);
            for (i, c) in buf.iter().take(MEL_FFT_SIZE / 2).enumerate() {
                mags[i] = c.norm();
            }

            let mut mel = [0.0_f32; MEL_BANDS];
            let mut total_energy = 0.0_f32;
            for (b, slot) in mel.iter_mut().enumerate().take(MEL_BANDS) {
                let lo = self.mel_edges[b];
                let hi = self.mel_edges[b + 1].max(lo + 1).min(MEL_FFT_SIZE / 2);
                let energy: f32 = mags[lo..hi].iter().map(|m| m * m).sum();
                let val = (1.0 + energy).ln();
                *slot = val;
                total_energy += val;
            }
            if total_energy > 1e-4 {
                for v in &mut mel {
                    *v /= total_energy;
                }
            }

            if self.has_prev_mel {
                let diff: f32 = mel
                    .iter()
                    .zip(self.prev_mel.iter())
                    .map(|(cur, prev)| (cur - prev).max(0.0))
                    .sum();
                flux_sum += f64::from(diff);
                frames += 1;
            }
            self.prev_mel = mel;
            self.has_prev_mel = true;
            offset += MEL_FFT_SIZE / 2;
        }

        if frames == 0 {
            0.0
        } else {
            flux_sum / (frames as f64)
        }
    }
}

fn hz_to_mel(hz: f64) -> f64 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

fn mel_to_hz(mel: f64) -> f64 {
    700.0 * (10.0_f64.powf(mel / 2595.0) - 1.0)
}

fn build_mel_bin_edges(sample_rate: u32, fft_size: usize) -> [usize; MEL_BANDS + 1] {
    let min_mel = hz_to_mel(120.0);
    let max_mel = hz_to_mel(f64::from(sample_rate) * 0.45);
    let mut edges = [0usize; MEL_BANDS + 1];
    for (i, slot) in edges.iter_mut().enumerate() {
        let frac = (i as f64) / (MEL_BANDS as f64);
        let hz = mel_to_hz(min_mel + frac * (max_mel - min_mel));
        let bin = ((hz * (fft_size as f64)) / f64::from(sample_rate)).round() as usize;
        *slot = bin.clamp(1, (fft_size / 2) - 1);
    }
    edges
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine_wave(sample_rate: u32, secs: f32, freq: f32, amp: f32) -> Vec<f32> {
        let n = (sample_rate as f32 * secs) as usize;
        (0..n)
            .map(|i| amp * (2.0 * PI * freq * (i as f32) / (sample_rate as f32)).sin())
            .collect()
    }

    #[test]
    fn detects_silence_drop_and_loudness_jump_into_commercial() {
        let det_res = AudioTransitionDetector::with_defaults();
        assert!(det_res.is_ok());
        let Ok(mut det) = det_res else {
            return;
        };

        // 4 seconds of calm program baseline (~-25 dBFS)
        let mut baseline_metrics = FrameMetrics::default();
        for _ in 0..8 {
            let chunk = sine_wave(16_000, 0.5, 320.0, 0.06);
            baseline_metrics = det.process_chunk(&chunk);
        }
        assert!(
            baseline_metrics.commercial_score < 0.35,
            "baseline program score too high: {}",
            baseline_metrics.commercial_score
        );

        // 240 ms digital silence drop followed by loud, spectrally shifted commercial audio
        let mut transition = vec![0.0_f32; (16_000.0 * 0.24) as usize];
        transition.extend_from_slice(&sine_wave(16_000, 0.5, 1950.0, 0.45));
        let m1 = det.process_chunk(&transition);
        let mut peak_score = m1.commercial_score;
        for step in 0..6 {
            let freq = if step % 2 == 0 { 2400.0 } else { 880.0 };
            let m = det.process_chunk(&sine_wave(16_000, 0.5, freq, 0.48));
            peak_score = peak_score.max(m.commercial_score);
        }

        assert!(
            m1.recent_silence_drop_ms >= 140 && m1.recent_silence_drop_ms <= 450,
            "expected silence drop capture, got {} ms",
            m1.recent_silence_drop_ms
        );
        assert!(
            peak_score >= 0.65,
            "expected elevated commercial transition score, got {peak_score:.3}"
        );
    }
}
