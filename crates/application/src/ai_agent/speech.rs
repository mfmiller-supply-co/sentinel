use std::time::Instant;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64_STD;
use chrono::Utc;
use serde_json::{Value, json};

use sentinel_core::{ActorContext, DomainError, DomainResult, PermissionScope};

use crate::AppService;

use super::ai_http_client;
use super::config::normalize_provider;
use super::types::{AudioTranscriptionResult, EffectiveModelRuntime};

impl AppService {
    // ── Voice Audio Transcription (iOS PWA MediaRecorder → OpenAI Whisper / Gemini) ──

    /// Transcribes a base64-encoded audio recording (`audio/mp4`, `audio/webm`, `audio/wav`, etc.)
    /// using an STT-capable configured AI provider (`openai` Whisper or `gemini` multimodal audio).
    /// Automatically checks saved model profiles if the active profile is `local` or `anthropic`.
    pub async fn transcribe_audio(
        &self,
        actor: &ActorContext,
        audio_base64: &str,
        mime_type: &str,
        profile_id: Option<&str>,
    ) -> DomainResult<AudioTranscriptionResult> {
        let started = Instant::now();
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden(
                "Observe scope required for voice transcription".into(),
            ));
        }

        let clean_b64 = audio_base64
            .trim()
            .split_once(",")
            .map(|(_, rhs)| rhs)
            .unwrap_or_else(|| audio_base64.trim());
        if clean_b64.is_empty() {
            return Err(DomainError::Validation("audio payload is empty".into()));
        }
        let audio_bytes = B64_STD
            .decode(clean_b64)
            .map_err(|e| DomainError::Validation(format!("invalid base64 audio: {e}")))?;
        if audio_bytes.is_empty() {
            return Err(DomainError::Validation("decoded audio is empty".into()));
        }
        if audio_bytes.len() > 10 * 1024 * 1024 {
            return Err(DomainError::Validation(
                "audio recording exceeds 10 MB limit".into(),
            ));
        }

        let normalized_mime = normalize_audio_mime(mime_type);
        let stt_rt = self.resolve_stt_runtime(profile_id).await;
        let Some(rt) = stt_rt else {
            return Ok(AudioTranscriptionResult {
                ok: false,
                text: String::new(),
                provider: "none".into(),
                latency_ms: started.elapsed().as_millis() as u64,
                message: Some(
                    "No speech-to-text provider configured. Add an OpenAI or Gemini profile in AI & API settings for server-side iOS voice transcription."
                        .into(),
                ),
            });
        };

        let client = ai_http_client();
        match rt.provider.as_str() {
            "gemini" => {
                let api_key = rt.api_key.as_deref().unwrap_or("");
                if api_key.is_empty() {
                    return Ok(AudioTranscriptionResult {
                        ok: false,
                        text: String::new(),
                        provider: "gemini".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: Some("Gemini profile is missing an API key.".into()),
                    });
                }
                let model = if rt.chat_model.trim().is_empty() {
                    "gemini-2.5-flash"
                } else {
                    rt.chat_model.trim()
                };
                let url = format!(
                    "{}/models/{}:generateContent?key={}",
                    rt.base_url.trim_end_matches('/'),
                    model,
                    api_key
                );
                let body = json!({
                    "contents": [{
                        "parts": [
                            {
                                "text": "Transcribe the spoken household command verbatim as plain text. Return ONLY the exact spoken words with normal punctuation and zero commentary or quotes."
                            },
                            {
                                "inline_data": {
                                    "mime_type": normalized_mime,
                                    "data": clean_b64,
                                }
                            }
                        ]
                    }],
                    "generationConfig": {
                        "temperature": 0.0,
                        "maxOutputTokens": 300
                    }
                });
                let resp = client.post(&url).json(&body).send().await.map_err(|e| {
                    DomainError::Internal(format!("gemini transcription request failed: {e}"))
                })?;
                if !resp.status().is_success() {
                    let status = resp.status();
                    let detail = resp.text().await.unwrap_or_default();
                    return Ok(AudioTranscriptionResult {
                        ok: false,
                        text: String::new(),
                        provider: "gemini".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: Some(format!(
                            "Gemini transcription failed (HTTP {status}): {}",
                            detail.chars().take(180).collect::<String>()
                        )),
                    });
                }
                let val: Value = resp
                    .json()
                    .await
                    .map_err(|e| DomainError::Internal(format!("parse gemini stt: {e}")))?;
                let text = val
                    .pointer("/candidates/0/content/parts/0/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .trim_matches('"')
                    .to_string();
                Ok(AudioTranscriptionResult {
                    ok: !text.is_empty(),
                    text,
                    provider: "gemini".into(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: None,
                })
            }
            "openai" => {
                let ext = audio_extension_for_mime(&normalized_mime);
                let boundary =
                    format!("----SentinelVoiceBoundary{}", Utc::now().timestamp_millis());
                let mut form_bytes: Vec<u8> = Vec::with_capacity(audio_bytes.len() + 512);
                form_bytes.extend_from_slice(
                    format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n"
                    )
                    .as_bytes(),
                );
                form_bytes.extend_from_slice(
                    format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.{ext}\"\r\nContent-Type: {normalized_mime}\r\n\r\n"
                    )
                    .as_bytes(),
                );
                form_bytes.extend_from_slice(&audio_bytes);
                form_bytes.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

                let url = format!("{}/audio/transcriptions", rt.base_url.trim_end_matches('/'));
                let mut req_builder = client
                    .post(&url)
                    .header(
                        "Content-Type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(form_bytes);
                if let Some(ref key) = rt.api_key
                    && !key.trim().is_empty()
                {
                    req_builder = req_builder.bearer_auth(key.trim());
                }

                let resp = req_builder.send().await.map_err(|e| {
                    DomainError::Internal(format!("openai transcription request failed: {e}"))
                })?;
                if !resp.status().is_success() {
                    let status = resp.status();
                    let detail = resp.text().await.unwrap_or_default();
                    return Ok(AudioTranscriptionResult {
                        ok: false,
                        text: String::new(),
                        provider: "openai".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: Some(format!(
                            "Whisper transcription failed (HTTP {status}): {}",
                            detail.chars().take(180).collect::<String>()
                        )),
                    });
                }
                let val: Value = resp
                    .json()
                    .await
                    .map_err(|e| DomainError::Internal(format!("parse openai stt: {e}")))?;
                let text = val
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                Ok(AudioTranscriptionResult {
                    ok: !text.is_empty(),
                    text,
                    provider: "openai".into(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: None,
                })
            }
            _ => Ok(AudioTranscriptionResult {
                ok: false,
                text: String::new(),
                provider: rt.provider,
                latency_ms: started.elapsed().as_millis() as u64,
                message: Some("Selected provider does not support audio transcription.".into()),
            }),
        }
    }

    async fn resolve_stt_runtime(&self, profile_id: Option<&str>) -> Option<EffectiveModelRuntime> {
        let primary = self.resolve_runtime(profile_id).await;
        if is_stt_capable_runtime(&primary) {
            return Some(primary);
        }
        // Check all saved model profiles for any configured OpenAI or Gemini key
        if let Ok(profiles) = self.store().list_ai_model_profiles().await {
            for prof in profiles {
                let provider = normalize_provider(&prof.provider);
                if provider != "openai" && provider != "gemini" {
                    continue;
                }
                let rt = self.resolve_runtime(Some(&prof.id)).await;
                if is_stt_capable_runtime(&rt) {
                    return Some(rt);
                }
            }
        }
        let base = self.resolve_runtime(None).await;
        if is_stt_capable_runtime(&base) {
            return Some(base);
        }
        None
    }

    /// Synthesizes natural neural speech (`audio/mpeg`) using a configured OpenAI-compatible
    /// TTS profile (`gpt-4o-mini-tts` / `tts-1`). Returns `Ok(None)` when no TTS-capable
    /// provider is configured so callers fall back cleanly to browser `speechSynthesis`.
    pub async fn synthesize_speech(
        &self,
        actor: &ActorContext,
        raw_text: &str,
        voice: Option<&str>,
        profile_id: Option<&str>,
    ) -> DomainResult<Option<(Vec<u8>, String)>> {
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden(
                "Observe scope required for speech synthesis".into(),
            ));
        }
        let spoken = strip_markdown_for_speech(raw_text);
        if spoken.is_empty() {
            return Ok(None);
        }

        // Find any OpenAI-compatible runtime with an API key (active profile first, then saved profiles)
        let mut candidate: Option<EffectiveModelRuntime> = None;
        let primary = self.resolve_runtime(profile_id).await;
        if primary.provider == "openai" && primary.api_key.as_deref().is_some_and(|k| !k.is_empty())
        {
            candidate = Some(primary);
        } else if let Ok(profiles) = self.store().list_ai_model_profiles().await {
            for prof in profiles {
                if normalize_provider(&prof.provider) == "openai" {
                    let rt = self.resolve_runtime(Some(&prof.id)).await;
                    if rt.api_key.as_deref().is_some_and(|k| !k.is_empty()) {
                        candidate = Some(rt);
                        break;
                    }
                }
            }
        }
        if candidate.is_none() {
            let base = self.resolve_runtime(None).await;
            if base.provider == "openai" && base.api_key.as_deref().is_some_and(|k| !k.is_empty()) {
                candidate = Some(base);
            }
        }

        let Some(rt) = candidate else {
            return Ok(None);
        };
        let Some(api_key) = rt.api_key.as_deref() else {
            return Ok(None);
        };

        let chosen_voice = match voice
            .unwrap_or("alloy")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "nova" => "nova",
            "shimmer" => "shimmer",
            "echo" => "echo",
            "fable" => "fable",
            "onyx" => "onyx",
            "coral" => "coral",
            "sage" => "sage",
            _ => "alloy",
        };
        let url = format!("{}/audio/speech", rt.base_url.trim_end_matches('/'));
        let client = ai_http_client();

        for model in ["gpt-4o-mini-tts", "tts-1"] {
            let body = json!({
                "model": model,
                "voice": chosen_voice,
                "input": spoken,
                "response_format": "mp3",
            });
            if let Ok(resp) = client
                .post(&url)
                .bearer_auth(api_key)
                .json(&body)
                .send()
                .await
                && resp.status().is_success()
                && let Ok(bytes) = resp.bytes().await
                && !bytes.is_empty()
            {
                return Ok(Some((bytes.to_vec(), "audio/mpeg".to_string())));
            }
        }

        Ok(None)
    }
}

fn is_stt_capable_runtime(rt: &EffectiveModelRuntime) -> bool {
    match rt.provider.as_str() {
        "gemini" => rt.api_key.as_deref().is_some_and(|k| !k.trim().is_empty()),
        "openai" => {
            rt.api_key.as_deref().is_some_and(|k| !k.trim().is_empty())
                || !rt.base_url.contains("api.openai.com")
        }
        _ => false,
    }
}

pub(super) fn normalize_audio_mime(raw: &str) -> String {
    let base = raw
        .split(';')
        .next()
        .unwrap_or("audio/mp4")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "audio/mp4".into(),
        "audio/webm" | "video/webm" => "audio/webm".into(),
        "audio/ogg" | "audio/opus" => "audio/ogg".into(),
        "audio/wav" | "audio/x-wav" => "audio/wav".into(),
        "audio/mpeg" | "audio/mp3" => "audio/mpeg".into(),
        _ => "audio/mp4".into(),
    }
}

pub(super) fn audio_extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "audio/webm" => "webm",
        "audio/ogg" => "ogg",
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        _ => "m4a",
    }
}

/// Converts a markdown-formatted Sentinel AI response into crisp plain text suitable for
/// Siri / iOS Shortcuts "Speak Text" or browser speech synthesis.
pub fn strip_markdown_for_speech(input: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for raw_line in input.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with("```") {
            continue;
        }
        let cleaned = trimmed
            .trim_start_matches('#')
            .trim_start_matches(['-', '*', '•', '>'])
            .trim()
            .replace("**", "")
            .replace("__", "")
            .replace('`', "")
            .replace(" · ", ", ");
        if !cleaned.is_empty() {
            lines.push(cleaned);
        }
    }
    let joined = lines.join(". ");
    let collapsed = joined
        .replace("..", ".")
        .replace(" .", ".")
        .trim()
        .to_string();
    collapsed.chars().take(480).collect()
}
