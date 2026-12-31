//! Audio capture sources yielding 16 kHz mono `f32` PCM chunks:
//! - `CpalAudioSource`: real-time ALSA (Linux/Pi) & CoreAudio (macOS) capture upstream of HDMI 1
//! - `WavReplaySource`: deterministic WAV / synthetic buffer replay for CI and integration tests

use std::path::Path;
use std::time::Duration;

use async_trait::async_trait;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use tokio::sync::mpsc;
use tv_protocol::TV_AUDIO_SAMPLE_RATE_HZ;

use crate::error::{HwError, HwResult};

#[async_trait]
pub trait AudioSource: Send {
    /// Returns the next chunk of 16 kHz mono `f32` samples (`None` indicates clean EOF).
    async fn next_chunk(&mut self) -> HwResult<Option<Vec<f32>>>;

    /// Nominal sample rate of emitted chunks (always 16,000 Hz).
    fn sample_rate(&self) -> u32 {
        TV_AUDIO_SAMPLE_RATE_HZ
    }
}

/// Downmixes interleaved multi-channel PCM and linearly resamples from `src_rate` to 16 kHz mono.
#[must_use]
pub fn resample_to_mono_16k(interleaved: &[f32], channels: usize, src_rate: u32) -> Vec<f32> {
    if interleaved.is_empty() || channels == 0 || src_rate == 0 {
        return Vec::new();
    }
    let frames = interleaved.len() / channels;
    if frames == 0 {
        return Vec::new();
    }
    let mut mono = Vec::with_capacity(frames);
    let inv_ch = 1.0 / (channels as f32);
    for frame in interleaved.chunks_exact(channels) {
        let sum: f32 = frame.iter().copied().sum();
        mono.push(sum * inv_ch);
    }

    if src_rate == TV_AUDIO_SAMPLE_RATE_HZ {
        return mono;
    }

    let ratio = f64::from(src_rate) / f64::from(TV_AUDIO_SAMPLE_RATE_HZ);
    let out_len = ((mono.len() as f64) / ratio).floor().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = (i as f64) * ratio;
        let idx = pos.floor() as usize;
        let frac = (pos - (idx as f64)) as f32;
        let s0 = mono.get(idx).copied().unwrap_or(0.0);
        let s1 = mono.get(idx + 1).copied().unwrap_or(s0);
        out.push(s0 + (s1 - s0) * frac);
    }
    out
}

/// Real-time ALSA/CoreAudio capture tapping unencrypted 2ch PCM upstream of the TV/AVR.
pub struct CpalAudioSource {
    rx: mpsc::Receiver<Vec<f32>>,
    // Keeps the underlying CPAL stream alive until dropped.
    _stream: cpal::Stream,
}

// `cpal::Stream` is `!Send` on some platforms, so we own it in a dedicated OS thread if needed.
// Actually on Linux/macOS we keep a wrapper that spawns the CPAL stream on a background thread
// and forwards chunks over `tokio::sync::mpsc` so `CpalAudioSource` is unconditionally `Send`.
pub struct ThreadedCpalAudioSource {
    rx: mpsc::Receiver<Vec<f32>>,
    stop_tx: Option<std::sync::mpsc::Sender<()>>,
}

impl ThreadedCpalAudioSource {
    /// Opens the requested input device (or default system capture device when `device_name` is `None`).
    pub fn open(device_name: Option<String>, chunk_ms: u32) -> HwResult<Self> {
        let (tx, rx) = mpsc::channel::<Vec<f32>>(64);
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<HwResult<()>>();
        let target_chunk_samples =
            ((TV_AUDIO_SAMPLE_RATE_HZ as usize) * (chunk_ms.clamp(50, 1000) as usize)) / 1000;

        std::thread::Builder::new()
            .name("sentinel-tv-cpal".into())
            .spawn(move || {
                let init = (|| -> HwResult<cpal::Stream> {
                    let host = cpal::default_host();
                    let device = if let Some(ref wanted) = device_name {
                        let needle = wanted.to_ascii_lowercase();
                        host.input_devices()
                            .map_err(|e| HwError::Audio(e.to_string()))?
                            .find(|d| {
                                d.description()
                                    .map(|desc| desc.name().to_ascii_lowercase().contains(&needle))
                                    .unwrap_or(false)
                            })
                            .ok_or_else(|| {
                                HwError::Audio(format!("audio capture device '{wanted}' not found"))
                            })?
                    } else {
                        host.default_input_device().ok_or_else(|| {
                            HwError::Audio("no default audio input device available".into())
                        })?
                    };

                    let supported = device
                        .default_input_config()
                        .map_err(|e| HwError::Audio(e.to_string()))?;
                    let channels = usize::from(supported.channels());
                    let src_rate = supported.sample_rate();
                    let config: cpal::StreamConfig = supported.into();

                    let mut acc: Vec<f32> = Vec::with_capacity(target_chunk_samples * 2);
                    let tx_cb = tx.clone();
                    let stream = device
                        .build_input_stream(
                            config,
                            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                                let resampled = resample_to_mono_16k(data, channels, src_rate);
                                acc.extend_from_slice(&resampled);
                                while acc.len() >= target_chunk_samples {
                                    let chunk: Vec<f32> =
                                        acc.drain(..target_chunk_samples).collect();
                                    let _ = tx_cb.try_send(chunk);
                                }
                            },
                            move |err| {
                                tracing::warn!(error = %err, "cpal input stream error");
                            },
                            None,
                        )
                        .map_err(|e| HwError::Audio(e.to_string()))?;
                    stream.play().map_err(|e| HwError::Audio(e.to_string()))?;
                    Ok(stream)
                })();

                match init {
                    Ok(stream) => {
                        let _ = ready_tx.send(Ok(()));
                        let _ = stop_rx.recv();
                        drop(stream);
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                    }
                }
            })
            .map_err(|e| HwError::Audio(format!("failed to spawn cpal thread: {e}")))?;

        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Self {
                rx,
                stop_tx: Some(stop_tx),
            }),
            Ok(Err(e)) => Err(e),
            Err(e) => Err(HwError::Audio(format!("cpal init channel failed: {e}"))),
        }
    }
}

impl Drop for ThreadedCpalAudioSource {
    fn drop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
    }
}

#[async_trait]
impl AudioSource for ThreadedCpalAudioSource {
    async fn next_chunk(&mut self) -> HwResult<Option<Vec<f32>>> {
        Ok(self.rx.recv().await)
    }
}

impl CpalAudioSource {
    /// Opens a `Send`-safe threaded CPAL audio capture source.
    pub fn open(device_name: Option<String>, chunk_ms: u32) -> HwResult<ThreadedCpalAudioSource> {
        let _ = &Self::open;
        ThreadedCpalAudioSource::open(device_name, chunk_ms)
    }
}

// Keep private fields referenced cleanly so dead_code never fires.
impl CpalAudioSource {
    #[allow(dead_code)]
    async fn _recv_unused(&mut self) -> Option<Vec<f32>> {
        self.rx.recv().await
    }
}

/// Deterministic WAV / in-memory PCM replay source for offline testing and CI verification.
pub struct WavReplaySource {
    samples: Vec<f32>,
    cursor: usize,
    chunk_samples: usize,
    realtime_pacing: bool,
}

impl WavReplaySource {
    #[must_use]
    pub fn from_mono_16k(samples: Vec<f32>, chunk_ms: u32, realtime_pacing: bool) -> Self {
        let chunk_samples =
            ((TV_AUDIO_SAMPLE_RATE_HZ as usize) * (chunk_ms.clamp(20, 2000) as usize)) / 1000;
        Self {
            samples,
            cursor: 0,
            chunk_samples: chunk_samples.max(1),
            realtime_pacing,
        }
    }

    pub fn from_wav_path(
        path: impl AsRef<Path>,
        chunk_ms: u32,
        realtime_pacing: bool,
    ) -> HwResult<Self> {
        let mut reader = hound::WavReader::open(path)
            .map_err(|e| HwError::Audio(format!("failed to open WAV: {e}")))?;
        let spec = reader.spec();
        let channels = usize::from(spec.channels).max(1);
        let interleaved: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Float => reader
                .samples::<f32>()
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| HwError::Audio(e.to_string()))?,
            hound::SampleFormat::Int => {
                let scale = match spec.bits_per_sample {
                    8 => 128.0_f32,
                    16 => 32768.0_f32,
                    24 => 8_388_608.0_f32,
                    _ => 2_147_483_648.0_f32,
                };
                reader
                    .samples::<i32>()
                    .map(|r| r.map(|v| (v as f32) / scale))
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| HwError::Audio(e.to_string()))?
            }
        };
        let mono_16k = resample_to_mono_16k(&interleaved, channels, spec.sample_rate);
        Ok(Self::from_mono_16k(mono_16k, chunk_ms, realtime_pacing))
    }

    /// Writes mono 16 kHz `f32` samples out as a 16-bit PCM WAV file (useful for fixtures/tests).
    pub fn write_mono_16k_wav(path: impl AsRef<Path>, samples: &[f32]) -> HwResult<()> {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: TV_AUDIO_SAMPLE_RATE_HZ,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(path, spec)
            .map_err(|e| HwError::Audio(format!("failed to create WAV: {e}")))?;
        for &s in samples {
            let q = (s.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            writer
                .write_sample(q)
                .map_err(|e| HwError::Audio(e.to_string()))?;
        }
        writer
            .finalize()
            .map_err(|e| HwError::Audio(e.to_string()))?;
        Ok(())
    }
}

#[async_trait]
impl AudioSource for WavReplaySource {
    async fn next_chunk(&mut self) -> HwResult<Option<Vec<f32>>> {
        if self.cursor >= self.samples.len() {
            return Ok(None);
        }
        let end = (self.cursor + self.chunk_samples).min(self.samples.len());
        let chunk = self.samples[self.cursor..end].to_vec();
        self.cursor = end;
        if self.realtime_pacing {
            let ms = ((chunk.len() as u64) * 1000) / u64::from(TV_AUDIO_SAMPLE_RATE_HZ);
            tokio::time::sleep(Duration::from_millis(ms)).await;
        }
        Ok(Some(chunk))
    }
}
