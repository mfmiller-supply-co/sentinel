//! Fixed-capacity rolling PCM ring buffer (16 kHz mono) so `"Mark Last 5s as Commercial"`
//! and rolling 8-10s inference windows work with zero steady-state allocations.

use tv_protocol::{DEFAULT_RING_BUFFER_SECS, TV_AUDIO_SAMPLE_RATE_HZ};

#[derive(Debug, Clone)]
pub struct PcmRingBuffer {
    sample_rate: u32,
    buf: Vec<f32>,
    write_pos: usize,
    filled: usize,
}

impl PcmRingBuffer {
    #[must_use]
    pub fn new(sample_rate: u32, capacity_secs: u32) -> Self {
        let cap = (sample_rate.max(1) as usize).saturating_mul(capacity_secs.max(1) as usize);
        Self {
            sample_rate: sample_rate.max(1),
            buf: vec![0.0; cap],
            write_pos: 0,
            filled: 0,
        }
    }

    #[must_use]
    pub fn default_15s() -> Self {
        Self::new(TV_AUDIO_SAMPLE_RATE_HZ, DEFAULT_RING_BUFFER_SECS)
    }

    #[must_use]
    pub const fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    #[must_use]
    pub fn capacity(&self) -> usize {
        self.buf.len()
    }

    #[must_use]
    pub const fn len(&self) -> usize {
        self.filled
    }

    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.filled == 0
    }

    pub fn clear(&mut self) {
        self.buf.fill(0.0);
        self.write_pos = 0;
        self.filled = 0;
    }

    pub fn push_samples(&mut self, samples: &[f32]) {
        let cap = self.buf.len();
        if cap == 0 || samples.is_empty() {
            return;
        }
        // If incoming slice exceeds capacity, retain only the trailing `cap` samples.
        let slice = if samples.len() >= cap {
            &samples[samples.len() - cap..]
        } else {
            samples
        };
        let first_part = (cap - self.write_pos).min(slice.len());
        self.buf[self.write_pos..self.write_pos + first_part].copy_from_slice(&slice[..first_part]);
        let remaining = slice.len() - first_part;
        if remaining > 0 {
            self.buf[..remaining].copy_from_slice(&slice[first_part..]);
            self.write_pos = remaining;
        } else {
            self.write_pos = (self.write_pos + first_part) % cap;
        }
        self.filled = (self.filled + slice.len()).min(cap);
    }

    /// Returns the most recent `seconds` of mono audio in chronological order.
    #[must_use]
    pub fn latest_seconds(&self, seconds: f32) -> Vec<f32> {
        if self.filled == 0 || seconds <= 0.0 {
            return Vec::new();
        }
        let wanted = ((self.sample_rate as f32) * seconds).round() as usize;
        let count = wanted.min(self.filled);
        let cap = self.buf.len();
        let start = (self.write_pos + cap - count) % cap;
        let mut out = Vec::with_capacity(count);
        let first = (cap - start).min(count);
        out.extend_from_slice(&self.buf[start..start + first]);
        if count > first {
            out.extend_from_slice(&self.buf[..count - first]);
        }
        out
    }

    /// Encodes the latest `seconds` as signed 16-bit little-endian PCM bytes for LAN inference.
    #[must_use]
    pub fn latest_s16le_bytes(&self, seconds: f32) -> Vec<u8> {
        let samples = self.latest_seconds(seconds);
        let mut out = Vec::with_capacity(samples.len() * 2);
        for s in samples {
            let clamped = s.clamp(-1.0, 1.0);
            let q = (clamped * 32767.0).round() as i16;
            out.extend_from_slice(&q.to_le_bytes());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_preserves_order_across_wraparound() {
        let mut rb = PcmRingBuffer::new(10, 1); // 10 samples capacity
        rb.push_samples(&[0.0, 1.0, 2.0, 3.0, 4.0, 5.0]);
        rb.push_samples(&[6.0, 7.0, 8.0, 9.0, 10.0, 11.0]);
        assert_eq!(rb.len(), 10);
        let latest = rb.latest_seconds(0.5); // 5 samples
        assert_eq!(latest, vec![7.0, 8.0, 9.0, 10.0, 11.0]);
        let all = rb.latest_seconds(2.0); // clamped to 10
        assert_eq!(
            all,
            vec![2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0]
        );
    }

    #[test]
    fn ring_buffer_encodes_s16le() {
        let mut rb = PcmRingBuffer::new(4, 1);
        rb.push_samples(&[0.0, 1.0, -1.0, 0.5]);
        let bytes = rb.latest_s16le_bytes(1.0);
        assert_eq!(bytes.len(), 8);
        assert_eq!(i16::from_le_bytes([bytes[0], bytes[1]]), 0);
        assert_eq!(i16::from_le_bytes([bytes[2], bytes[3]]), 32767);
        assert_eq!(i16::from_le_bytes([bytes[4], bytes[5]]), -32767);
    }
}
