//! Pure-Rust spectral-peak constellation audio fingerprinter (`rustfft`).
//!
//! Designed for `<1.5s` commercial recognition across TVs with invariance to linear gain shifts
//! and resilience against additive broadcast/ADC noise.

use std::collections::{HashMap, HashSet};
use std::f32::consts::PI;
use std::sync::Arc;

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use tv_protocol::{AdFingerprintRecord, FingerprintDelta};

const FFT_SIZE: usize = 512;
const HOP_SIZE: usize = 256;

/// 5 logarithmically spaced frequency bands inside 0..256 bins at 16 kHz (31.25 Hz/bin).
const PEAK_BANDS: [(usize, usize); 5] = [
    (6, 16),    // ~188 - 500 Hz
    (16, 32),   // ~500 - 1000 Hz
    (32, 64),   // ~1000 - 2000 Hz
    (64, 128),  // ~2000 - 4000 Hz
    (128, 224), // ~4000 - 7000 Hz
];

#[derive(Debug, Clone)]
pub struct ConstellationConfig {
    /// Minimum peak-to-band-mean ratio required to emit a spectral landmark.
    pub peak_ratio_threshold: f32,
    /// Minimum time delta (in hops, 16 ms each) between anchor and target peak.
    pub min_dt_hops: u32,
    /// Maximum time delta (in hops) between anchor and target peak.
    pub max_dt_hops: u32,
    /// Fanout limit per anchor peak to bound hash volume.
    pub fanout: usize,
    /// Frequency bin quantization step (2 bins = 62.5 Hz tolerance for jitter).
    pub freq_quant_shift: u32,
    /// Minimum aligned hash votes to declare an exact ad fingerprint match.
    pub min_match_votes: usize,
    /// Maximum number of stored fingerprints before LRU eviction.
    pub max_fingerprints: usize,
}

impl Default for ConstellationConfig {
    fn default() -> Self {
        Self {
            peak_ratio_threshold: 2.2,
            min_dt_hops: 2,
            max_dt_hops: 42,
            fanout: 4,
            freq_quant_shift: 1,
            min_match_votes: 10,
            max_fingerprints: 512,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FingerprintMatch {
    pub fingerprint_id: String,
    pub label: String,
    pub aligned_votes: usize,
    pub total_query_hashes: usize,
    pub confidence: f64,
}

pub struct ConstellationFingerprinter {
    cfg: ConstellationConfig,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
}

impl ConstellationFingerprinter {
    #[must_use]
    pub fn new(cfg: ConstellationConfig) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let window = (0..FFT_SIZE)
            .map(|i| {
                let phase = (2.0 * PI * (i as f32)) / ((FFT_SIZE - 1) as f32);
                0.5 * (1.0 - phase.cos())
            })
            .collect();
        Self { cfg, fft, window }
    }

    #[must_use]
    pub fn with_defaults() -> Self {
        Self::new(ConstellationConfig::default())
    }

    /// Extracts packed `(f1_q, f2_q, dt_q)` constellation hashes along with anchor frame indices.
    #[must_use]
    pub fn extract_timed_hashes(&self, samples: &[f32]) -> Vec<(u64, u32)> {
        if samples.len() < FFT_SIZE {
            return Vec::new();
        }
        let mut peaks: Vec<(u32, u16)> = Vec::new();
        let mut buffer = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];
        let mut mags = [0.0_f32; FFT_SIZE / 2];

        let mut frame_idx: u32 = 0;
        let mut offset = 0usize;
        while offset + FFT_SIZE <= samples.len() {
            let frame = &samples[offset..offset + FFT_SIZE];
            // Normalize frame energy so gain shifts (+/- 12 dB) do not affect peak detection.
            let rms = (frame.iter().map(|s| s * s).sum::<f32>() / (FFT_SIZE as f32)).sqrt();
            if rms > 1e-4 {
                let inv_rms = 1.0 / rms;
                for i in 0..FFT_SIZE {
                    buffer[i] = Complex::new(frame[i] * inv_rms * self.window[i], 0.0);
                }
                self.fft.process(&mut buffer);
                for (bin, c) in buffer.iter().take(FFT_SIZE / 2).enumerate() {
                    mags[bin] = c.norm();
                }

                for (lo, hi) in PEAK_BANDS {
                    let mut best_bin = lo;
                    let mut best_val = 0.0_f32;
                    let mut sum = 0.0_f32;
                    for (bin, &val) in mags.iter().enumerate().take(hi).skip(lo) {
                        sum += val;
                        if val > best_val {
                            best_val = val;
                            best_bin = bin;
                        }
                    }
                    let mean = sum / ((hi - lo) as f32);
                    let is_local_max = best_bin > lo
                        && best_bin + 1 < hi
                        && best_val >= mags[best_bin - 1]
                        && best_val >= mags[best_bin + 1];
                    if is_local_max
                        && mean > 1e-5
                        && (best_val / mean) >= self.cfg.peak_ratio_threshold
                    {
                        peaks.push((frame_idx, best_bin as u16));
                    }
                }
            }
            frame_idx = frame_idx.saturating_add(1);
            offset += HOP_SIZE;
        }

        let mut out = Vec::with_capacity(peaks.len().saturating_mul(self.cfg.fanout));
        for (i, &(t1, f1)) in peaks.iter().enumerate() {
            let mut paired = 0usize;
            for &(t2, f2) in peaks.iter().skip(i + 1) {
                let dt = t2.saturating_sub(t1);
                if dt < self.cfg.min_dt_hops {
                    continue;
                }
                if dt > self.cfg.max_dt_hops {
                    break;
                }
                let hash = pack_hash(f1, f2, dt, self.cfg.freq_quant_shift);
                out.push((hash, t1));
                paired += 1;
                if paired >= self.cfg.fanout {
                    break;
                }
            }
        }
        out
    }

    /// Extracts deduplicated constellation hashes suitable for compact persistence & sync.
    #[must_use]
    pub fn extract_hashes(&self, samples: &[f32]) -> Vec<u64> {
        let timed = self.extract_timed_hashes(samples);
        let mut seen = HashSet::with_capacity(timed.len());
        let mut out = Vec::with_capacity(timed.len());
        for (h, _) in timed {
            if seen.insert(h) {
                out.push(h);
            }
        }
        out
    }
}

#[must_use]
fn pack_hash(f1: u16, f2: u16, dt: u32, quant_shift: u32) -> u64 {
    let f1_q = u64::from(f1 >> quant_shift) & 0x3FF;
    let f2_q = u64::from(f2 >> quant_shift) & 0x3FF;
    let dt_q = u64::from(dt >> 1) & 0x3FF;
    (f1_q << 20) | (f2_q << 10) | dt_q
}

#[derive(Debug, Clone)]
struct StoredEntry {
    record: AdFingerprintRecord,
    last_touch_seq: u64,
}

/// In-memory inverted-index ad fingerprint store supporting cross-TV delta sync and LRU eviction.
#[derive(Debug, Clone)]
pub struct FingerprintStore {
    cfg: ConstellationConfig,
    entries: HashMap<String, StoredEntry>,
    index: HashMap<u64, Vec<String>>,
    revision: u64,
    touch_seq: u64,
}

impl Default for FingerprintStore {
    fn default() -> Self {
        Self::new(ConstellationConfig::default())
    }
}

impl FingerprintStore {
    #[must_use]
    pub fn new(cfg: ConstellationConfig) -> Self {
        Self {
            cfg,
            entries: HashMap::new(),
            index: HashMap::new(),
            revision: 0,
            touch_seq: 0,
        }
    }

    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn upsert(&mut self, record: AdFingerprintRecord) {
        self.remove(&record.id);
        self.touch_seq = self.touch_seq.saturating_add(1);
        for &h in &record.hashes {
            self.index.entry(h).or_default().push(record.id.clone());
        }
        self.entries.insert(
            record.id.clone(),
            StoredEntry {
                record,
                last_touch_seq: self.touch_seq,
            },
        );
        self.enforce_lru_cap();
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let Some(existing) = self.entries.remove(id) else {
            return false;
        };
        for &h in &existing.record.hashes {
            if let Some(bucket) = self.index.get_mut(&h) {
                bucket.retain(|item| item != id);
                if bucket.is_empty() {
                    self.index.remove(&h);
                }
            }
        }
        true
    }

    pub fn apply_delta(&mut self, delta: &FingerprintDelta) {
        for id in &delta.remove_ids {
            self.remove(id);
        }
        for rec in &delta.upsert {
            self.upsert(rec.clone());
        }
        if delta.revision > self.revision {
            self.revision = delta.revision;
        }
    }

    /// Matches extracted query hashes against the inverted index and returns the best hit
    /// exceeding `min_match_votes`.
    #[must_use]
    pub fn match_hashes(&self, query_hashes: &[u64]) -> Option<FingerprintMatch> {
        if query_hashes.is_empty() || self.entries.is_empty() {
            return None;
        }
        let mut unique_query = HashSet::with_capacity(query_hashes.len());
        let mut votes: HashMap<&str, usize> = HashMap::new();
        for &h in query_hashes {
            if !unique_query.insert(h) {
                continue;
            }
            if let Some(ids) = self.index.get(&h) {
                for id in ids {
                    *votes.entry(id.as_str()).or_insert(0) += 1;
                }
            }
        }

        let (best_id, best_votes) = votes.into_iter().max_by_key(|(_, count)| *count)?;
        if best_votes < self.cfg.min_match_votes {
            return None;
        }
        let entry = self.entries.get(best_id)?;
        let denom = unique_query.len().min(entry.record.hashes.len()).max(1);
        let confidence = ((best_votes as f64) / (denom as f64)).clamp(0.0, 1.0);
        Some(FingerprintMatch {
            fingerprint_id: entry.record.id.clone(),
            label: entry.record.label.clone(),
            aligned_votes: best_votes,
            total_query_hashes: unique_query.len(),
            confidence,
        })
    }

    fn enforce_lru_cap(&mut self) {
        while self.entries.len() > self.cfg.max_fingerprints {
            let oldest_id = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.last_touch_seq)
                .map(|(k, _)| k.clone());
            if let Some(id) = oldest_id {
                self.remove(&id);
            } else {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn synth_jingle(sample_rate: u32, secs: f32, gain: f32, noise_amp: f32) -> Vec<f32> {
        let total = (sample_rate as f32 * secs) as usize;
        let mut out = Vec::with_capacity(total);
        let mut lcg: u64 = 0x5EED_1234_ABCD_9876;
        for i in 0..total {
            let t = (i as f32) / (sample_rate as f32);
            // Multi-tone commercial jingle with step frequency changes every 0.4s
            let seg = ((t / 0.4) as usize) % 4;
            let (f1, f2, f3) = match seg {
                0 => (440.0_f32, 1180.0_f32, 2640.0_f32),
                1 => (587.3_f32, 1480.0_f32, 3136.0_f32),
                2 => (659.2_f32, 1760.0_f32, 3520.0_f32),
                _ => (523.2_f32, 1318.5_f32, 2960.0_f32),
            };
            let sig = 0.4 * (2.0 * PI * f1 * t).sin()
                + 0.35 * (2.0 * PI * f2 * t).sin()
                + 0.25 * (2.0 * PI * f3 * t).sin();
            lcg = lcg.wrapping_mul(6364136223846793005).wrapping_add(1);
            let noise = ((((lcg >> 33) as f32) / (u32::MAX as f32)) * 2.0 - 1.0) * noise_amp;
            out.push((sig * gain + noise).clamp(-1.0, 1.0));
        }
        out
    }

    #[test]
    fn matches_commercial_under_gain_and_noise_jitter() {
        let fp = ConstellationFingerprinter::with_defaults();
        let ref_audio = synth_jingle(16_000, 3.0, 0.7, 0.0);
        let hashes = fp.extract_hashes(&ref_audio);
        assert!(
            hashes.len() >= 25,
            "expected rich constellation hashes, got {}",
            hashes.len()
        );

        let mut store = FingerprintStore::default();
        store.upsert(AdFingerprintRecord {
            id: "ad-001".into(),
            label: "Truck Commercial".into(),
            source_room: "living-room".into(),
            hashes,
            hit_count: 1,
            last_matched_at: None,
            created_at: Utc::now(),
        });

        // Query a 1.4s slice with -6 dB gain shift (0.35x) and additive broadband noise
        let noisy_query = synth_jingle(16_000, 1.4, 0.35, 0.05);
        let q_hashes = fp.extract_hashes(&noisy_query);
        let hit = store.match_hashes(&q_hashes);
        assert!(
            hit.is_some(),
            "expected fingerprint hit under gain/noise jitter"
        );
        if let Some(m) = hit {
            assert_eq!(m.fingerprint_id, "ad-001");
            assert!(m.aligned_votes >= 10);
        }

        // Unrelated low-frequency drone should NOT match
        let unrelated: Vec<f32> = (0..24_000)
            .map(|i| 0.4 * (2.0 * PI * 210.0 * (i as f32) / 16_000.0).sin())
            .collect();
        let unrelated_hashes = fp.extract_hashes(&unrelated);
        assert!(store.match_hashes(&unrelated_hashes).is_none());
    }

    #[test]
    fn applies_cross_tv_delta_and_enforces_lru() {
        let mut store = FingerprintStore::new(ConstellationConfig {
            max_fingerprints: 2,
            ..ConstellationConfig::default()
        });
        let now = Utc::now();
        let delta = FingerprintDelta {
            upsert: vec![
                AdFingerprintRecord {
                    id: "ad-1".into(),
                    label: "Ad 1".into(),
                    source_room: "room-a".into(),
                    hashes: vec![100, 200, 300],
                    hit_count: 1,
                    last_matched_at: None,
                    created_at: now,
                },
                AdFingerprintRecord {
                    id: "ad-2".into(),
                    label: "Ad 2".into(),
                    source_room: "room-b".into(),
                    hashes: vec![400, 500, 600],
                    hit_count: 1,
                    last_matched_at: None,
                    created_at: now,
                },
                AdFingerprintRecord {
                    id: "ad-3".into(),
                    label: "Ad 3".into(),
                    source_room: "room-b".into(),
                    hashes: vec![700, 800, 900],
                    hit_count: 1,
                    last_matched_at: None,
                    created_at: now,
                },
            ],
            remove_ids: Vec::new(),
            revision: 7,
        };
        store.apply_delta(&delta);
        assert_eq!(store.revision(), 7);
        assert_eq!(store.len(), 2, "LRU cap should evict oldest entry");
    }
}
