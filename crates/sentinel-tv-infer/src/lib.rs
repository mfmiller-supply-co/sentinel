//! Pure-Rust LAN inference microservice (`sentinel-tv-infer`) for `sentinel-tv`.
//! Zero audio ever leaves the LAN. Supports a deterministic mock backend for CI/tests
//! and optional `--features whisper` (`whisper-rs`) / `--features onnx` (`ort`) backends.

pub mod analyzer;

use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine as _;
use serde::Deserialize;
use tokio::sync::Semaphore;
use tv_protocol::{
    InferHealthResponse, TV_AUDIO_SAMPLE_RATE_HZ, TranscribeRequest, TranscribeResponse,
};

use crate::analyzer::analyze_transcript;

#[derive(Debug, Clone)]
pub struct InferConfig {
    pub model_path: Option<PathBuf>,
    pub max_concurrency: usize,
    pub threads_per_job: usize,
}

impl Default for InferConfig {
    fn default() -> Self {
        Self {
            model_path: None,
            max_concurrency: 4,
            threads_per_job: 4,
        }
    }
}

pub trait SpeechBackend: Send + Sync {
    fn backend_name(&self) -> &'static str;
    fn transcribe_f32(
        &self,
        samples_16k: &[f32],
        mock_override: Option<&str>,
    ) -> Result<String, String>;
}

/// Deterministic mock speech backend for CI, unit tests, and non-Whisper builds.
#[derive(Debug, Default)]
pub struct MockSpeechBackend;

impl SpeechBackend for MockSpeechBackend {
    fn backend_name(&self) -> &'static str {
        "deterministic_mock"
    }

    fn transcribe_f32(
        &self,
        samples_16k: &[f32],
        mock_override: Option<&str>,
    ) -> Result<String, String> {
        if let Some(text) = mock_override.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(text.to_string());
        }
        if samples_16k.is_empty() {
            return Ok(String::new());
        }
        let rms =
            (samples_16k.iter().map(|s| s * s).sum::<f32>() / (samples_16k.len() as f32)).sqrt();
        if rms < 0.004 {
            return Ok(String::new());
        }
        Ok(format!(
            "local audio window {:.1}s rms {:.3}",
            (samples_16k.len() as f32) / (TV_AUDIO_SAMPLE_RATE_HZ as f32),
            rms
        ))
    }
}

#[cfg(feature = "whisper")]
pub struct WhisperSpeechBackend {
    ctx: whisper_rs::WhisperContext,
    threads: i32,
}

#[cfg(feature = "whisper")]
impl WhisperSpeechBackend {
    pub fn load(model_path: &std::path::Path, threads: usize) -> Result<Self, String> {
        let path_str = model_path
            .to_str()
            .ok_or_else(|| "invalid UTF-8 model path".to_string())?;
        let ctx = whisper_rs::WhisperContext::new_with_params(
            path_str,
            whisper_rs::WhisperContextParameters::default(),
        )
        .map_err(|e| format!("failed to load whisper model: {e}"))?;
        Ok(Self {
            ctx,
            threads: (threads.clamp(1, 32)) as i32,
        })
    }
}

#[cfg(feature = "whisper")]
impl SpeechBackend for WhisperSpeechBackend {
    fn backend_name(&self) -> &'static str {
        "whisper_rs"
    }

    fn transcribe_f32(
        &self,
        samples_16k: &[f32],
        _mock_override: Option<&str>,
    ) -> Result<String, String> {
        let mut state = self
            .ctx
            .create_state()
            .map_err(|e| format!("whisper state error: {e}"))?;
        let mut params =
            whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.threads);
        params.set_language(Some("en"));
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        state
            .full(params, samples_16k)
            .map_err(|e| format!("whisper inference failed: {e}"))?;
        let mut transcript = String::new();
        for seg in state.as_iter() {
            if let Ok(text) = seg.to_str() {
                if !transcript.is_empty() {
                    transcript.push(' ');
                }
                transcript.push_str(text.trim());
            }
        }
        Ok(transcript)
    }
}

#[derive(Clone)]
pub struct InferAppState {
    backend: Arc<dyn SpeechBackend>,
    semaphore: Arc<Semaphore>,
    max_concurrency: usize,
    active_jobs: Arc<AtomicUsize>,
}

impl InferAppState {
    #[must_use]
    pub fn new(backend: Arc<dyn SpeechBackend>, max_concurrency: usize) -> Self {
        let cap = max_concurrency.max(1);
        Self {
            backend,
            semaphore: Arc::new(Semaphore::new(cap)),
            max_concurrency: cap,
            active_jobs: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn from_config(cfg: &InferConfig) -> Result<Self, String> {
        #[cfg(feature = "whisper")]
        if let Some(ref model) = cfg.model_path {
            let backend = WhisperSpeechBackend::load(model, cfg.threads_per_job)?;
            return Ok(Self::new(Arc::new(backend), cfg.max_concurrency));
        }
        let _ = cfg.model_path.as_ref();
        Ok(Self::new(Arc::new(MockSpeechBackend), cfg.max_concurrency))
    }
}

pub fn build_router(state: InferAppState) -> Router {
    Router::new()
        .route("/health", get(handle_health))
        .route("/v1/transcribe", post(handle_transcribe))
        .with_state(state)
}

async fn handle_health(State(state): State<InferAppState>) -> Json<InferHealthResponse> {
    Json(InferHealthResponse {
        status: "ok".into(),
        backend: state.backend.backend_name().into(),
        max_concurrency: state.max_concurrency,
        active_jobs: state.active_jobs.load(Ordering::Relaxed),
    })
}

#[derive(Debug, Default, Deserialize)]
struct BinaryTranscribeQuery {
    #[serde(default)]
    room_slug: Option<String>,
    #[serde(default)]
    sample_rate: Option<u32>,
    #[serde(default)]
    mock_transcript: Option<String>,
}

async fn handle_transcribe(
    State(state): State<InferAppState>,
    headers: HeaderMap,
    Query(query): Query<BinaryTranscribeQuery>,
    body: Bytes,
) -> Result<Json<TranscribeResponse>, (StatusCode, String)> {
    let started = Instant::now();
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_ascii_lowercase();

    let (samples, mock_override) = if content_type.contains("application/json") {
        let req: TranscribeRequest = serde_json::from_slice(&body).map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                format!("invalid JSON payload: {e}"),
            )
        })?;
        let raw = base64::engine::general_purpose::STANDARD
            .decode(req.audio_base64.trim())
            .map_err(|e| {
                (
                    StatusCode::BAD_REQUEST,
                    format!("invalid base64 audio: {e}"),
                )
            })?;
        let pcm = decode_wav_or_s16le(&raw, req.sample_rate)?;
        (pcm, req.mock_transcript_override)
    } else {
        let _ = query.room_slug.as_deref();
        let sr = query.sample_rate.unwrap_or(TV_AUDIO_SAMPLE_RATE_HZ);
        let pcm = decode_wav_or_s16le(&body, sr)?;
        (pcm, query.mock_transcript)
    };

    let _permit = state.semaphore.clone().acquire_owned().await.map_err(|_| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "inference worker pool closed".into(),
        )
    })?;
    state.active_jobs.fetch_add(1, Ordering::Relaxed);
    let active_counter = state.active_jobs.clone();
    let backend = state.backend.clone();

    let res = tokio::task::spawn_blocking(move || {
        let out = backend.transcribe_f32(&samples, mock_override.as_deref());
        active_counter.fetch_sub(1, Ordering::Relaxed);
        out
    })
    .await
    .map_err(|e| {
        state.active_jobs.fetch_sub(1, Ordering::Relaxed);
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("worker join error: {e}"),
        )
    })?
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let analysis = analyze_transcript(&res);
    Ok(Json(TranscribeResponse {
        transcript: res,
        commercial_cues: analysis.commercial_cues,
        commercial_cue_score: analysis.commercial_cue_score,
        entities: analysis.entities,
        backend: state.backend.backend_name().into(),
        inference_ms: started.elapsed().as_millis() as u64,
    }))
}

fn decode_wav_or_s16le(bytes: &[u8], sample_rate: u32) -> Result<Vec<f32>, (StatusCode, String)> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        let mut reader = hound::WavReader::new(Cursor::new(bytes))
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("invalid WAV data: {e}")))?;
        let spec = reader.spec();
        let channels = usize::from(spec.channels).max(1);
        let interleaved: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Float => reader
                .samples::<f32>()
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?,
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
                    .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?
            }
        };
        return Ok(resample_simple(&interleaved, channels, spec.sample_rate));
    }

    // Raw mono s16le PCM
    if !bytes.len().is_multiple_of(2) {
        return Err((
            StatusCode::BAD_REQUEST,
            "raw s16le PCM byte length must be even".into(),
        ));
    }
    let mono: Vec<f32> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| f32::from(i16::from_le_bytes(*c)) / 32768.0)
        .collect();
    Ok(resample_simple(&mono, 1, sample_rate.max(1)))
}

fn resample_simple(interleaved: &[f32], channels: usize, src_rate: u32) -> Vec<f32> {
    let frames = interleaved.len() / channels.max(1);
    if frames == 0 {
        return Vec::new();
    }
    let inv_ch = 1.0 / (channels.max(1) as f32);
    let mono: Vec<f32> = interleaved
        .chunks_exact(channels.max(1))
        .map(|f| f.iter().copied().sum::<f32>() * inv_ch)
        .collect();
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt as _;

    #[tokio::test]
    async fn health_and_transcribe_endpoints_work() {
        let state = InferAppState::new(Arc::new(MockSpeechBackend), 2);
        let app = build_router(state);

        let health_req = Request::builder().uri("/health").body(Body::empty());
        assert!(health_req.is_ok());
        if let Ok(req) = health_req {
            let Ok(r) = app.clone().oneshot(req).await;
            assert_eq!(r.status(), StatusCode::OK);
        }

        let payload = TranscribeRequest {
            room_slug: "living-room".into(),
            sample_rate: TV_AUDIO_SAMPLE_RATE_HZ,
            audio_base64: base64::engine::general_purpose::STANDARD.encode([0u8; 320]),
            mock_transcript_override: Some(
                "We'll be right back after these messages from PGA Tour on CBS".into(),
            ),
        };
        let body_str = serde_json::to_string(&payload).unwrap_or_default();
        let req = Request::builder()
            .method("POST")
            .uri("/v1/transcribe")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_str));
        assert!(req.is_ok());
        if let Ok(r) = req {
            let Ok(resp) = app.oneshot(r).await;
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 64)
                .await
                .unwrap_or_default();
            let parsed: Result<TranscribeResponse, _> = serde_json::from_slice(&bytes);
            assert!(parsed.is_ok());
            if let Ok(tr) = parsed {
                assert!(tr.commercial_cue_score >= 0.5);
                assert!(tr.entities.leagues.contains(&"PGA".to_string()));
            }
        }
    }
}
