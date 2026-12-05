//! Pluggable AI Engine for Sentinel:
//! - Encrypted multi-provider config (`local`, `ollama`, `openai`, `anthropic`, `gemini`)
//! - Automatic & on-demand AI Camera Vision Event Captioning + Semantic Timeline Search
//! - Full Multi-Turn Tool-Calling Agentic Home Chat with Sentinel Safety Guardrails

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64_STD;
use chrono::{Datelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, DomainError, DomainEvent, DomainResult,
    PermissionScope, ResourceHealth, ResourceId, ResourceKind,
};
use sentinel_storage::{
    AiChatMessageRecord, AiChatSessionRecord, CameraEventCaptionRecord, NewCameraEventCaption,
};

use crate::AppService;

pub const AI_CONFIG_PREF_KEY: &str = "ai.config_v1";

// ── Provider Config DTOs ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredAiConfig {
    #[serde(default = "default_provider")]
    pub provider: String, // "local" | "ollama" | "openai" | "anthropic" | "gemini"
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub chat_model: String,
    #[serde(default)]
    pub vision_model: String,
    #[serde(default)]
    pub api_key_encrypted: Option<String>,
    #[serde(default = "default_true")]
    pub auto_caption_cameras: bool,
    #[serde(default = "default_cooldown")]
    pub caption_cooldown_secs: u64,
    #[serde(default = "default_true")]
    pub allow_safe_auto_actions: bool,
    #[serde(default)]
    pub custom_instructions: String,
}

fn default_provider() -> String {
    "local".to_string()
}
fn default_true() -> bool {
    true
}
fn default_cooldown() -> u64 {
    25
}

impl Default for StoredAiConfig {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            base_url: String::new(),
            chat_model: String::new(),
            vision_model: String::new(),
            api_key_encrypted: None,
            auto_caption_cameras: true,
            caption_cooldown_secs: default_cooldown(),
            allow_safe_auto_actions: true,
            custom_instructions: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AiConfigView {
    pub provider: String,
    pub base_url: String,
    pub chat_model: String,
    pub vision_model: String,
    pub has_api_key: bool,
    pub auto_caption_cameras: bool,
    pub caption_cooldown_secs: u64,
    pub allow_safe_auto_actions: bool,
    pub custom_instructions: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpdateAiConfigRequest {
    pub provider: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub chat_model: String,
    #[serde(default)]
    pub vision_model: String,
    /// Provide a non-empty key to update, `Some("")` to clear, or `None` to keep existing encrypted key.
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default = "default_true")]
    pub auto_caption_cameras: bool,
    #[serde(default = "default_cooldown")]
    pub caption_cooldown_secs: u64,
    #[serde(default = "default_true")]
    pub allow_safe_auto_actions: bool,
    #[serde(default)]
    pub custom_instructions: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AiProviderTestResult {
    pub ok: bool,
    pub provider: String,
    pub latency_ms: u64,
    pub message: String,
    pub available_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentChatTurnResponse {
    pub session: AiChatSessionRecord,
    pub user_message: AiChatMessageRecord,
    pub assistant_message: AiChatMessageRecord,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct ExecuteAgentActionRequest {
    pub tool_name: String,
    #[serde(default)]
    pub arguments: Value,
}

// ── Rate Limiter for Background Auto-Captioning ──────────────────────────────

static CAPTION_SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
static CAPTION_COOLDOWN: OnceLock<Mutex<HashMap<ResourceId, Instant>>> = OnceLock::new();

fn caption_semaphore() -> Arc<Semaphore> {
    CAPTION_SEM
        .get_or_init(|| Arc::new(Semaphore::new(1)))
        .clone()
}

fn default_base_url(provider: &str) -> &'static str {
    match provider {
        "ollama" => "http://127.0.0.1:11434",
        "openai" => "https://api.openai.com/v1",
        "anthropic" => "https://api.anthropic.com",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta",
        _ => "",
    }
}

fn default_chat_model(provider: &str) -> &'static str {
    match provider {
        "ollama" => "qwen2.5:7b",
        "openai" => "gpt-4o-mini",
        "anthropic" => "claude-sonnet-4-20250514",
        "gemini" => "gemini-2.5-flash",
        _ => "sentinel-local-v1",
    }
}

fn default_vision_model(provider: &str) -> &'static str {
    match provider {
        "ollama" => "llava",
        "openai" => "gpt-4o-mini",
        "anthropic" => "claude-sonnet-4-20250514",
        "gemini" => "gemini-2.5-flash",
        _ => "sentinel-local-heuristic",
    }
}

fn normalize_provider(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ollama" => "ollama".into(),
        "openai" | "openai-compatible" | "vllm" | "lmstudio" => "openai".into(),
        "anthropic" | "claude" => "anthropic".into(),
        "gemini" | "google" => "gemini".into(),
        _ => "local".into(),
    }
}

fn ai_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

// ── AppService Public Methods ────────────────────────────────────────────────

impl AppService {
    pub async fn load_stored_ai_config(&self) -> StoredAiConfig {
        self.store()
            .get_preference(AI_CONFIG_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<StoredAiConfig>(v).ok())
            .unwrap_or_default()
    }

    pub async fn get_ai_config_view(&self) -> AiConfigView {
        let cfg = self.load_stored_ai_config().await;
        let provider = normalize_provider(&cfg.provider);
        AiConfigView {
            base_url: if cfg.base_url.trim().is_empty() {
                default_base_url(&provider).to_string()
            } else {
                cfg.base_url
            },
            chat_model: if cfg.chat_model.trim().is_empty() {
                default_chat_model(&provider).to_string()
            } else {
                cfg.chat_model
            },
            vision_model: if cfg.vision_model.trim().is_empty() {
                default_vision_model(&provider).to_string()
            } else {
                cfg.vision_model
            },
            has_api_key: cfg
                .api_key_encrypted
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            auto_caption_cameras: cfg.auto_caption_cameras,
            caption_cooldown_secs: cfg.caption_cooldown_secs.clamp(5, 600),
            allow_safe_auto_actions: cfg.allow_safe_auto_actions,
            custom_instructions: cfg.custom_instructions,
            provider,
        }
    }

    fn decrypt_ai_key(&self, cfg: &StoredAiConfig) -> Option<String> {
        let enc = cfg.api_key_encrypted.as_deref()?;
        if enc.is_empty() {
            return None;
        }
        self.store().secrets().decrypt_string(enc).ok()
    }

    pub async fn update_ai_config(
        &self,
        actor: &ActorContext,
        req: UpdateAiConfigRequest,
    ) -> DomainResult<AiConfigView> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Admin or Control scope required to configure AI provider".into(),
            ));
        }
        let existing = self.load_stored_ai_config().await;
        let provider = normalize_provider(&req.provider);

        let api_key_encrypted = match req.api_key {
            Some(ref raw) if raw.trim().is_empty() => None,
            Some(ref raw) => {
                let sealed = self
                    .store()
                    .secrets()
                    .encrypt_string(raw.trim())
                    .map_err(|e| DomainError::Internal(format!("encrypt ai key: {e}")))?;
                Some(sealed)
            }
            None => existing.api_key_encrypted,
        };

        let next = StoredAiConfig {
            provider,
            base_url: req.base_url.trim().trim_end_matches('/').to_string(),
            chat_model: req.chat_model.trim().to_string(),
            vision_model: req.vision_model.trim().to_string(),
            api_key_encrypted,
            auto_caption_cameras: req.auto_caption_cameras,
            caption_cooldown_secs: req.caption_cooldown_secs.clamp(5, 600),
            allow_safe_auto_actions: req.allow_safe_auto_actions,
            custom_instructions: req.custom_instructions.trim().chars().take(2000).collect(),
        };

        let val = serde_json::to_value(&next)
            .map_err(|e| DomainError::Internal(format!("serialize ai config: {e}")))?;
        self.store()
            .set_preference(AI_CONFIG_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        Ok(self.get_ai_config_view().await)
    }

    pub async fn test_ai_provider(&self) -> AiProviderTestResult {
        let started = Instant::now();
        let cfg = self.load_stored_ai_config().await;
        let provider = normalize_provider(&cfg.provider);
        let base_url = if cfg.base_url.trim().is_empty() {
            default_base_url(&provider).to_string()
        } else {
            cfg.base_url.trim_end_matches('/').to_string()
        };
        let api_key = self.decrypt_ai_key(&cfg);
        let client = ai_http_client();

        match provider.as_str() {
            "local" => AiProviderTestResult {
                ok: true,
                provider,
                latency_ms: started.elapsed().as_millis() as u64,
                message: "Built-in Sentinel Local Assistant is active (zero external API required). Upgrade anytime to Ollama, OpenAI, Claude, or Gemini.".into(),
                available_models: vec!["sentinel-local-v1".into()],
            },
            "ollama" => {
                let url = format!("{base_url}/api/tags");
                match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let body = resp.json::<Value>().await.unwrap_or(Value::Null);
                        let models: Vec<String> = body
                            .get("models")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m.get("name").and_then(Value::as_str))
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        AiProviderTestResult {
                            ok: true,
                            provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!(
                                "Connected to Ollama ({} model{} detected).",
                                models.len(),
                                if models.len() == 1 { "" } else { "s" }
                            ),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Ollama returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Could not reach Ollama at {base_url}: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            "openai" => {
                let url = format!("{base_url}/models");
                let mut req = client.get(&url);
                if let Some(ref key) = api_key {
                    req = req.bearer_auth(key);
                }
                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let body = resp.json::<Value>().await.unwrap_or(Value::Null);
                        let models: Vec<String> = body
                            .get("data")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m.get("id").and_then(Value::as_str))
                                    .take(40)
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        AiProviderTestResult {
                            ok: true,
                            provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!("Connected to OpenAI-compatible endpoint ({} models).", models.len()),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Endpoint returned HTTP {} (check API key / base URL).", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            "anthropic" => {
                let Some(key) = api_key else {
                    return AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: "Anthropic API key is required.".into(),
                        available_models: Vec::new(),
                    };
                };
                let url = format!("{base_url}/v1/models");
                match client
                    .get(&url)
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01")
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        let body = resp.json::<Value>().await.unwrap_or(Value::Null);
                        let models: Vec<String> = body
                            .get("data")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m.get("id").and_then(Value::as_str))
                                    .take(30)
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        AiProviderTestResult {
                            ok: true,
                            provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!("Connected to Anthropic Claude ({} models).", models.len()),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Anthropic returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            "gemini" => {
                let Some(key) = api_key else {
                    return AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: "Gemini API key is required.".into(),
                        available_models: Vec::new(),
                    };
                };
                let url = format!("{base_url}/models?key={key}");
                match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let body = resp.json::<Value>().await.unwrap_or(Value::Null);
                        let models: Vec<String> = body
                            .get("models")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m.get("name").and_then(Value::as_str))
                                    .map(|s| s.strip_prefix("models/").unwrap_or(s).to_string())
                                    .filter(|m| m.contains("gemini"))
                                    .take(30)
                                    .collect()
                            })
                            .unwrap_or_default();
                        AiProviderTestResult {
                            ok: true,
                            provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!("Connected to Google Gemini ({} models).", models.len()),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Gemini returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            _ => AiProviderTestResult {
                ok: true,
                provider,
                latency_ms: 0,
                message: "Local mode active.".into(),
                available_models: vec!["sentinel-local-v1".into()],
            },
        }
    }

    // ── Camera Vision Event Captioning ───────────────────────────────────────

    /// Non-blocking, rate-limited background hook triggered on `smart.detected` & `doorbell.ring`.
    pub fn spawn_auto_caption_for_event(&self, event: &DomainEvent) {
        if !matches!(
            event.event_type.as_str(),
            "smart.detected" | "doorbell.ring"
        ) {
            return;
        }
        let Some(rid) = event.resource_id else {
            return;
        };
        let app = self.clone();
        let ev = event.clone();
        tokio::spawn(async move {
            let cfg = app.load_stored_ai_config().await;
            if !cfg.auto_caption_cameras {
                return;
            }
            // Enforce per-camera cooldown so bursts never overload Vision / Protect
            let cooldown = Duration::from_secs(cfg.caption_cooldown_secs.clamp(5, 600));
            {
                let map = CAPTION_COOLDOWN.get_or_init(|| Mutex::new(HashMap::new()));
                let mut guard = map
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(prev) = guard.get(&rid)
                    && prev.elapsed() < cooldown
                {
                    return;
                }
                guard.insert(rid, Instant::now());
            }

            let sem = caption_semaphore();
            let Ok(_permit) = sem.try_acquire_owned() else {
                return;
            };

            let event_id = ev
                .payload
                .get("event_id")
                .and_then(Value::as_str)
                .map(str::to_string);
            let ts_ms = ev
                .payload
                .get("start_ms")
                .or_else(|| ev.payload.get("start"))
                .and_then(Value::as_i64)
                .filter(|&v| v > 1_000_000_000_000)
                .unwrap_or_else(|| ev.timestamp.timestamp_millis());
            let detection_type = if ev.event_type == "doorbell.ring" {
                "doorbell".to_string()
            } else {
                ev.payload
                    .get("smart_type")
                    .and_then(Value::as_str)
                    .unwrap_or("activity")
                    .to_ascii_lowercase()
            };

            let sys_actor = ActorContext::system("ai-camera-captioner");
            let _ = app
                .analyze_and_save_camera_caption(
                    &sys_actor,
                    rid,
                    event_id,
                    Some(ts_ms),
                    Some(detection_type),
                    None,
                )
                .await;
        });
    }

    pub async fn analyze_and_save_camera_caption(
        &self,
        actor: &ActorContext,
        resource_id: ResourceId,
        event_id: Option<String>,
        timestamp_ms: Option<i64>,
        detection_type: Option<String>,
        custom_question: Option<String>,
    ) -> DomainResult<CameraEventCaptionRecord> {
        let res = self
            .store()
            .get_resource(resource_id)
            .await
            .map_err(|e| DomainError::NotFound(e.to_string()))?;
        let ts_ms = timestamp_ms.unwrap_or_else(|| Utc::now().timestamp_millis());
        let det = detection_type.unwrap_or_else(|| "snapshot".to_string());
        let cfg = self.load_stored_ai_config().await;
        let provider = normalize_provider(&cfg.provider);
        let vision_model = if cfg.vision_model.trim().is_empty() {
            default_vision_model(&provider).to_string()
        } else {
            cfg.vision_model.clone()
        };

        let mut caption_text = String::new();
        let mut tags: Vec<String> = vec![det.clone()];
        let mut used_provider = "local".to_string();
        let mut used_model = "sentinel-local-heuristic".to_string();

        if provider != "local"
            && let Ok(jpeg) = self.fetch_resource_snapshot(actor, resource_id).await
            && !jpeg.is_empty()
        {
            let prompt = build_vision_prompt(
                &res.name,
                &det,
                custom_question.as_deref(),
                &cfg.custom_instructions,
            );
            if let Ok((cap, parsed_tags)) = self
                .call_vision_model(&cfg, &provider, &vision_model, &jpeg, &prompt)
                .await
            {
                caption_text = cap;
                for t in parsed_tags {
                    if !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
                        tags.push(t);
                    }
                }
                used_provider = provider;
                used_model = vision_model;
            }
        }

        if caption_text.trim().is_empty() {
            let local_time = chrono::DateTime::from_timestamp_millis(ts_ms)
                .map(|dt| {
                    dt.with_timezone(&chrono::Local)
                        .format("%I:%M %p")
                        .to_string()
                })
                .unwrap_or_else(|| "just now".to_string());
            let det_label = match det.as_str() {
                "doorbell" => "Doorbell rung",
                "person" => "Person detected",
                "package" => "Package spotted",
                "vehicle" => "Vehicle detected",
                "animal" => "Animal detected",
                "snapshot" => "Live snapshot checked",
                other => other,
            };
            caption_text = format!(
                "{det_label} at {} around {}. (Configure Ollama, OpenAI, Claude, or Gemini Vision in Assistant Settings for detailed visual scene descriptions.)",
                res.name, local_time
            );
        }

        self.store()
            .save_camera_event_caption(NewCameraEventCaption {
                resource_id,
                event_id,
                timestamp_ms: ts_ms,
                detection_type: det,
                caption: caption_text,
                tags,
                provider: used_provider,
                model: used_model,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    async fn call_vision_model(
        &self,
        cfg: &StoredAiConfig,
        provider: &str,
        model: &str,
        jpeg: &[u8],
        prompt: &str,
    ) -> Result<(String, Vec<String>), String> {
        let base_url = if cfg.base_url.trim().is_empty() {
            default_base_url(provider).to_string()
        } else {
            cfg.base_url.trim_end_matches('/').to_string()
        };
        let api_key = self.decrypt_ai_key(cfg);
        let b64 = B64_STD.encode(jpeg);
        let client = ai_http_client();

        let raw_text = match provider {
            "ollama" => {
                let body = json!({
                    "model": model,
                    "stream": false,
                    "messages": [{
                        "role": "user",
                        "content": prompt,
                        "images": [b64],
                    }]
                });
                let resp = client
                    .post(format!("{base_url}/api/chat"))
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("ollama vision HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                val.pointer("/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            }
            "openai" => {
                let body = json!({
                    "model": model,
                    "max_tokens": 220,
                    "messages": [{
                        "role": "user",
                        "content": [
                            { "type": "text", "text": prompt },
                            {
                                "type": "image_url",
                                "image_url": { "url": format!("data:image/jpeg;base64,{b64}") }
                            }
                        ]
                    }]
                });
                let mut req = client
                    .post(format!("{base_url}/chat/completions"))
                    .json(&body);
                if let Some(ref key) = api_key {
                    req = req.bearer_auth(key);
                }
                let resp = req.send().await.map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("openai vision HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                val.pointer("/choices/0/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            }
            "anthropic" => {
                let key = api_key.ok_or_else(|| "missing Anthropic API key".to_string())?;
                let body = json!({
                    "model": model,
                    "max_tokens": 250,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": "image/jpeg",
                                    "data": b64,
                                }
                            },
                            { "type": "text", "text": prompt }
                        ]
                    }]
                });
                let resp = client
                    .post(format!("{base_url}/v1/messages"))
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01")
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("anthropic vision HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                val.pointer("/content/0/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            }
            "gemini" => {
                let key = api_key.ok_or_else(|| "missing Gemini API key".to_string())?;
                let body = json!({
                    "contents": [{
                        "parts": [
                            { "text": prompt },
                            {
                                "inline_data": {
                                    "mime_type": "image/jpeg",
                                    "data": b64,
                                }
                            }
                        ]
                    }]
                });
                let resp = client
                    .post(format!(
                        "{base_url}/models/{model}:generateContent?key={key}"
                    ))
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("gemini vision HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                val.pointer("/candidates/0/content/parts/0/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            }
            _ => return Err("local provider has no vision model".into()),
        };

        Ok(parse_caption_json_or_text(&raw_text))
    }

    // ── Agentic Home Chat Loop ───────────────────────────────────────────────

    pub async fn run_agent_chat_turn(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
    ) -> DomainResult<AgentChatTurnResponse> {
        let trimmed = user_text.trim();
        if trimmed.is_empty() {
            return Err(DomainError::Validation("message cannot be empty".into()));
        }

        let mut session = self
            .store()
            .get_ai_chat_session(session_id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("chat session not found".into()))?;
        if session.actor_id != actor.actor_id {
            return Err(DomainError::Forbidden(
                "chat session belongs to another user".into(),
            ));
        }

        // Auto-title fresh sessions from first user prompt
        if session.title == "New Chat" || session.title.trim().is_empty() {
            let short_title: String = trimmed.chars().take(54).collect();
            let _ = self
                .store()
                .update_ai_chat_session_title(session.id.clone(), short_title.clone())
                .await;
            session.title = short_title;
        }

        let history = self
            .store()
            .list_ai_chat_messages(session.id.clone(), 24)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let user_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "user".into(),
                trimmed.to_string(),
                vec![],
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let cfg = self.load_stored_ai_config().await;
        let provider = normalize_provider(&cfg.provider);

        let (reply_text, tool_traces) = if provider == "local" {
            self.run_local_zero_key_agent(actor, &cfg, trimmed).await
        } else {
            match self
                .run_llm_agent_loop(actor, &cfg, &provider, &history, trimmed)
                .await
            {
                Ok(res) => res,
                Err(err) => {
                    tracing::warn!(provider = %provider, error = %err, "LLM agent call failed; falling back to Sentinel Local Agent");
                    let (fallback_text, mut traces) =
                        self.run_local_zero_key_agent(actor, &cfg, trimmed).await;
                    traces.insert(
                        0,
                        json!({
                            "tool": "provider_fallback",
                            "status": "warn",
                            "summary": format!("Provider ({provider}) error: {err}. Used Sentinel Local Assistant."),
                        }),
                    );
                    (fallback_text, traces)
                }
            }
        };

        let assistant_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "assistant".into(),
                reply_text,
                tool_traces,
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        session.updated_at = assistant_msg.created_at;

        Ok(AgentChatTurnResponse {
            session,
            user_message: user_msg,
            assistant_message: assistant_msg,
        })
    }

    pub async fn execute_approved_agent_action(
        &self,
        actor: &ActorContext,
        req: ExecuteAgentActionRequest,
    ) -> DomainResult<Value> {
        let out = self
            .execute_agent_tool(actor, &req.tool_name, &req.arguments, true)
            .await;
        Ok(out)
    }

    /// Multi-round tool-calling agent loop (up to 5 rounds) supporting Ollama, OpenAI, Anthropic & Gemini.
    async fn run_llm_agent_loop(
        &self,
        actor: &ActorContext,
        cfg: &StoredAiConfig,
        provider: &str,
        history: &[AiChatMessageRecord],
        user_text: &str,
    ) -> Result<(String, Vec<Value>), String> {
        let model = if cfg.chat_model.trim().is_empty() {
            default_chat_model(provider).to_string()
        } else {
            cfg.chat_model.clone()
        };
        let base_url = if cfg.base_url.trim().is_empty() {
            default_base_url(provider).to_string()
        } else {
            cfg.base_url.trim_end_matches('/').to_string()
        };
        let api_key = self.decrypt_ai_key(cfg);
        let client = ai_http_client();
        let system_prompt = build_agent_system_prompt(&cfg.custom_instructions);
        let tool_defs = build_agent_tool_definitions();

        let mut traces: Vec<Value> = Vec::new();

        match provider {
            "openai" | "ollama" => {
                let mut messages: Vec<Value> = vec![json!({
                    "role": "system",
                    "content": system_prompt,
                })];
                for m in history
                    .iter()
                    .rev()
                    .take(12)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        messages.push(json!({ "role": m.role, "content": m.content }));
                    }
                }
                messages.push(json!({ "role": "user", "content": user_text }));

                let openai_tools: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "type": "function",
                            "function": {
                                "name": t["name"],
                                "description": t["description"],
                                "parameters": t["parameters"],
                            }
                        })
                    })
                    .collect();

                for _round in 0..5 {
                    let (endpoint, body) = if provider == "ollama" {
                        (
                            format!("{base_url}/api/chat"),
                            json!({
                                "model": model,
                                "stream": false,
                                "messages": messages,
                                "tools": openai_tools,
                            }),
                        )
                    } else {
                        (
                            format!("{base_url}/chat/completions"),
                            json!({
                                "model": model,
                                "messages": messages,
                                "tools": openai_tools,
                                "tool_choice": "auto",
                            }),
                        )
                    };

                    let mut req = client.post(&endpoint).json(&body);
                    if provider == "openai"
                        && let Some(ref key) = api_key
                    {
                        req = req.bearer_auth(key);
                    }
                    let resp = req.send().await.map_err(|e| e.to_string())?;
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let msg = if provider == "ollama" {
                        val.get("message").cloned().unwrap_or(Value::Null)
                    } else {
                        val.pointer("/choices/0/message")
                            .cloned()
                            .unwrap_or(Value::Null)
                    };

                    let tool_calls = msg
                        .get("tool_calls")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    if tool_calls.is_empty() {
                        let content = msg
                            .get("content")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if content.is_empty() {
                            return Err("empty assistant response".into());
                        }
                        return Ok((content, traces));
                    }

                    messages.push(msg.clone());
                    for (idx, tc) in tool_calls.iter().enumerate() {
                        let call_id = tc
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("call_{idx}"));
                        let fn_name = tc
                            .pointer("/function/name")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let args_val = match tc.pointer("/function/arguments") {
                            Some(Value::String(s)) => {
                                serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
                            }
                            Some(v) => v.clone(),
                            None => json!({}),
                        };
                        let t0 = Instant::now();
                        let result = self
                            .execute_agent_tool(
                                actor,
                                fn_name,
                                &args_val,
                                cfg.allow_safe_auto_actions,
                            )
                            .await;
                        traces.push(build_trace_entry(
                            fn_name,
                            &args_val,
                            &result,
                            t0.elapsed().as_millis() as u64,
                        ));
                        messages.push(json!({
                            "role": "tool",
                            "tool_call_id": call_id,
                            "name": fn_name,
                            "content": serde_json::to_string(&result).unwrap_or_else(|_| "{}".into()),
                        }));
                    }
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            "anthropic" => {
                let key = api_key.ok_or_else(|| "missing Anthropic API key".to_string())?;
                let mut messages: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(12)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        messages.push(json!({ "role": m.role, "content": m.content }));
                    }
                }
                messages.push(json!({ "role": "user", "content": user_text }));

                let claude_tools: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t["name"],
                            "description": t["description"],
                            "input_schema": t["parameters"],
                        })
                    })
                    .collect();

                for _round in 0..5 {
                    let body = json!({
                        "model": model,
                        "max_tokens": 1200,
                        "system": system_prompt,
                        "tools": claude_tools,
                        "messages": messages,
                    });
                    let resp = client
                        .post(format!("{base_url}/v1/messages"))
                        .header("x-api-key", &key)
                        .header("anthropic-version", "2023-06-01")
                        .json(&body)
                        .send()
                        .await
                        .map_err(|e| e.to_string())?;
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "Anthropic HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let blocks = val
                        .get("content")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    let tool_uses: Vec<&Value> = blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use"))
                        .collect();

                    if tool_uses.is_empty() {
                        let text: String = blocks
                            .iter()
                            .filter_map(|b| {
                                if b.get("type").and_then(Value::as_str) == Some("text") {
                                    b.get("text").and_then(Value::as_str)
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                            .trim()
                            .to_string();
                        if text.is_empty() {
                            return Err("empty Anthropic response".into());
                        }
                        return Ok((text, traces));
                    }

                    messages.push(json!({ "role": "assistant", "content": blocks }));
                    let mut tool_results: Vec<Value> = Vec::new();
                    for tu in tool_uses {
                        let id = tu.get("id").and_then(Value::as_str).unwrap_or("tool");
                        let name = tu.get("name").and_then(Value::as_str).unwrap_or("");
                        let input = tu.get("input").cloned().unwrap_or_else(|| json!({}));
                        let t0 = Instant::now();
                        let result = self
                            .execute_agent_tool(actor, name, &input, cfg.allow_safe_auto_actions)
                            .await;
                        traces.push(build_trace_entry(
                            name,
                            &input,
                            &result,
                            t0.elapsed().as_millis() as u64,
                        ));
                        tool_results.push(json!({
                            "type": "tool_result",
                            "tool_use_id": id,
                            "content": serde_json::to_string(&result).unwrap_or_else(|_| "{}".into()),
                        }));
                    }
                    messages.push(json!({ "role": "user", "content": tool_results }));
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            "gemini" => {
                let key = api_key.ok_or_else(|| "missing Gemini API key".to_string())?;
                let mut contents: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(12)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        let role = if m.role == "assistant" {
                            "model"
                        } else {
                            "user"
                        };
                        contents.push(json!({
                            "role": role,
                            "parts": [{ "text": m.content }]
                        }));
                    }
                }
                contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": user_text }]
                }));

                let gemini_decls: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t["name"],
                            "description": t["description"],
                            "parameters": t["parameters"],
                        })
                    })
                    .collect();

                for _round in 0..5 {
                    let body = json!({
                        "system_instruction": { "parts": [{ "text": system_prompt }] },
                        "contents": contents,
                        "tools": [{ "function_declarations": gemini_decls }],
                    });
                    let resp = client
                        .post(format!(
                            "{base_url}/models/{model}:generateContent?key={key}"
                        ))
                        .json(&body)
                        .send()
                        .await
                        .map_err(|e| e.to_string())?;
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "Gemini HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let parts = val
                        .pointer("/candidates/0/content/parts")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    let fn_calls: Vec<&Value> = parts
                        .iter()
                        .filter(|p| p.get("functionCall").is_some())
                        .collect();

                    if fn_calls.is_empty() {
                        let text: String = parts
                            .iter()
                            .filter_map(|p| p.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                            .trim()
                            .to_string();
                        if text.is_empty() {
                            return Err("empty Gemini response".into());
                        }
                        return Ok((text, traces));
                    }

                    contents.push(json!({ "role": "model", "parts": parts }));
                    let mut resp_parts: Vec<Value> = Vec::new();
                    for fc_wrap in fn_calls {
                        let fc = &fc_wrap["functionCall"];
                        let name = fc.get("name").and_then(Value::as_str).unwrap_or("");
                        let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                        let t0 = Instant::now();
                        let result = self
                            .execute_agent_tool(actor, name, &args, cfg.allow_safe_auto_actions)
                            .await;
                        traces.push(build_trace_entry(
                            name,
                            &args,
                            &result,
                            t0.elapsed().as_millis() as u64,
                        ));
                        resp_parts.push(json!({
                            "functionResponse": {
                                "name": name,
                                "response": { "result": result },
                            }
                        }));
                    }
                    contents.push(json!({ "role": "user", "parts": resp_parts }));
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            _ => Err("unsupported provider".into()),
        }
    }

    /// Zero-API-key built-in local household assistant so Agentic Home Chat is genuinely
    /// useful on day 1 before connecting Ollama, OpenAI, Claude, or Gemini!
    async fn run_local_zero_key_agent(
        &self,
        actor: &ActorContext,
        cfg: &StoredAiConfig,
        user_text: &str,
    ) -> (String, Vec<Value>) {
        let lower = user_text.to_ascii_lowercase();
        let mut traces = Vec::new();
        let mut sections: Vec<String> = Vec::new();

        let wants_scene = lower.contains("scene")
            || lower.contains("movie night")
            || lower.contains("bedtime")
            || lower.contains("morning wake")
            || lower.contains("porch welcome");
        if wants_scene {
            let scenes = self.list_unified_scenes().await.unwrap_or_default();
            if let Some(matched) = scenes
                .iter()
                .find(|s| lower.contains(&s.name.to_ascii_lowercase()))
            {
                let args = json!({ "scene_id": matched.id, "scene_name": matched.name });
                let t0 = Instant::now();
                let res = self
                    .execute_agent_tool(
                        actor,
                        "activate_unified_scene",
                        &args,
                        cfg.allow_safe_auto_actions,
                    )
                    .await;
                traces.push(build_trace_entry(
                    "activate_unified_scene",
                    &args,
                    &res,
                    t0.elapsed().as_millis() as u64,
                ));
                if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Prepared **{}** ({} devices). Tap **Approve & Run** below to activate.",
                        matched.name,
                        matched.actions.len()
                    ));
                } else {
                    sections.push(format!(
                        "Activated **{}** across {} device(s).",
                        matched.name,
                        res.get("succeeded").and_then(Value::as_u64).unwrap_or(0)
                    ));
                }
            } else {
                let names: Vec<String> = scenes.iter().map(|s| s.name.clone()).collect();
                sections.push(if names.is_empty() {
                    "You haven't created any Unified Scenes yet — head to **Lights → Circadian & Scenes** to create one in seconds.".into()
                } else {
                    format!("Your Unified Scenes: **{}**.", names.join("**, **"))
                });
            }
        }

        if lower.contains("camera")
            || lower.contains("door")
            || lower.contains("package")
            || lower.contains("delivery")
            || lower.contains("motion")
            || lower.contains("person")
            || lower.contains("car")
            || lower.contains("vehicle")
            || lower.contains("happened")
        {
            let args = json!({ "query": user_text, "hours": 24 });
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(actor, "search_camera_events", &args, false)
                .await;
            traces.push(build_trace_entry(
                "search_camera_events",
                &args,
                &res,
                t0.elapsed().as_millis() as u64,
            ));
            let captions = res
                .get("captions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let events = res
                .get("events")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !captions.is_empty() {
                let mut lines = vec!["**Recent Camera AI Captions:**".to_string()];
                for c in captions.iter().take(5) {
                    lines.push(format!(
                        "- **{}**: {}",
                        c.get("camera_name")
                            .and_then(Value::as_str)
                            .unwrap_or("Camera"),
                        c.get("caption").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                sections.push(lines.join("\n"));
            } else if !events.is_empty() {
                let mut lines = vec![format!(
                    "**Recent Camera Activity ({} events in last 24h):**",
                    events.len()
                )];
                for ev in events.iter().take(6) {
                    lines.push(format!(
                        "- **{}** on {} ({})",
                        ev.get("label")
                            .and_then(Value::as_str)
                            .unwrap_or("Activity"),
                        ev.get("camera_name")
                            .and_then(Value::as_str)
                            .unwrap_or("Camera"),
                        ev.get("time_local").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                sections.push(lines.join("\n"));
            } else {
                sections.push("No matching camera detections found in the last 24 hours.".into());
            }
        }

        if lower.contains("energy")
            || lower.contains("power")
            || lower.contains("cost")
            || lower.contains("watt")
            || lower.contains("bill")
            || lower.contains("poe")
            || lower.contains("electric")
        {
            let args = json!({});
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(actor, "get_energy_and_cost", &args, false)
                .await;
            traces.push(build_trace_entry(
                "get_energy_and_cost",
                &args,
                &res,
                t0.elapsed().as_millis() as u64,
            ));
            let live_w = res
                .pointer("/live_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let poe_w = res
                .pointer("/rack_poe_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let proj_mo = res
                .pointer("/projected_monthly_cost")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let cur = res
                .pointer("/currency")
                .and_then(Value::as_str)
                .unwrap_or("$");
            sections.push(format!(
                "**Energy & Cost Snapshot:** Live draw is **{live_w:.0}W** (Rack PoE: **{poe_w:.1}W**). Projected monthly spend: **{cur}{proj_mo:.2}/mo**."
            ));
        }

        if lower.contains("temp")
            || lower.contains("thermostat")
            || lower.contains("hvac")
            || lower.contains("climate")
            || lower.contains("heat")
            || lower.contains("cool")
        {
            let args = json!({});
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(actor, "get_climate_status", &args, false)
                .await;
            traces.push(build_trace_entry(
                "get_climate_status",
                &args,
                &res,
                t0.elapsed().as_millis() as u64,
            ));
            if let Some(arr) = res.get("thermostats").and_then(Value::as_array)
                && !arr.is_empty()
            {
                let mut lines = vec!["**Climate Status:**".to_string()];
                for t in arr {
                    lines.push(format!(
                        "- **{}**: {:.1}°F (mode: {}, humidity: {:.0}%)",
                        t.get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Thermostat"),
                        t.get("current_temp_f")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0),
                        t.get("hvac_mode").and_then(Value::as_str).unwrap_or("off"),
                        t.get("humidity").and_then(Value::as_f64).unwrap_or(0.0),
                    ));
                }
                sections.push(lines.join("\n"));
            }
        }

        if lower.contains("rss")
            || lower.contains("feed")
            || lower.contains("article")
            || lower.contains("news")
            || lower.contains("read")
        {
            let args = json!({ "unread_only": true, "limit": 6 });
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(actor, "search_rss_articles", &args, false)
                .await;
            traces.push(build_trace_entry(
                "search_rss_articles",
                &args,
                &res,
                t0.elapsed().as_millis() as u64,
            ));
            if let Some(arr) = res.get("articles").and_then(Value::as_array) {
                if arr.is_empty() {
                    sections.push("You have **0 unread RSS articles** — all caught up!".into());
                } else {
                    let mut lines = vec![format!("**Top {} Unread RSS Stories:**", arr.len())];
                    for a in arr {
                        lines.push(format!(
                            "- **{}** ({})",
                            a.get("title").and_then(Value::as_str).unwrap_or("Untitled"),
                            a.get("feed_title").and_then(Value::as_str).unwrap_or("RSS"),
                        ));
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        if lower.contains("maintenance")
            || lower.contains("house")
            || lower.contains("filter")
            || lower.contains("breaker")
            || lower.contains("asset")
            || lower.contains("due")
        {
            let args = json!({});
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(actor, "search_house_registry", &args, false)
                .await;
            traces.push(build_trace_entry(
                "search_house_registry",
                &args,
                &res,
                t0.elapsed().as_millis() as u64,
            ));
            let overdue = res
                .get("overdue_tasks")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let upcoming = res
                .get("upcoming_tasks")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let assets_n = res.get("asset_count").and_then(Value::as_u64).unwrap_or(0);
            sections.push(format!(
                "**House Registry:** {assets_n} tracked assets · **{overdue} overdue** and **{upcoming} upcoming** maintenance tasks."
            ));
        }

        if (lower.contains("turn on") || lower.contains("turn off") || lower.contains("cozy"))
            && lower.contains("light")
        {
            let turn_on = !lower.contains("turn off");
            let lights: Vec<_> = self
                .store()
                .list_resources()
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|r| r.kind == ResourceKind::Light)
                .collect();
            let matched = lights
                .iter()
                .find(|l| lower.contains(&l.name.to_ascii_lowercase()))
                .or_else(|| lights.first());
            if let Some(target) = matched {
                let args = if lower.contains("cozy") {
                    json!({ "resource_id": target.id, "resource_name": target.name, "kelvin": 2400, "brightness": 40 })
                } else {
                    json!({ "resource_id": target.id, "resource_name": target.name, "on": turn_on })
                };
                let t0 = Instant::now();
                let res = self
                    .execute_agent_tool(actor, "control_light", &args, cfg.allow_safe_auto_actions)
                    .await;
                traces.push(build_trace_entry(
                    "control_light",
                    &args,
                    &res,
                    t0.elapsed().as_millis() as u64,
                ));
                if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Ready to adjust **{}**. Tap **Approve & Run** below to confirm.",
                        target.name
                    ));
                } else {
                    sections.push(format!("Updated **{}**.", target.name));
                }
            }
        }

        if sections.is_empty() {
            let args = json!({});
            let t0 = Instant::now();
            let ov = self
                .execute_agent_tool(actor, "get_home_overview", &args, false)
                .await;
            traces.push(build_trace_entry(
                "get_home_overview",
                &args,
                &ov,
                t0.elapsed().as_millis() as u64,
            ));
            let total = ov
                .get("total_resources")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let offline = ov.get("offline_count").and_then(Value::as_u64).unwrap_or(0);
            let lights_on = ov.get("lights_on").and_then(Value::as_u64).unwrap_or(0);
            let cams = ov.get("camera_count").and_then(Value::as_u64).unwrap_or(0);
            sections.push(format!(
                "**Household Overview:** {total} devices ({offline} offline) · {cams} cameras · {lights_on} lights currently on.\n\n*Tip: Connect Ollama, OpenAI, Anthropic Claude, or Google Gemini via the **Model Settings** button above for full conversational reasoning, vision camera analysis, and multi-step home automation!*"
            ));
        }

        (sections.join("\n\n"), traces)
    }

    // ── Tool Execution Engine (14 Household Tools) ───────────────────────────

    async fn execute_agent_tool(
        &self,
        actor: &ActorContext,
        name: &str,
        args: &Value,
        allow_auto_mutate: bool,
    ) -> Value {
        match name {
            "get_home_overview" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let offline: Vec<String> = resources
                    .iter()
                    .filter(|r| {
                        r.health == ResourceHealth::Unreachable
                            || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
                    })
                    .map(|r| r.name.clone())
                    .collect();
                let lights_on = resources
                    .iter()
                    .filter(|r| {
                        r.kind == ResourceKind::Light
                            && r.state.get("on").and_then(Value::as_bool) == Some(true)
                    })
                    .count();
                let camera_count = resources
                    .iter()
                    .filter(|r| matches!(r.kind, ResourceKind::Camera | ResourceKind::Doorbell))
                    .count();
                let therm_temps: Vec<Value> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::Thermostat)
                    .map(|r| {
                        json!({
                            "name": r.name,
                            "temp_f": r.state.get("current_temp_f"),
                            "mode": r.state.get("hvac_mode"),
                        })
                    })
                    .collect();
                json!({
                    "total_resources": resources.len(),
                    "offline_count": offline.len(),
                    "offline_devices": offline,
                    "camera_count": camera_count,
                    "lights_on": lights_on,
                    "thermostats": therm_temps,
                })
            }
            "list_devices" => {
                let kind_filter = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let q = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let resources = self.store().list_resources().await.unwrap_or_default();
                let items: Vec<Value> = resources
                    .into_iter()
                    .filter(|r| {
                        let k = serde_json::to_value(r.kind)
                            .ok()
                            .and_then(|v| v.as_str().map(str::to_string))
                            .unwrap_or_default();
                        let ok_kind = kind_filter.as_deref().is_none_or(|kf| k.contains(kf));
                        let ok_q = q
                            .as_deref()
                            .is_none_or(|qs| r.name.to_ascii_lowercase().contains(qs));
                        ok_kind && ok_q
                    })
                    .take(40)
                    .map(|r| {
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "kind": r.kind,
                            "health": r.health,
                            "on": r.state.get("on"),
                            "brightness": r.state.get("brightness"),
                            "color_temp_k": r.state.get("color_temp_k"),
                            "current_temp_f": r.state.get("current_temp_f"),
                        })
                    })
                    .collect();
                json!({ "count": items.len(), "devices": items })
            }
            "search_camera_events" => {
                let hours = args
                    .get("hours")
                    .and_then(Value::as_i64)
                    .unwrap_or(24)
                    .clamp(1, 336);
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let cutoff = Utc::now() - chrono::Duration::hours(hours);
                let resources = self.store().list_resources().await.unwrap_or_default();
                let name_map: HashMap<ResourceId, String> =
                    resources.into_iter().map(|r| (r.id, r.name)).collect();

                let captions = self
                    .store()
                    .list_camera_event_captions(
                        None,
                        Some(cutoff.timestamp_millis()),
                        query.clone(),
                        15,
                    )
                    .await
                    .unwrap_or_default();
                let cap_json: Vec<Value> = captions
                    .into_iter()
                    .map(|c| {
                        json!({
                            "resource_id": c.resource_id,
                            "camera_name": name_map.get(&c.resource_id).cloned().unwrap_or_else(|| "Camera".into()),
                            "timestamp_ms": c.timestamp_ms,
                            "detection_type": c.detection_type,
                            "caption": c.caption,
                            "tags": c.tags,
                        })
                    })
                    .collect();

                let raw_events = self
                    .store()
                    .list_events(None, None, 250)
                    .await
                    .unwrap_or_default();
                let q_lower = query.as_deref().unwrap_or("").to_ascii_lowercase();
                let ev_json: Vec<Value> = raw_events
                    .into_iter()
                    .filter(|e| {
                        e.timestamp >= cutoff
                            && matches!(
                                e.event_type.as_str(),
                                "smart.detected" | "doorbell.ring" | "motion.detected"
                            )
                    })
                    .filter_map(|e| {
                        let cam_name = e
                            .resource_id
                            .and_then(|rid| name_map.get(&rid).cloned())
                            .or_else(|| {
                                e.payload
                                    .get("camera")
                                    .and_then(Value::as_str)
                                    .map(str::to_string)
                            })
                            .unwrap_or_else(|| "Camera".into());
                        let label = if e.event_type == "doorbell.ring" {
                            "Doorbell ring".to_string()
                        } else {
                            e.payload
                                .get("smart_type")
                                .and_then(Value::as_str)
                                .unwrap_or("motion")
                                .to_string()
                        };
                        if !q_lower.is_empty()
                            && !q_lower.contains("happened")
                            && !q_lower.contains("today")
                            && !q_lower.contains("camera")
                        {
                            let hay = format!("{} {}", cam_name, label).to_ascii_lowercase();
                            let words: Vec<&str> = q_lower
                                .split_whitespace()
                                .filter(|w| w.len() >= 3)
                                .collect();
                            if !words.is_empty() && !words.iter().any(|w| hay.contains(w)) {
                                return None;
                            }
                        }
                        let local_t = e
                            .timestamp
                            .with_timezone(&chrono::Local)
                            .format("%I:%M %p")
                            .to_string();
                        Some(json!({
                            "resource_id": e.resource_id,
                            "camera_name": cam_name,
                            "event_type": e.event_type,
                            "label": label,
                            "timestamp_ms": e.timestamp.timestamp_millis(),
                            "time_local": local_t,
                        }))
                    })
                    .take(15)
                    .collect();

                json!({
                    "window_hours": hours,
                    "captions": cap_json,
                    "events": ev_json,
                })
            }
            "analyze_camera_live" => {
                let target_id = self
                    .resolve_resource_arg(args, Some(ResourceKind::Camera))
                    .await;
                let Some(rid) = target_id else {
                    return json!({ "error": "Camera not found. Pass resource_id or camera_name." });
                };
                let q = args
                    .get("question")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                match self
                    .analyze_and_save_camera_caption(actor, rid, None, None, Some("live".into()), q)
                    .await
                {
                    Ok(cap) => json!({
                        "resource_id": cap.resource_id,
                        "caption": cap.caption,
                        "tags": cap.tags,
                        "model": cap.model,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "get_climate_status" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let thermostats: Vec<Value> = resources
                    .into_iter()
                    .filter(|r| r.kind == ResourceKind::Thermostat)
                    .map(|r| {
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "current_temp_f": r.state.get("current_temp_f"),
                            "target_heat_f": r.state.get("target_heat_f"),
                            "target_cool_f": r.state.get("target_cool_f"),
                            "humidity": r.state.get("humidity"),
                            "hvac_mode": r.state.get("hvac_mode"),
                            "hold_active": r.state.get("hold_active"),
                        })
                    })
                    .collect();
                json!({ "thermostats": thermostats })
            }
            "get_energy_and_cost" => {
                let settings = self
                    .store()
                    .get_preference("energy.settings_v1")
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| json!({ "rate_per_kwh": 0.16, "currency": "$" }));
                let rate = settings
                    .get("rate_per_kwh")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.16);
                let currency = settings
                    .get("currency")
                    .and_then(Value::as_str)
                    .unwrap_or("$");
                let overhead = settings
                    .get("always_on_overhead_watts")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut poe = 0.0;
                let mut plugs = 0.0;
                for r in &resources {
                    if let Some(w) = r
                        .state
                        .get("poe_watts")
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                    {
                        poe += w;
                    } else if let Some(w) = r
                        .state
                        .get("power_watts")
                        .or_else(|| r.state.get("current_power_w"))
                        .and_then(Value::as_f64)
                    {
                        plugs += w;
                    }
                }
                let live_watts = poe + plugs + overhead;
                let projected_monthly_kwh = (live_watts * 24.0 * 30.0) / 1000.0;
                json!({
                    "currency": currency,
                    "rate_per_kwh": rate,
                    "rack_poe_watts": (poe * 10.0).round() / 10.0,
                    "smart_plug_watts": (plugs * 10.0).round() / 10.0,
                    "live_watts": (live_watts * 10.0).round() / 10.0,
                    "projected_monthly_kwh": (projected_monthly_kwh * 10.0).round() / 10.0,
                    "projected_monthly_cost": (projected_monthly_kwh * rate * 100.0).round() / 100.0,
                })
            }
            "get_home_stats" => {
                let range = args
                    .get("range")
                    .and_then(Value::as_str)
                    .unwrap_or("30d")
                    .to_string();
                let now = Utc::now();
                let days = match range.as_str() {
                    "24h" => 1,
                    "7d" => 6,
                    "90d" => 89,
                    _ => 29,
                };
                let start = (now - chrono::Duration::days(days))
                    .format("%Y-%m-%d")
                    .to_string();
                let end = now.format("%Y-%m-%d").to_string();
                match self
                    .store()
                    .query_household_stats(range, start, end, now.year())
                    .await
                {
                    Ok(rep) => json!({
                        "total_events": rep.total_events,
                        "total_commands": rep.total_commands,
                        "security": rep.security,
                        "climate": rep.climate,
                        "network": rep.network,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "search_house_registry" => {
                let q = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let assets = self
                    .store()
                    .list_house_assets(None)
                    .await
                    .unwrap_or_default();
                let tasks = self
                    .store()
                    .list_house_maintenance_tasks(None)
                    .await
                    .unwrap_or_default();
                let now = Utc::now();
                let matched_assets: Vec<Value> = assets
                    .iter()
                    .filter(|a| {
                        q.as_deref().is_none_or(|qs| {
                            a.name.to_ascii_lowercase().contains(qs)
                                || a.category.to_ascii_lowercase().contains(qs)
                        })
                    })
                    .take(15)
                    .map(|a| {
                        json!({
                            "id": a.id,
                            "name": a.name,
                            "category": a.category,
                            "manufacturer": a.manufacturer,
                            "model": a.model,
                        })
                    })
                    .collect();
                let mut overdue = Vec::new();
                let mut upcoming = Vec::new();
                for t in &tasks {
                    if t.status.eq_ignore_ascii_case("completed") {
                        continue;
                    }
                    if let Some(due) = t.next_due_at {
                        let item = json!({
                            "title": t.title,
                            "asset_name": t.asset_name,
                            "due": due.format("%Y-%m-%d").to_string(),
                        });
                        if due < now {
                            overdue.push(item);
                        } else if due <= now + chrono::Duration::days(30) {
                            upcoming.push(item);
                        }
                    }
                }
                json!({
                    "asset_count": assets.len(),
                    "assets": matched_assets,
                    "overdue_tasks": overdue,
                    "upcoming_tasks": upcoming,
                })
            }
            "search_rss_articles" => {
                let unread_only = args
                    .get("unread_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let saved_only = args
                    .get("saved_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(10)
                    .clamp(1, 25);
                let articles = self
                    .store()
                    .list_feed_articles(None, unread_only, saved_only, query, limit)
                    .await
                    .unwrap_or_default();
                let items: Vec<Value> = articles
                    .into_iter()
                    .map(|a| {
                        json!({
                            "id": a.id,
                            "title": a.title,
                            "feed_title": a.feed_title,
                            "url": a.url,
                            "summary": a.summary.map(|s| s.chars().take(240).collect::<String>()),
                            "is_read": a.is_read,
                            "is_saved": a.is_saved,
                        })
                    })
                    .collect();
                json!({ "count": items.len(), "articles": items })
            }
            "list_unified_scenes" => {
                let scenes = self.list_unified_scenes().await.unwrap_or_default();
                let adaptive = self.get_adaptive_lighting_status().await.ok();
                json!({
                    "scenes": scenes.iter().map(|s| json!({
                        "id": s.id,
                        "name": s.name,
                        "description": s.description,
                        "action_count": s.actions.len(),
                    })).collect::<Vec<_>>(),
                    "adaptive_lighting": adaptive.map(|a| json!({
                        "enabled": a.config.enabled,
                        "phase": a.current.phase,
                        "kelvin": a.current.kelvin,
                        "brightness": a.current.brightness,
                    })),
                })
            }
            // ── Mutating Household Tools (Guarded by Safety & Permission Scope) ──
            "control_light" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Light))
                    .await
                else {
                    return json!({ "error": "Light not found. Specify resource_id or resource_name." });
                };
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_light",
                        "arguments": args,
                        "summary": "Adjust light power / brightness / color temperature",
                    });
                }
                let (cmd, input) = if let Some(k) = args.get("kelvin").and_then(Value::as_u64) {
                    let mut obj = json!({ "color_temp_k": k.clamp(2000, 6500) });
                    if let Some(b) = args.get("brightness").and_then(Value::as_u64)
                        && let Some(m) = obj.as_object_mut()
                    {
                        m.insert("brightness".into(), json!(b.clamp(0, 100)));
                    }
                    ("light.set_color_temp", obj)
                } else if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                    (
                        "light.set_brightness",
                        json!({ "brightness": b.clamp(0, 100) }),
                    )
                } else {
                    let on = args.get("on").and_then(Value::as_bool).unwrap_or(true);
                    ("switch.set_state", json!({ "on": on }))
                };
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: cmd.into(),
                    input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(5000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "resource_id": rid, "command": cmd }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "activate_unified_scene" => {
                let scene_ref = args
                    .get("scene_id")
                    .or_else(|| args.get("scene_name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if scene_ref.is_empty() {
                    return json!({ "error": "scene_id or scene_name is required" });
                }
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "activate_unified_scene",
                        "arguments": args,
                        "summary": format!("Activate unified scene '{scene_ref}'"),
                    });
                }
                match self.activate_unified_scene(actor, scene_ref).await {
                    Ok(rep) => json!(rep),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "set_thermostat" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Thermostat))
                    .await
                else {
                    return json!({ "error": "Thermostat not found." });
                };
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "set_thermostat",
                        "arguments": args,
                        "summary": "Update thermostat mode or target temperature",
                    });
                }
                let (cmd, input) = if args
                    .get("resume_schedule")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    ("climate.resume_schedule", json!({}))
                } else if let Some(cm) = args.get("comfort_mode").and_then(Value::as_str) {
                    ("climate.set_comfort_mode", json!({ "comfort_mode": cm }))
                } else if let Some(tf) = args.get("target_temp_f").and_then(Value::as_f64) {
                    let mut obj = json!({ "target_temp_f": tf.clamp(50.0, 88.0) });
                    if let Some(m) = args.get("mode").and_then(Value::as_str)
                        && let Some(map) = obj.as_object_mut()
                    {
                        map.insert("mode".into(), json!(m));
                    }
                    ("climate.set_target_temperature", obj)
                } else if let Some(m) = args.get("mode").and_then(Value::as_str) {
                    ("climate.set_mode", json!({ "mode": m }))
                } else {
                    return json!({ "error": "Specify target_temp_f, mode, comfort_mode, or resume_schedule." });
                };
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: cmd.into(),
                    input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(8000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "resource_id": rid, "command": cmd }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "snooze_camera_alerts" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Camera))
                    .await
                else {
                    return json!({ "error": "Camera not found." });
                };
                let minutes = args
                    .get("minutes")
                    .and_then(Value::as_i64)
                    .unwrap_or(30)
                    .clamp(0, 1440);
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "snooze_camera_alerts",
                        "arguments": json!({ "resource_id": rid, "minutes": minutes }),
                        "summary": format!("Snooze camera alerts for {minutes} minutes"),
                    });
                }
                let now_ms = Utc::now().timestamp_millis();
                let mut map = match self.store().get_preference("camera_alert_snooze").await {
                    Ok(Some(Value::Object(m))) => m,
                    _ => serde_json::Map::new(),
                };
                if minutes == 0 {
                    map.remove(&rid.to_string());
                } else {
                    map.insert(rid.to_string(), json!(now_ms + minutes * 60_000));
                }
                let _ = self
                    .store()
                    .set_preference("camera_alert_snooze".into(), Value::Object(map))
                    .await;
                json!({ "ok": true, "resource_id": rid, "minutes": minutes })
            }
            _ => json!({ "error": format!("unknown tool '{name}'") }),
        }
    }

    async fn resolve_resource_arg(
        &self,
        args: &Value,
        preferred_kind: Option<ResourceKind>,
    ) -> Option<ResourceId> {
        if let Some(raw) = args.get("resource_id").and_then(Value::as_str)
            && let Ok(rid) = raw.parse::<ResourceId>()
        {
            return Some(rid);
        }
        let resources = self.store().list_resources().await.ok()?;
        let name_q = args
            .get("resource_name")
            .or_else(|| args.get("camera_name"))
            .or_else(|| args.get("name"))
            .and_then(Value::as_str)
            .map(|s| s.to_ascii_lowercase());

        if let Some(nq) = name_q {
            if let Some(exact) = resources.iter().find(|r| r.name.to_ascii_lowercase() == nq) {
                return Some(exact.id);
            }
            if let Some(part) = resources
                .iter()
                .find(|r| r.name.to_ascii_lowercase().contains(&nq))
            {
                return Some(part.id);
            }
        }
        if let Some(pk) = preferred_kind {
            return resources
                .iter()
                .find(|r| {
                    r.kind == pk || (pk == ResourceKind::Camera && r.kind == ResourceKind::Doorbell)
                })
                .map(|r| r.id);
        }
        None
    }
}

// ── Prompt & Tool Schema Helpers ─────────────────────────────────────────────

fn build_vision_prompt(
    camera_name: &str,
    detection_type: &str,
    custom_question: Option<&str>,
    household_context: &str,
) -> String {
    let mut prompt = format!(
        "You are Sentinel, a private local home-security vision assistant inspecting a snapshot from '{camera_name}' (trigger: {detection_type}). "
    );
    if !household_context.trim().is_empty() {
        prompt.push_str(&format!(
            "Household context: {}. ",
            household_context.trim()
        ));
    }
    if let Some(q) = custom_question.filter(|s| !s.trim().is_empty()) {
        prompt.push_str(&format!("Answer specifically: {q} "));
    } else {
        prompt.push_str(
            "Describe clearly in 1 concise sentence what person, vehicle, package, animal, or activity is visible (mention clothing/vehicle color or package location if clear). ",
        );
    }
    prompt.push_str(
        r#"Respond ONLY with compact JSON: {"caption": "one crisp sentence", "tags": ["keyword1", "keyword2"]}."#,
    );
    prompt
}

fn parse_caption_json_or_text(raw: &str) -> (String, Vec<String>) {
    let trimmed = raw.trim();
    let json_slice = if let (Some(a), Some(b)) = (trimmed.find('{'), trimmed.rfind('}'))
        && b > a
    {
        &trimmed[a..=b]
    } else {
        trimmed
    };
    if let Ok(val) = serde_json::from_str::<Value>(json_slice)
        && let Some(cap) = val.get("caption").and_then(Value::as_str)
    {
        let tags: Vec<String> = val
            .get("tags")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .take(8)
                    .collect()
            })
            .unwrap_or_default();
        return (cap.trim().to_string(), tags);
    }
    let clean = trimmed
        .trim_matches('`')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (clean.chars().take(280).collect(), Vec::new())
}

fn build_agent_system_prompt(custom_instructions: &str) -> String {
    let now_str = chrono::Local::now().format("%A, %B %e, %Y at %I:%M %p");
    let mut p = format!(
        "You are Sentinel, an intelligent, private, self-hosted household control assistant running locally on the homeowner's server. Current local time: {now_str}.\n\
        Use the provided tools to inspect live cameras & AI event captions, lights (Philips Hue & LIFX), Unified Scenes, Ecobee thermostats, energy/PoE costs, House Operations maintenance/assets, Home Stats, and RSS Reader articles.\n\
        Be concise, accurate, and grounded strictly in tool outputs. Never fabricate device states or camera sightings. When a tool returns `pending_approval: true`, explain clearly that the user can click Approve & Run below."
    );
    if !custom_instructions.trim().is_empty() {
        p.push_str("\n\nHomeowner instructions & household memory:\n");
        p.push_str(custom_instructions.trim());
    }
    p
}

fn build_trace_entry(tool: &str, args: &Value, result: &Value, duration_ms: u64) -> Value {
    let pending = result
        .get("pending_approval")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_err = result.get("error").is_some();
    let status = if pending {
        "pending_approval"
    } else if has_err {
        "error"
    } else {
        "ok"
    };
    json!({
        "tool": tool,
        "status": status,
        "duration_ms": duration_ms,
        "arguments": args,
        "result": result,
    })
}

fn build_agent_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "get_home_overview",
            "description": "Get live household summary: device counts, offline devices, cameras, lights currently on, and thermostat temps.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_devices",
            "description": "List household devices (cameras, lights, light_groups, thermostats, switches, network) with IDs and live state.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "description": "Optional kind filter: camera, light, light_group, thermostat, switch" },
                    "query": { "type": "string", "description": "Optional name substring filter" }
                }
            }
        }),
        json!({
            "name": "search_camera_events",
            "description": "Search AI camera event captions and Protect detection events in natural language (e.g., packages, vehicles, front door, people).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Natural language search terms" },
                    "hours": { "type": "integer", "description": "Lookback hours (default 24, max 336)" }
                }
            }
        }),
        json!({
            "name": "analyze_camera_live",
            "description": "Capture a live snapshot from a camera right now and analyze what is currently visible using the Vision model.",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string", "description": "Camera name or partial name" },
                    "resource_id": { "type": "string", "description": "Optional camera UUID" },
                    "question": { "type": "string", "description": "Specific question to answer about the live view" }
                }
            }
        }),
        json!({
            "name": "get_climate_status",
            "description": "Inspect all thermostats: indoor temp, humidity, HVAC mode, heat/cool setpoints, and active holds.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_energy_and_cost",
            "description": "Get live Rack PoE & smart-plug watt draw, utility tariff rate, and projected monthly electricity spend.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_home_stats",
            "description": "Query pre-aggregated household telemetry stats over 24h, 7d, 30d, or 90d.",
            "parameters": {
                "type": "object",
                "properties": {
                    "range": { "type": "string", "enum": ["24h", "7d", "30d", "90d"] }
                }
            }
        }),
        json!({
            "name": "search_house_registry",
            "description": "Search House Operations assets (appliances, HVAC, electrical panel) and overdue/upcoming maintenance tasks.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional asset name or category filter" }
                }
            }
        }),
        json!({
            "name": "search_rss_articles",
            "description": "Search RSS feeds and Reading List articles (unread, saved, or by keyword) to summarize news.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "unread_only": { "type": "boolean" },
                    "saved_only": { "type": "boolean" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "list_unified_scenes",
            "description": "List cross-brand Unified Scenes (Hue + LIFX + Ecobee) and Circadian Adaptive Lighting status.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "control_light",
            "description": "Turn a Hue or LIFX light on/off, set brightness (0-100), or set Kelvin color temp (2000-6500).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_id": { "type": "string" },
                    "resource_name": { "type": "string" },
                    "on": { "type": "boolean" },
                    "brightness": { "type": "integer" },
                    "kelvin": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "activate_unified_scene",
            "description": "Activate a Unified Cross-Brand Scene by name or ID across Hue, LIFX, and Ecobee.",
            "parameters": {
                "type": "object",
                "properties": {
                    "scene_name": { "type": "string" },
                    "scene_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "set_thermostat",
            "description": "Set thermostat target temperature (°F), mode (heat/cool/auto/off), comfort_mode (home/sleep/away), or resume_schedule.",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_name": { "type": "string" },
                    "target_temp_f": { "type": "number" },
                    "mode": { "type": "string" },
                    "comfort_mode": { "type": "string" },
                    "resume_schedule": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "snooze_camera_alerts",
            "description": "Snooze push alerts for a specific camera for N minutes (0 clears snooze).",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "minutes": { "type": "integer" }
                }
            }
        }),
    ]
}
