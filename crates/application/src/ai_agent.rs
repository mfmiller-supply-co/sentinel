//! Pluggable, Upgradeable Agentic AI Engine for Sentinel:
//! - Encrypted multi-provider config & swappable Model Profiles (`local`, `ollama`, `openai`, `anthropic`, `gemini`)
//! - Persistent Adaptive Household Memory & Behavioral Habit Learning
//! - Automatic & on-demand AI Camera Vision Event Captioning + Semantic Timeline Search
//! - 22-Tool Multi-Turn Agentic Home Chat with Real-Time SSE Streaming & Safety Guardrails

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64_STD;
use chrono::{Datelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Semaphore, mpsc};
use tokio::task::JoinSet;
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, DomainError, DomainEvent, DomainResult,
    PermissionScope, Resource, ResourceHealth, ResourceId, ResourceKind,
};
use sentinel_storage::{
    AiChatMessageRecord, AiChatSessionRecord, AiMemoryRecord, CameraEventCaptionRecord,
    NewCameraEventCaption, UpsertAiMemory,
};

use crate::AppService;
use crate::ai_memory::AgentStreamEvent;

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
    #[serde(default = "default_temperature")]
    pub temperature: f64,
    #[serde(default = "default_max_rounds")]
    pub max_tool_rounds: usize,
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
fn default_temperature() -> f64 {
    0.2
}
fn default_max_rounds() -> usize {
    8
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
            temperature: default_temperature(),
            max_tool_rounds: default_max_rounds(),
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
    pub temperature: f64,
    pub max_tool_rounds: usize,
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
    #[serde(default = "default_temperature")]
    pub temperature: f64,
    #[serde(default = "default_max_rounds")]
    pub max_tool_rounds: usize,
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

#[derive(Debug, Clone)]
struct EffectiveModelRuntime {
    provider: String,
    base_url: String,
    chat_model: String,
    vision_model: String,
    api_key: Option<String>,
    system_prompt_extra: String,
    temperature: f64,
    max_tool_rounds: usize,
    allow_safe_auto_actions: bool,
}

// ── Rate Limiter for Background Auto-Captioning ──────────────────────────────

static CAPTION_SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
static CAPTION_COOLDOWN: OnceLock<Mutex<HashMap<ResourceId, Instant>>> = OnceLock::new();

fn caption_semaphore() -> Arc<Semaphore> {
    CAPTION_SEM
        .get_or_init(|| Arc::new(Semaphore::new(1)))
        .clone()
}

pub(crate) fn default_base_url(provider: &str) -> &'static str {
    match provider {
        "ollama" => "http://127.0.0.1:11434",
        "openai" => "https://api.openai.com/v1",
        "anthropic" => "https://api.anthropic.com",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta",
        _ => "",
    }
}

pub(crate) fn default_chat_model(provider: &str) -> &'static str {
    match provider {
        "ollama" => "qwen2.5:7b",
        "openai" => "gpt-4o-mini",
        "anthropic" => "claude-sonnet-4-20250514",
        "gemini" => "gemini-2.5-flash",
        _ => "sentinel-local-v2",
    }
}

pub(crate) fn default_vision_model(provider: &str) -> &'static str {
    match provider {
        "ollama" => "llava",
        "openai" => "gpt-4o-mini",
        "anthropic" => "claude-sonnet-4-20250514",
        "gemini" => "gemini-2.5-flash",
        _ => "sentinel-local-heuristic",
    }
}

pub(crate) fn normalize_provider(raw: &str) -> String {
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
        .timeout(Duration::from_secs(60))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn emit_stream(tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>, ev: AgentStreamEvent) {
    if let Some(sender) = tx {
        let _ = sender.send(ev);
    }
}

fn human_tool_label(name: &str) -> &'static str {
    match name {
        "get_home_overview" => "Checking household overview",
        "list_devices" => "Listing devices & rooms",
        "control_lights" => "Adjusting lights",
        "activate_hue_scene" => "Activating Hue scene",
        "list_unified_scenes" => "Checking scenes & circadian curve",
        "activate_unified_scene" => "Running unified scene",
        "create_unified_scene" => "Saving unified scene",
        "set_adaptive_lighting" => "Updating adaptive lighting",
        "get_climate_status" => "Checking thermostats",
        "set_thermostat" => "Adjusting thermostat",
        "search_camera_events" => "Searching camera timeline & captions",
        "analyze_camera_live" => "Inspecting live camera snapshot",
        "snooze_camera_alerts" => "Updating camera alert snooze",
        "send_doorbell_message" => "Updating doorbell screen",
        "get_energy_and_cost" => "Calculating live power & cost",
        "get_home_stats" => "Querying household stats",
        "search_house_registry" => "Searching house registry & maintenance",
        "search_house_manuals" => "Searching indexed PDF manuals",
        "list_automations" => "Listing automations",
        "toggle_automation" => "Updating automation state",
        "search_rss_articles" => "Checking RSS feeds",
        "clip_url_to_reader" => "Clipping URL to Reading List",
        "remember_fact" => "Saving to Sentinel Memory",
        "forget_memory" => "Updating Sentinel Memory",
        "list_memories" => "Reviewing learned memories",
        "control_appliance" => "Controlling appliance / smart plug",
        "get_network_status" => "Inspecting UniFi network & clients",
        "get_guest_wifi" => "Checking Guest Wi-Fi & passes",
        "create_guest_wifi_pass" => "Preparing Guest Wi-Fi pass",
        "get_daily_briefing" => "Compiling live Daily Home Briefing",
        "get_security_posture" => "Auditing household security posture",
        "list_camera_bookmarks" => "Listing camera bookmarks",
        "create_camera_bookmark" => "Bookmarking camera clip",
        "log_house_maintenance" => "Logging house maintenance",
        "create_automation_recipe" => "Drafting automation recipe",
        "dry_run_automation" => "Simulating automation dry-run",
        "list_memory_modules" => "Scanning Neural Core memory modules",
        "toggle_or_sync_memory_module" => "Updating Neural Core memory module",
        "send_household_push" => "Preparing household push alert",
        "list_linked_devices" => "Checking linked household displays",
        "control_device_display" => "Preparing remote display handoff",
        "get_recent_activity" => "Checking command & automation history",
        "list_household_members" => "Checking household members & assignments",
        "add_family_member" => "Adding household family profile",
        "assign_device_to_member" => "Assigning device to family member",
        _ => "Running Sentinel tool",
    }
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
            temperature: cfg.temperature.clamp(0.0, 2.0),
            max_tool_rounds: cfg.max_tool_rounds.clamp(1, 12),
            provider,
        }
    }

    fn decrypt_secret_opt(&self, enc: Option<&str>) -> Option<String> {
        let s = enc?;
        if s.is_empty() {
            return None;
        }
        self.store().secrets().decrypt_string(s).ok()
    }

    async fn resolve_runtime(&self, profile_id: Option<&str>) -> EffectiveModelRuntime {
        let base_cfg = self.load_stored_ai_config().await;
        if let Some(pid) = profile_id.filter(|s| !s.trim().is_empty())
            && let Ok(Some(prof)) = self.store().get_ai_model_profile(pid.to_string()).await
        {
            let provider = normalize_provider(&prof.provider);
            let mut prompt_parts = Vec::new();
            if !base_cfg.custom_instructions.trim().is_empty() {
                prompt_parts.push(base_cfg.custom_instructions.trim().to_string());
            }
            if !prof.system_prompt.trim().is_empty()
                && prof.system_prompt.trim() != base_cfg.custom_instructions.trim()
            {
                prompt_parts.push(prof.system_prompt.trim().to_string());
            }
            return EffectiveModelRuntime {
                base_url: if prof.base_url.trim().is_empty() {
                    default_base_url(&provider).to_string()
                } else {
                    prof.base_url.trim_end_matches('/').to_string()
                },
                chat_model: if prof.chat_model.trim().is_empty() {
                    default_chat_model(&provider).to_string()
                } else {
                    prof.chat_model
                },
                vision_model: if prof.vision_model.trim().is_empty() {
                    default_vision_model(&provider).to_string()
                } else {
                    prof.vision_model
                },
                api_key: self
                    .decrypt_secret_opt(prof.api_key_encrypted.as_deref())
                    .or_else(|| self.decrypt_secret_opt(base_cfg.api_key_encrypted.as_deref())),
                system_prompt_extra: prompt_parts.join("\n\n"),
                temperature: prof.temperature.clamp(0.0, 2.0),
                max_tool_rounds: (prof.max_tool_rounds as usize).clamp(1, 12),
                allow_safe_auto_actions: base_cfg.allow_safe_auto_actions,
                provider,
            };
        }

        let provider = normalize_provider(&base_cfg.provider);
        EffectiveModelRuntime {
            base_url: if base_cfg.base_url.trim().is_empty() {
                default_base_url(&provider).to_string()
            } else {
                base_cfg.base_url.trim_end_matches('/').to_string()
            },
            chat_model: if base_cfg.chat_model.trim().is_empty() {
                default_chat_model(&provider).to_string()
            } else {
                base_cfg.chat_model
            },
            vision_model: if base_cfg.vision_model.trim().is_empty() {
                default_vision_model(&provider).to_string()
            } else {
                base_cfg.vision_model
            },
            api_key: self.decrypt_secret_opt(base_cfg.api_key_encrypted.as_deref()),
            system_prompt_extra: base_cfg.custom_instructions,
            temperature: base_cfg.temperature.clamp(0.0, 2.0),
            max_tool_rounds: base_cfg.max_tool_rounds.clamp(1, 12),
            allow_safe_auto_actions: base_cfg.allow_safe_auto_actions,
            provider,
        }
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
            custom_instructions: req.custom_instructions.trim().chars().take(4000).collect(),
            temperature: req.temperature.clamp(0.0, 2.0),
            max_tool_rounds: req.max_tool_rounds.clamp(1, 12),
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
        let rt = self.resolve_runtime(None).await;
        let client = ai_http_client();

        match rt.provider.as_str() {
            "local" => AiProviderTestResult {
                ok: true,
                provider: rt.provider,
                latency_ms: started.elapsed().as_millis() as u64,
                message: "Built-in Sentinel Local Agent v2 is active (zero external API required). Add Ollama, OpenAI, Claude, or Gemini anytime.".into(),
                available_models: vec!["sentinel-local-v2".into()],
            },
            "ollama" => {
                let url = format!("{}/api/tags", rt.base_url);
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
                            provider: rt.provider,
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
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Ollama returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Could not reach Ollama at {}: {e}", rt.base_url),
                        available_models: Vec::new(),
                    },
                }
            }
            "openai" => {
                let url = format!("{}/models", rt.base_url);
                let mut req = client.get(&url);
                if let Some(ref key) = rt.api_key {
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
                            provider: rt.provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!(
                                "Connected to OpenAI-compatible endpoint ({} models).",
                                models.len()
                            ),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!(
                            "Endpoint returned HTTP {} (check API key / base URL).",
                            resp.status()
                        ),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            "anthropic" => {
                let Some(key) = rt.api_key else {
                    return AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: "Anthropic API key is required.".into(),
                        available_models: Vec::new(),
                    };
                };
                let url = format!("{}/v1/models", rt.base_url);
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
                            provider: rt.provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!(
                                "Connected to Anthropic Claude ({} models).",
                                models.len()
                            ),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Anthropic returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            "gemini" => {
                let Some(key) = rt.api_key else {
                    return AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: "Gemini API key is required.".into(),
                        available_models: Vec::new(),
                    };
                };
                let url = format!("{}/models?key={key}", rt.base_url);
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
                            provider: rt.provider,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!("Connected to Google Gemini ({} models).", models.len()),
                            available_models: models,
                        }
                    }
                    Ok(resp) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Gemini returned HTTP {}", resp.status()),
                        available_models: Vec::new(),
                    },
                    Err(e) => AiProviderTestResult {
                        ok: false,
                        provider: rt.provider,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!("Connection error: {e}"),
                        available_models: Vec::new(),
                    },
                }
            }
            _ => AiProviderTestResult {
                ok: true,
                provider: rt.provider,
                latency_ms: 0,
                message: "Local mode active.".into(),
                available_models: vec!["sentinel-local-v2".into()],
            },
        }
    }

    // ── Camera Vision Event Captioning ───────────────────────────────────────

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
        let rt = self.resolve_runtime(None).await;

        let mut caption_text = String::new();
        let mut tags: Vec<String> = vec![det.clone()];
        let mut used_provider = "local".to_string();
        let mut used_model = "sentinel-local-heuristic".to_string();

        if rt.provider != "local"
            && let Ok(jpeg) = self.fetch_resource_snapshot(actor, resource_id).await
            && !jpeg.is_empty()
        {
            let prompt = build_vision_prompt(
                &res.name,
                &det,
                custom_question.as_deref(),
                &rt.system_prompt_extra,
            );
            if let Ok((cap, parsed_tags)) = self.call_vision_model(&rt, &jpeg, &prompt).await {
                caption_text = cap;
                for t in parsed_tags {
                    if !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
                        tags.push(t);
                    }
                }
                used_provider = rt.provider;
                used_model = rt.vision_model;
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
                "{det_label} at {} around {}. (Configure Ollama, OpenAI, Claude, or Gemini Vision in Assistant Settings for detailed visual descriptions.)",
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
        rt: &EffectiveModelRuntime,
        jpeg: &[u8],
        prompt: &str,
    ) -> Result<(String, Vec<String>), String> {
        let b64 = B64_STD.encode(jpeg);
        let client = ai_http_client();

        let raw_text = match rt.provider.as_str() {
            "ollama" => {
                let body = json!({
                    "model": rt.vision_model,
                    "stream": false,
                    "messages": [{
                        "role": "user",
                        "content": prompt,
                        "images": [b64],
                    }]
                });
                let resp = client
                    .post(format!("{}/api/chat", rt.base_url))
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
                    "model": rt.vision_model,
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
                    .post(format!("{}/chat/completions", rt.base_url))
                    .json(&body);
                if let Some(ref key) = rt.api_key {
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
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Anthropic API key".to_string())?;
                let body = json!({
                    "model": rt.vision_model,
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
                    .post(format!("{}/v1/messages", rt.base_url))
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
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Gemini API key".to_string())?;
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
                        "{}/models/{}:generateContent?key={key}",
                        rt.base_url, rt.vision_model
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

    // ── Agentic Home Chat Loop (Sync + Live SSE Streaming) ───────────────────

    pub async fn run_agent_chat_turn(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
    ) -> DomainResult<AgentChatTurnResponse> {
        self.run_agent_chat_turn_internal(
            actor,
            session_id,
            user_text,
            profile_id,
            pinned_modules,
            None,
        )
        .await
    }

    pub async fn run_agent_chat_turn_streaming(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        stream_tx: mpsc::UnboundedSender<AgentStreamEvent>,
    ) {
        match self
            .run_agent_chat_turn_internal(
                actor,
                session_id,
                user_text,
                profile_id,
                pinned_modules,
                Some(stream_tx.clone()),
            )
            .await
        {
            Ok(response) => {
                let _ = stream_tx.send(AgentStreamEvent::Done { response });
            }
            Err(e) => {
                let _ = stream_tx.send(AgentStreamEvent::Error {
                    message: e.to_string(),
                });
            }
        }
    }

    async fn run_agent_chat_turn_internal(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        stream_tx: Option<mpsc::UnboundedSender<AgentStreamEvent>>,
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
            .list_ai_chat_messages(session.id.clone(), 28)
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

        // Refresh learned behavioral habits lazily (15m throttle) and load all persistent memories
        emit_stream(
            &stream_tx,
            AgentStreamEvent::Status {
                message: "Loading household memory & state…".into(),
            },
        );
        self.maybe_refresh_behavioral_habits(actor).await;
        let memories = self
            .store()
            .list_ai_memories(Some(actor.actor_id), 45)
            .await
            .unwrap_or_default();

        // Resolve active Memory Modules (always-on, topic-matched, time-scheduled, pinned & @mentions)
        let resolved_modules = self
            .resolve_active_memory_modules(actor, trimmed, pinned_modules)
            .await;

        if !resolved_modules.loaded.is_empty() {
            emit_stream(
                &stream_tx,
                AgentStreamEvent::ModulesLoaded {
                    modules: resolved_modules.loaded.clone(),
                    total_tokens: resolved_modules.total_tokens,
                },
            );
        }

        let rt = self.resolve_runtime(profile_id).await;

        let (reply_text, mut tool_traces) = if rt.provider == "local" {
            self.run_local_zero_key_agent(actor, &rt, trimmed, &resolved_modules, &stream_tx)
                .await
        } else {
            match self
                .run_llm_agent_loop(
                    actor,
                    &rt,
                    &memories,
                    &resolved_modules.prompt_block,
                    &history,
                    trimmed,
                    &stream_tx,
                )
                .await
            {
                Ok(res) => res,
                Err(err) => {
                    tracing::warn!(
                        provider = %rt.provider,
                        error = %err,
                        "LLM agent call failed; falling back to Sentinel Local Agent"
                    );
                    let (fallback_text, mut traces) = self
                        .run_local_zero_key_agent(
                            actor,
                            &rt,
                            trimmed,
                            &resolved_modules,
                            &stream_tx,
                        )
                        .await;
                    traces.insert(
                        0,
                        json!({
                            "tool": "provider_fallback",
                            "status": "warn",
                            "summary": format!("Provider ({}) error: {err}. Used Sentinel Local Agent.", rt.provider),
                        }),
                    );
                    (fallback_text, traces)
                }
            }
        };

        // Deterministic post-turn anti-hallucination grounding audit
        let audit = crate::ai_guardrails::audit_reply_against_traces(&reply_text, &tool_traces);
        let reply_text = audit.final_reply;
        tool_traces.push(json!({
            "tool": "guardrail_audit",
            "status": if audit.verdict == "unverified_claim_caught" { "warn" } else { "ok" },
            "summary": format!("Grounding: {}", audit.verdict),
            "result": {
                "verdict": audit.verdict,
                "verified_tool_count": audit.verified_tool_count,
                "mutating_succeeded": audit.mutating_succeeded,
                "pending_approvals": audit.pending_approvals,
                "tool_errors": audit.tool_errors,
                "warnings": audit.warnings,
            }
        }));

        if !resolved_modules.loaded.is_empty() {
            tool_traces.insert(
                0,
                json!({
                    "tool": "memory_modules",
                    "status": "ok",
                    "summary": format!(
                        "Loaded {} memory module{} (~{} tokens)",
                        resolved_modules.loaded.len(),
                        if resolved_modules.loaded.len() == 1 { "" } else { "s" },
                        resolved_modules.total_tokens
                    ),
                    "result": {
                        "modules": resolved_modules.loaded,
                        "total_tokens": resolved_modules.total_tokens,
                    }
                }),
            );
        }

        // Stream reply smoothly in small chunks so the UI renders responsive live typing
        if stream_tx.is_some() && !reply_text.is_empty() {
            let words: Vec<&str> = reply_text.split_inclusive(char::is_whitespace).collect();
            let chunk_size = if words.len() > 80 { 4 } else { 2 };
            for chunk in words.chunks(chunk_size) {
                emit_stream(
                    &stream_tx,
                    AgentStreamEvent::Delta {
                        text: chunk.concat(),
                    },
                );
                tokio::time::sleep(Duration::from_millis(12)).await;
            }
        }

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
        if let Err(msg) =
            crate::ai_guardrails::validate_tool_arguments(&req.tool_name, &req.arguments)
        {
            return Ok(json!({ "error": msg, "guardrail_blocked": true }));
        }
        let out = self
            .execute_agent_tool(
                actor,
                &req.tool_name,
                &req.arguments,
                true,
                true,
                None,
                &None,
            )
            .await;
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_llm_agent_loop(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        memories: &[AiMemoryRecord],
        modules_prompt_block: &str,
        history: &[AiChatMessageRecord],
        user_text: &str,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> Result<(String, Vec<Value>), String> {
        let client = ai_http_client();
        let system_prompt =
            build_agent_system_prompt(&rt.system_prompt_extra, memories, modules_prompt_block);
        let tool_defs = build_agent_tool_definitions();
        let max_rounds = rt.max_tool_rounds.clamp(1, 12);

        let mut traces: Vec<Value> = Vec::new();
        let mut guard = crate::ai_guardrails::TurnExecutionGuard::new(user_text);

        match rt.provider.as_str() {
            "openai" | "ollama" => {
                let mut messages: Vec<Value> = vec![json!({
                    "role": "system",
                    "content": system_prompt,
                })];
                for m in history
                    .iter()
                    .rev()
                    .take(16)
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

                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Thinking with {}…", rt.chat_model)
                            } else {
                                "Synthesizing results…".into()
                            },
                        },
                    );
                    let (endpoint, body) = if rt.provider == "ollama" {
                        (
                            format!("{}/api/chat", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "stream": false,
                                "options": { "temperature": rt.temperature },
                                "messages": messages,
                                "tools": openai_tools,
                            }),
                        )
                    } else {
                        (
                            format!("{}/chat/completions", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "temperature": rt.temperature,
                                "messages": messages,
                                "tools": openai_tools,
                                "tool_choice": "auto",
                            }),
                        )
                    };

                    let mut req = client.post(&endpoint).json(&body);
                    if rt.provider == "openai"
                        && let Some(ref key) = rt.api_key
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
                    let msg = if rt.provider == "ollama" {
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
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolStart {
                                tool: fn_name.to_string(),
                                label: human_tool_label(fn_name).to_string(),
                            },
                        );
                        let t0 = Instant::now();
                        let result = if let Some(blocked) = guard.pre_check(fn_name, &args_val) {
                            blocked
                        } else {
                            self.execute_agent_tool(
                                actor,
                                fn_name,
                                &args_val,
                                rt.allow_safe_auto_actions,
                                false,
                                Some(&guard.original_user_text),
                                stream_tx,
                            )
                            .await
                        };
                        let dur = t0.elapsed().as_millis() as u64;
                        let trace = build_trace_entry(fn_name, &args_val, &result, dur);
                        let status = trace
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("ok")
                            .to_string();
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolDone {
                                tool: fn_name.to_string(),
                                status,
                                duration_ms: dur,
                                trace: trace.clone(),
                            },
                        );
                        traces.push(trace);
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
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Anthropic API key".to_string())?;
                let mut messages: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(16)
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

                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Thinking with {}…", rt.chat_model)
                            } else {
                                "Synthesizing results…".into()
                            },
                        },
                    );
                    let body = json!({
                        "model": rt.chat_model,
                        "max_tokens": 1400,
                        "temperature": rt.temperature,
                        "system": system_prompt,
                        "tools": claude_tools,
                        "messages": messages,
                    });
                    let resp = client
                        .post(format!("{}/v1/messages", rt.base_url))
                        .header("x-api-key", key)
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
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolStart {
                                tool: name.to_string(),
                                label: human_tool_label(name).to_string(),
                            },
                        );
                        let t0 = Instant::now();
                        let result = if let Some(blocked) = guard.pre_check(name, &input) {
                            blocked
                        } else {
                            self.execute_agent_tool(
                                actor,
                                name,
                                &input,
                                rt.allow_safe_auto_actions,
                                false,
                                Some(&guard.original_user_text),
                                stream_tx,
                            )
                            .await
                        };
                        let dur = t0.elapsed().as_millis() as u64;
                        let trace = build_trace_entry(name, &input, &result, dur);
                        let status = trace
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("ok")
                            .to_string();
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolDone {
                                tool: name.to_string(),
                                status,
                                duration_ms: dur,
                                trace: trace.clone(),
                            },
                        );
                        traces.push(trace);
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
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Gemini API key".to_string())?;
                let mut contents: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(16)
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

                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Thinking with {}…", rt.chat_model)
                            } else {
                                "Synthesizing results…".into()
                            },
                        },
                    );
                    let body = json!({
                        "system_instruction": { "parts": [{ "text": system_prompt }] },
                        "generationConfig": { "temperature": rt.temperature },
                        "contents": contents,
                        "tools": [{ "function_declarations": gemini_decls }],
                    });
                    let resp = client
                        .post(format!(
                            "{}/models/{}:generateContent?key={key}",
                            rt.base_url, rt.chat_model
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
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolStart {
                                tool: name.to_string(),
                                label: human_tool_label(name).to_string(),
                            },
                        );
                        let t0 = Instant::now();
                        let result = if let Some(blocked) = guard.pre_check(name, &args) {
                            blocked
                        } else {
                            self.execute_agent_tool(
                                actor,
                                name,
                                &args,
                                rt.allow_safe_auto_actions,
                                false,
                                Some(&guard.original_user_text),
                                stream_tx,
                            )
                            .await
                        };
                        let dur = t0.elapsed().as_millis() as u64;
                        let trace = build_trace_entry(name, &args, &result, dur);
                        let status = trace
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("ok")
                            .to_string();
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::ToolDone {
                                tool: name.to_string(),
                                status,
                                duration_ms: dur,
                                trace: trace.clone(),
                            },
                        );
                        traces.push(trace);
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

    /// Smart Zero-Key Local Agent v2 — directly handles natural light commands ("turn off my
    /// bedroom lights", "turn off my lights" via learned habits & aliases!), memory teaching,
    /// thermostat adjustments, manuals RAG, unified scenes, cameras, energy & RSS!
    async fn run_local_zero_key_agent(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        user_text: &str,
        resolved_modules: &crate::ai_memory_modules::ResolvedMemoryModules,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> (String, Vec<Value>) {
        let lower = user_text.to_ascii_lowercase();
        let mut traces = Vec::new();
        let mut sections: Vec<String> = Vec::new();

        let run_tool = |name: &'static str, args: Value| async move {
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolStart {
                    tool: name.to_string(),
                    label: human_tool_label(name).to_string(),
                },
            );
            let t0 = Instant::now();
            let res = self
                .execute_agent_tool(
                    actor,
                    name,
                    &args,
                    rt.allow_safe_auto_actions,
                    false,
                    Some(user_text),
                    stream_tx,
                )
                .await;
            let dur = t0.elapsed().as_millis() as u64;
            let trace = build_trace_entry(name, &args, &res, dur);
            let status = trace
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("ok")
                .to_string();
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolDone {
                    tool: name.to_string(),
                    status,
                    duration_ms: dur,
                    trace: trace.clone(),
                },
            );
            (res, trace)
        };

        // 1. Explicit Memory Teaching ("remember that ...", "when I say my lights I mean bedroom")
        if lower.starts_with("remember ")
            || lower.contains("remember that ")
            || lower.contains("when i say ")
            || lower.contains("is shorthand for")
            || lower.contains("always means ")
        {
            let key = if lower.contains("light") {
                "alias:my_lights".to_string()
            } else {
                format!(
                    "pref:{}",
                    lower
                        .split_whitespace()
                        .skip(1)
                        .take(3)
                        .collect::<Vec<_>>()
                        .join("_")
                )
            };
            let category = if lower.contains("shorthand")
                || lower.contains("when i say")
                || lower.contains("means")
            {
                "alias"
            } else {
                "preference"
            };
            let (res, trace) = run_tool(
                "remember_fact",
                json!({
                    "category": category,
                    "memory_key": key,
                    "content": user_text.trim(),
                }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                sections.push(format!(
                    "Got it — saved to Sentinel Memory (`{key}`): *“{}”*. I'll apply this automatically going forward.",
                    user_text.trim()
                ));
                return (sections.join("\n\n"), traces);
            }
        }

        // 1.5 Add Child / Family Member ("add Freddy as a child", "add my son Freddy")
        if (lower.starts_with("add ") || lower.contains("create "))
            && (lower.contains(" as a child")
                || lower.contains(" as child")
                || lower.contains(" as a kid")
                || lower.contains(" as family")
                || lower.contains(" as a pet")
                || lower.contains("my son ")
                || lower.contains("my daughter "))
        {
            let kind = if lower.contains("pet") {
                "pet"
            } else if lower.contains("family") && !lower.contains("child") {
                "family"
            } else {
                "child"
            };
            let candidate_name = extract_added_member_name(user_text);
            if let Some(name) = candidate_name {
                let (res, trace) = run_tool(
                    "add_family_member",
                    json!({ "name": name, "member_kind": kind }),
                )
                .await;
                traces.push(trace);
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Added **{name}** ({kind}, no login account) to your Household Members! You can now assign lights, room sensors, or cameras to {name}."
                    ));
                    return (sections.join("\n\n"), traces);
                } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                    sections.push(err.to_string());
                    return (sections.join("\n\n"), traces);
                }
            }
        }

        // 1.6 Assign Device to Household Member ("assign Kels' Lamp to Kelsie", "assign Nursery to Freddy")
        if let Some((dev_name, member_name)) = extract_assign_device_intent(user_text) {
            let (res, trace) = run_tool(
                "assign_device_to_member",
                json!({ "device_name": dev_name, "member_name": member_name }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let dn = res
                    .get("device_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&dev_name);
                let mn = res
                    .get("member_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&member_name);
                sections.push(format!(
                    "Assigned **{dn}** to **{mn}**. Next time you ask about {mn}'s device or room, Sentinel will resolve it deterministically."
                ));
                return (sections.join("\n\n"), traces);
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
                return (sections.join("\n\n"), traces);
            }
        }

        // 1.7 Guest Wi-Fi & Scannable QR Code (MUST check BEFORE generic UniFi Network stats!)
        let is_guest_wifi = (lower.contains("guest")
            && (lower.contains("wifi")
                || lower.contains("wi-fi")
                || lower.contains("qr")
                || lower.contains("password")
                || lower.contains("pass")))
            || ((lower.contains("wifi") || lower.contains("wi-fi")) && lower.contains("qr"));
        if is_guest_wifi {
            let (res, trace) = run_tool("get_guest_wifi", json!({})).await;
            traces.push(trace);
            if res.get("configured").and_then(Value::as_bool) == Some(true) {
                let ssid = res.get("ssid").and_then(Value::as_str).unwrap_or("Guest");
                let enabled = res.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let clients = res
                    .get("connected_clients")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let status = if enabled {
                    "enabled"
                } else {
                    "currently paused"
                };
                sections.push(format!(
                    "**Guest Wi-Fi (`{ssid}`)** is {status} ({clients} connected). Scan the QR code card below to connect."
                ));
            } else {
                sections.push(
                    "Guest Wi-Fi isn't configured on your UniFi gateway or Guest Portal yet — configure it under **Network** or **Guest Portal**.".into(),
                );
            }
            return (sections.join("\n\n"), traces);
        }

        // 2. Natural Lighting Control ("turn off my bedroom lights", "turn off Kelsie's light", "dim office to 30%")
        let is_light_action =
            (lower.contains("light") || lower.contains("lamp") || lower.contains("bulb"))
                && (lower.contains("turn ")
                    || lower.contains("switch ")
                    || lower.contains("dim")
                    || lower.contains("brighten")
                    || lower.contains("set ")
                    || lower.contains("shut ")
                    || lower.contains("kill ")
                    || lower.contains("cozy")
                    || lower.contains("warm")
                    || lower.contains("off")
                    || lower.contains("on"));
        if is_light_action {
            let mut args = serde_json::Map::new();
            args.insert("query".into(), json!(user_text));
            if let Some(pct) = extract_percentage(&lower) {
                args.insert("brightness".into(), json!(pct));
            }
            if lower.contains("warm") || lower.contains("cozy") || lower.contains("amber") {
                args.insert("kelvin".into(), json!(2400));
                if !args.contains_key("brightness") {
                    args.insert("brightness".into(), json!(45));
                }
            } else if lower.contains("daylight") || lower.contains("cool white") {
                args.insert("kelvin".into(), json!(5000));
            } else if lower.contains("off") || lower.contains("shut") || lower.contains("kill") {
                args.insert("on".into(), json!(false));
            } else if !args.contains_key("brightness") {
                args.insert("on".into(), json!(true));
            }

            let (res, trace) = run_tool("control_lights", Value::Object(args)).await;
            traces.push(trace);
            if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                sections.push(format!(
                    "Ready to {}. Tap **Approve & Run** above to confirm.",
                    res.get("summary")
                        .and_then(Value::as_str)
                        .unwrap_or("adjust lights")
                ));
            } else if let Some(names) = res.get("targets").and_then(Value::as_array) {
                let list: Vec<&str> = names.iter().filter_map(Value::as_str).collect();
                let reason = res
                    .get("resolution_reason")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let action_desc = res
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("Updated");
                let note = if res.get("used_learned_habit").and_then(Value::as_bool) == Some(true) {
                    format!(
                        "\n\n*({reason} — say “when I say my lights I mean …” anytime to update this.)*"
                    )
                } else {
                    String::new()
                };
                sections.push(format!("{action_desc} **{}**.{note}", list.join("**, **")));
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(format!("Couldn't adjust lights: {err}"));
            }
        }

        // 3. Unified Scenes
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
                let (res, trace) = run_tool(
                    "activate_unified_scene",
                    json!({ "scene_id": matched.id, "scene_name": matched.name }),
                )
                .await;
                traces.push(trace);
                if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Prepared **{}** ({} devices). Tap **Approve & Run** to activate.",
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
                let (res, trace) = run_tool("list_unified_scenes", json!({})).await;
                traces.push(trace);
                let count = res
                    .get("scenes")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let names: Vec<String> = scenes.iter().map(|s| s.name.clone()).collect();
                sections.push(if count == 0 {
                    "No Unified Scenes configured yet — create one in **Lights → Circadian & Scenes** or ask me to create one.".into()
                } else {
                    format!("Your Unified Scenes: **{}**.", names.join("**, **"))
                });
            }
        }

        // 4. Thermostat & Room Sensor Temperature Control & Status
        let is_climate_query = lower.contains("temp")
            || lower.contains("thermostat")
            || lower.contains("hvac")
            || lower.contains("climate")
            || lower.contains("heat")
            || lower.contains("cool")
            || lower.contains("ecobee")
            || lower.contains("how hot")
            || lower.contains("how cold")
            || lower.contains("how warm")
            || lower.contains("chilly")
            || lower.contains("freezing")
            || lower.contains("degrees")
            || lower.contains("humid");
        if is_climate_query {
            if let Some(target_f) = extract_target_temp(&lower) {
                let mut args = json!({ "target_temp_f": target_f });
                if lower.contains("cool") {
                    args["mode"] = json!("cool");
                } else if lower.contains("heat") {
                    args["mode"] = json!("heat");
                }
                let (res, trace) = run_tool("set_thermostat", args).await;
                traces.push(trace);
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!("Set thermostat target to **{target_f:.0}°F**."));
                } else if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Ready to set thermostat to **{target_f:.0}°F** — tap **Approve & Run** above."
                    ));
                }
            } else if lower.contains("resume") && lower.contains("schedule") {
                let (res, trace) =
                    run_tool("set_thermostat", json!({ "resume_schedule": true })).await;
                traces.push(trace);
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push("Resumed thermostat schedule.".into());
                }
            } else {
                let (res, trace) =
                    run_tool("get_climate_status", json!({ "query": user_text })).await;
                traces.push(trace);
                if let Some(unmatched) = res.get("unmatched_message").and_then(Value::as_str) {
                    sections.push(unmatched.to_string());
                } else if let Some(focused) = res
                    .get("focused_sensors")
                    .and_then(Value::as_array)
                    .filter(|a| !a.is_empty())
                {
                    let member_prefix = res
                        .get("matched_member")
                        .and_then(Value::as_str)
                        .map(|m| format!(" ({m})"))
                        .unwrap_or_default();
                    let mut lines = Vec::new();
                    for s in focused {
                        let name = s.get("name").and_then(Value::as_str).unwrap_or("Room");
                        let temp = s
                            .get("current_temp_f")
                            .and_then(Value::as_f64)
                            .map(|t| format!("{t:.1}°F"))
                            .unwrap_or_else(|| "—".into());
                        let occ = match s.get("occupied").and_then(Value::as_bool) {
                            Some(true) => " · Occupied",
                            Some(false) => " · Clear",
                            None => "",
                        };
                        lines.push(format!("**{name}{member_prefix}:** **{temp}**{occ}"));
                    }
                    sections.push(lines.join("\n"));
                } else {
                    let mut lines = vec!["**Climate Status:**".to_string()];
                    if let Some(arr) = res.get("thermostats").and_then(Value::as_array) {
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
                    }
                    if let Some(sensors) = res.get("sensors").and_then(Value::as_array) {
                        for s in sensors {
                            if let Some(tf) = s.get("current_temp_f").and_then(Value::as_f64) {
                                lines.push(format!(
                                    "- **{}**: {tf:.1}°F{}",
                                    s.get("name").and_then(Value::as_str).unwrap_or("Sensor"),
                                    if s.get("occupied").and_then(Value::as_bool) == Some(true) {
                                        " · Occupied"
                                    } else {
                                        ""
                                    }
                                ));
                            }
                        }
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        // 5. Cameras, Motion Clips & AI Captions
        if lower.contains("camera")
            || lower.contains("door")
            || lower.contains("driveway")
            || lower.contains("bullet")
            || lower.contains("chuck")
            || lower.contains("package")
            || lower.contains("delivery")
            || lower.contains("motion")
            || lower.contains("clip")
            || lower.contains("footage")
            || lower.contains("video")
            || lower.contains("person")
            || lower.contains("car")
            || lower.contains("vehicle")
            || lower.contains("happened")
            || (lower.contains("recent") && lower.contains("event"))
        {
            let (res, trace) = run_tool(
                "search_camera_events",
                json!({ "query": user_text, "hours": 24 }),
            )
            .await;
            traces.push(trace);
            let events = res
                .get("events")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let window_h = res
                .get("window_hours")
                .and_then(Value::as_i64)
                .unwrap_or(24);
            if !events.is_empty() {
                let first = &events[0];
                let cam = first
                    .get("camera_name")
                    .and_then(Value::as_str)
                    .unwrap_or("Camera");
                let lbl = first
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("Motion");
                let when = first
                    .get("time_local")
                    .and_then(Value::as_str)
                    .unwrap_or("recently");
                sections.push(format!(
                    "Found **{}** recent camera event{} (last {}h). Latest: **{}** on **{}** at {}. Tap any card below to play the recorded clip.",
                    events.len(),
                    if events.len() == 1 { "" } else { "s" },
                    window_h,
                    lbl,
                    cam,
                    when
                ));
            } else {
                sections.push(format!(
                    "No camera motion or smart detections found in the last {window_h} hours."
                ));
            }
        }

        // 6. House Manuals RAG & House Registry
        if lower.contains("manual")
            || lower.contains("filter")
            || lower.contains("furnace")
            || lower.contains("water heater")
            || lower.contains("septic")
            || lower.contains("breaker")
            || lower.contains("panel")
            || lower.contains("maintenance")
        {
            let (mres, mtrace) = run_tool(
                "search_house_manuals",
                json!({ "query": user_text, "limit": 4 }),
            )
            .await;
            traces.push(mtrace);
            let hits = mres
                .get("hits")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !hits.is_empty() {
                let mut lines = vec!["**From Your House Manuals:**".to_string()];
                for h in hits.iter().take(3) {
                    lines.push(format!(
                        "- **{}** (p. {}): {}",
                        h.get("document_title")
                            .and_then(Value::as_str)
                            .unwrap_or("Manual"),
                        h.get("page_number").and_then(Value::as_i64).unwrap_or(1),
                        h.get("snippet").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                sections.push(lines.join("\n"));
            } else {
                let (hres, htrace) = run_tool("search_house_registry", json!({})).await;
                traces.push(htrace);
                let overdue = hres
                    .get("overdue_tasks")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let upcoming = hres
                    .get("upcoming_tasks")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let assets_n = hres.get("asset_count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "**House Registry:** {assets_n} tracked assets · **{overdue} overdue** and **{upcoming} upcoming** maintenance tasks."
                ));
            }
        }

        // 7. Energy & Cost
        if lower.contains("energy")
            || lower.contains("power")
            || lower.contains("cost")
            || lower.contains("watt")
            || lower.contains("bill")
            || lower.contains("poe")
        {
            let (res, trace) = run_tool("get_energy_and_cost", json!({})).await;
            traces.push(trace);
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

        // 8. RSS Articles
        if lower.contains("rss")
            || lower.contains("feed")
            || lower.contains("article")
            || lower.contains("news")
            || lower.contains("unread")
        {
            let (res, trace) = run_tool(
                "search_rss_articles",
                json!({ "unread_only": true, "limit": 6 }),
            )
            .await;
            traces.push(trace);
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

        // 9. Memories & Memory Modules query
        let has_at_module = resolved_modules
            .loaded
            .iter()
            .any(|m| m.reason.starts_with('@'));
        if lower.contains("memory module")
            || lower.contains("loaded module")
            || lower.contains("what modules")
            || (has_at_module && sections.is_empty())
        {
            if resolved_modules.loaded.is_empty() {
                sections.push(
                    "No memory modules are currently enabled. Open **Memory → Modules** to enable or create cartridges."
                        .into(),
                );
            } else {
                let mut lines = vec![format!(
                    "**Loaded Memory Modules ({} active, ~{} tokens):**",
                    resolved_modules.loaded.len(),
                    resolved_modules.total_tokens
                )];
                for m in &resolved_modules.loaded {
                    lines.push(format!(
                        "- **{}** (`@{}`) · {} · ~{} tokens",
                        m.name, m.slug, m.reason, m.token_estimate
                    ));
                }
                sections.push(lines.join("\n"));
            }
        }

        if lower.contains("what do you remember")
            || lower.contains("my memories")
            || lower.contains("learned habits")
        {
            let (res, trace) = run_tool("list_memories", json!({})).await;
            traces.push(trace);
            if let Some(arr) = res.get("memories").and_then(Value::as_array) {
                if arr.is_empty() {
                    sections.push("I haven't saved any memories yet — tell me things like *“remember that my lights means bedroom”* or toggle your lights naturally and I'll learn your habits!".into());
                } else {
                    let mut lines = vec![format!("**Sentinel Memory ({} items):**", arr.len())];
                    for m in arr.iter().take(8) {
                        lines.push(format!(
                            "- `{}`: {}",
                            m.get("memory_key").and_then(Value::as_str).unwrap_or("mem"),
                            m.get("content").and_then(Value::as_str).unwrap_or("")
                        ));
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        // 9.5 Daily Briefing, Network/Wi-Fi, Appliances, Security Posture & Activity Audit
        if lower.contains("briefing")
            || lower.contains("morning report")
            || lower.contains("home summary")
        {
            let (res, trace) = run_tool("get_daily_briefing", json!({})).await;
            traces.push(trace);
            let lights_on = res
                .get("lights_on_rooms")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let offline = res
                .get("offline_devices")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let clients = res
                .get("network_clients")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let unread = res
                .get("unread_rss_count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            sections.push(format!(
                "**Daily Home Briefing:** {lights_on} rooms lit · {clients} network clients · {unread} unread RSS stories · {offline} offline device{}.",
                if offline == 1 { "" } else { "s" }
            ));
        }

        if !is_guest_wifi
            && (lower.contains("network")
                || lower.contains("wi-fi")
                || lower.contains("wifi")
                || lower.contains("unifi")
                || lower.contains("clients")
                || lower.contains("who is connected")
                || lower.contains("on the network"))
        {
            let (res, trace) = run_tool("get_network_status", json!({})).await;
            traces.push(trace);
            let total_clients = res
                .get("total_clients")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let infra = res
                .get("infrastructure_count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let poe = res
                .get("total_poe_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let offline = res
                .get("offline_devices")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            let off_note = if offline.is_empty() {
                "All switches & APs online".to_string()
            } else {
                format!("Offline: {offline}")
            };
            sections.push(format!(
                "**UniFi Network:** {total_clients} active clients across {infra} devices · **{poe:.1}W PoE** ({off_note})."
            ));
        }

        if lower.contains("purifier")
            || lower.contains("dehumidifier")
            || lower.contains("smart plug")
            || lower.contains("outlet")
            || lower.contains("fan")
        {
            let on = !lower.contains("off");
            let (res, trace) =
                run_tool("control_appliance", json!({ "query": user_text, "on": on })).await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let name = res.get("name").and_then(Value::as_str).unwrap_or("Device");
                sections.push(format!(
                    "Turned **{}** **{name}**.",
                    if on { "on" } else { "off" }
                ));
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
            }
        }

        if lower.contains("who turned")
            || lower.contains("recent activity")
            || lower.contains("command history")
            || lower.contains("audit")
        {
            let (res, trace) = run_tool("get_recent_activity", json!({ "limit": 12 })).await;
            traces.push(trace);
            let cnt = res
                .get("recent_commands")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            sections.push(format!(
                "**Recent Household Activity:** Pulled the latest {cnt} verified command executions & automation runs below."
            ));
        }

        if lower.contains("security posture") || lower.contains("security check") {
            let (_res, trace) = run_tool("get_security_posture", json!({})).await;
            traces.push(trace);
            sections.push(
                "**Security Posture Audit** complete — review device trust, camera health, and pending approvals in the trace below."
                    .into(),
            );
        }

        if lower.contains("bookmark") {
            let (res, trace) = run_tool("list_camera_bookmarks", json!({})).await;
            traces.push(trace);
            let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
            sections.push(format!(
                "Found **{cnt}** saved camera bookmark{}.",
                if cnt == 1 { "" } else { "s" }
            ));
        }

        if sections.is_empty() {
            let wants_overview = lower.contains("overview")
                || lower.contains("status")
                || lower.contains("how is the house")
                || lower.contains("check the house")
                || lower.contains("what's on")
                || lower.contains("whats on")
                || matches!(lower.trim(), "hi" | "hello" | "hey" | "help");
            if wants_overview {
                let (ov, trace) = run_tool("get_home_overview", json!({})).await;
                traces.push(trace);
                let total = ov
                    .get("total_resources")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let offline = ov.get("offline_count").and_then(Value::as_u64).unwrap_or(0);
                let lights_on = ov.get("lights_on").and_then(Value::as_u64).unwrap_or(0);
                let cams = ov.get("camera_count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "**Household Overview:** {total} devices ({offline} offline) · {cams} cameras · {lights_on} lights on."
                ));
            } else {
                // ZERO-GUESS POLICY: Never run unrelated tools or fabricate an answer in Local mode!
                sections.push(
                    "I didn't match a deterministic local command for that request, so I didn't guess or touch any devices.\n\nTry specific commands like:\n- *“Turn off Kelsie's light”* or *“How hot is Freddy's room?”*\n- *“Show me the guest Wi-Fi QR code”*\n- *“Add Freddy as a child”* or *“Assign Kels' Lamp to Kelsie”*\n- Or switch to **Ollama, OpenAI, Claude, or Gemini** in the model menu above for full conversational reasoning.".into()
                );
            }
        }

        (sections.join("\n\n"), traces)
    }

    // ── Deterministic 42-Tool Execution Engine ───────────────────────────────

    #[allow(clippy::too_many_arguments)]
    async fn execute_agent_tool(
        &self,
        actor: &ActorContext,
        name: &str,
        args: &Value,
        allow_auto_mutate: bool,
        explicit_approval: bool,
        original_user_text: Option<&str>,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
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
                let lights_on: Vec<String> = resources
                    .iter()
                    .filter(|r| {
                        r.kind == ResourceKind::Light
                            && r.state.get("on").and_then(Value::as_bool) == Some(true)
                    })
                    .map(|r| r.name.clone())
                    .collect();
                let rooms: Vec<String> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::LightGroup)
                    .map(|r| r.name.clone())
                    .collect();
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
                    "lights_on": lights_on.len(),
                    "lit_light_names": lights_on,
                    "light_rooms": rooms,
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
                let members = self.list_household_members_internal().await;
                let member_map: std::collections::HashMap<String, String> =
                    members.into_iter().map(|m| (m.id, m.name)).collect();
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
                    .take(50)
                    .map(|r| {
                        let assigned_to: Vec<String> =
                            crate::ai_memory::resource_assigned_user_ids(&r)
                                .into_iter()
                                .filter_map(|uid| member_map.get(&uid).cloned())
                                .collect();
                        let aliases = crate::ai_memory::resource_custom_aliases(&r);
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "kind": r.kind,
                            "health": r.health,
                            "on": r.state.get("on"),
                            "brightness": r.state.get("brightness"),
                            "color_temp_k": r.state.get("color_temp_k"),
                            "current_temp_f": r.state.get("current_temp_f"),
                            "occupied": r.state.get("occupied"),
                            "assigned_to": assigned_to,
                            "custom_aliases": aliases,
                            "scenes": r.metadata.get("scenes"),
                        })
                    })
                    .collect();
                json!({ "count": items.len(), "devices": items })
            }
            "control_lights" | "control_light" => {
                let mut explicit_ids: Vec<ResourceId> = Vec::new();
                if let Some(raw) = args.get("resource_id").and_then(Value::as_str)
                    && let Ok(rid) = raw.parse::<ResourceId>()
                {
                    explicit_ids.push(rid);
                }
                if let Some(arr) = args.get("resource_ids").and_then(Value::as_array) {
                    for v in arr {
                        if let Some(s) = v.as_str()
                            && let Ok(rid) = s.parse::<ResourceId>()
                        {
                            explicit_ids.push(rid);
                        }
                    }
                }
                let q = args
                    .get("query")
                    .or_else(|| args.get("room"))
                    .or_else(|| args.get("resource_name"))
                    .and_then(Value::as_str);

                let mut selection = self.resolve_light_targets(actor, q, &explicit_ids).await;
                if selection.targets.is_empty() {
                    return json!({
                        "error": selection.reason,
                    });
                }

                // Deterministic Exterior-Light Guardrail: never toggle porch/driveway/exterior lights
                // unless the homeowner's ORIGINAL message explicitly named them or they tapped Approve & Run.
                let user_named_exterior = explicit_approval
                    || original_user_text
                        .is_some_and(crate::ai_guardrails::user_explicitly_named_exterior);
                if !user_named_exterior {
                    let interior_only: Vec<_> = selection
                        .targets
                        .iter()
                        .filter(|t| !crate::ai_memory::is_exterior_light_name(&t.name))
                        .cloned()
                        .collect();
                    if !interior_only.is_empty() {
                        selection.targets = interior_only;
                    } else {
                        let ext_names: Vec<String> =
                            selection.targets.iter().map(|t| t.name.clone()).collect();
                        return json!({
                            "pending_approval": true,
                            "tool_name": "control_lights",
                            "arguments": {
                                "resource_ids": selection.targets.iter().map(|t| t.id).collect::<Vec<_>>(),
                                "on": args.get("on"),
                                "brightness": args.get("brightness"),
                                "kelvin": args.get("kelvin"),
                            },
                            "summary": format!(
                                "Exterior-light guardrail: confirm changing {}",
                                ext_names.join(", ")
                            ),
                        });
                    }
                }

                let target_names: Vec<String> =
                    selection.targets.iter().map(|t| t.name.clone()).collect();

                let (cmd, input, action_label) = if let (Some(hue), Some(sat)) = (
                    args.get("hue").and_then(Value::as_f64),
                    args.get("saturation").and_then(Value::as_f64),
                ) {
                    let mut obj = json!({
                        "hue": hue.clamp(0.0, 360.0),
                        "saturation": sat.clamp(0.0, 100.0),
                    });
                    if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                        obj["brightness"] = json!(b.clamp(0, 100));
                    }
                    ("light.set_color", obj, "Updated color on".to_string())
                } else if let Some(k) = args.get("kelvin").and_then(Value::as_u64) {
                    let k_clamped = k.clamp(2000, 6500);
                    let mut obj = json!({ "color_temp_k": k_clamped });
                    if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                        obj["brightness"] = json!(b.clamp(0, 100));
                    }
                    ("light.set_color_temp", obj, format!("Set {k_clamped}K on"))
                } else if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                    let b_clamped = b.clamp(0, 100);
                    (
                        "light.set_brightness",
                        json!({ "brightness": b_clamped }),
                        format!("Set {b_clamped}% brightness on"),
                    )
                } else {
                    let on = args.get("on").and_then(Value::as_bool).unwrap_or(true);
                    (
                        "switch.set_state",
                        json!({ "on": on }),
                        if on {
                            "Turned on".to_string()
                        } else {
                            "Turned off".to_string()
                        },
                    )
                };

                let mass_blast_radius = !explicit_approval
                    && selection.targets.len()
                        > crate::ai_guardrails::MASS_LIGHT_APPROVAL_THRESHOLD;
                if mass_blast_radius
                    || (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_lights",
                        "arguments": {
                            "resource_ids": selection.targets.iter().map(|t| t.id).collect::<Vec<_>>(),
                            "on": args.get("on"),
                            "brightness": args.get("brightness"),
                            "kelvin": args.get("kelvin"),
                            "hue": args.get("hue"),
                            "saturation": args.get("saturation"),
                        },
                        "summary": if mass_blast_radius {
                            format!(
                                "Mass lighting guardrail ({} targets): {action_label} {}",
                                selection.targets.len(),
                                target_names.join(", ")
                            )
                        } else {
                            format!("{action_label} {}", target_names.join(", "))
                        },
                        "resolution_reason": selection.reason,
                    });
                }

                // Execute across all matched Hue rooms & LIFX bulbs concurrently!
                let target_details: Vec<Value> = selection
                    .targets
                    .iter()
                    .map(|t| json!({ "id": t.id, "name": t.name }))
                    .collect();
                let mut join = JoinSet::new();
                for target in selection.targets {
                    let app = self.clone();
                    let act = actor.clone();
                    let cmd_s = cmd.to_string();
                    let inp = input.clone();
                    let tname = target.name.clone();
                    join.spawn(async move {
                        let req = CommandRequest {
                            resource_id: Some(target.id),
                            command_name: cmd_s,
                            input: inp,
                            idempotency_key: None,
                            correlation_id: CorrelationId::new(),
                            deadline_ms: Some(5000),
                            confirmation_token: None,
                        };
                        match app.execute_command(&act, req).await {
                            Ok(_) => Ok(tname),
                            Err(e) => Err(format!("{tname}: {e}")),
                        }
                    });
                }
                let mut ok_names = Vec::new();
                let mut errs = Vec::new();
                while let Some(res) = join.join_next().await {
                    match res {
                        Ok(Ok(n)) => ok_names.push(n),
                        Ok(Err(e)) => errs.push(e),
                        Err(je) => errs.push(je.to_string()),
                    }
                }
                json!({
                    "ok": errs.is_empty() || !ok_names.is_empty(),
                    "action": action_label,
                    "on": args.get("on").and_then(Value::as_bool),
                    "brightness": args.get("brightness").and_then(Value::as_u64),
                    "kelvin": args.get("kelvin").and_then(Value::as_u64),
                    "targets": if ok_names.is_empty() { target_names } else { ok_names },
                    "target_details": target_details,
                    "errors": errs,
                    "resolution_reason": selection.reason,
                    "used_learned_habit": selection.used_learned_habit,
                })
            }
            "activate_hue_scene" => {
                let room_q = args
                    .get("room")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let scene_q = args
                    .get("scene_name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut found: Option<(ResourceId, String, String, String)> = None;
                for r in resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::LightGroup)
                {
                    if !room_q.is_empty() && !r.name.to_ascii_lowercase().contains(&room_q) {
                        continue;
                    }
                    if let Some(arr) = r.metadata.get("scenes").and_then(Value::as_array) {
                        for sc in arr {
                            let sname = sc.get("name").and_then(Value::as_str).unwrap_or("");
                            let sid = sc.get("id").and_then(Value::as_str).unwrap_or("");
                            if !sid.is_empty()
                                && !scene_q.is_empty()
                                && sname.to_ascii_lowercase().contains(&scene_q)
                            {
                                found = Some((
                                    r.id,
                                    r.name.clone(),
                                    sid.to_string(),
                                    sname.to_string(),
                                ));
                                break;
                            }
                        }
                    }
                    if found.is_some() {
                        break;
                    }
                }
                let Some((rid, rname, sid, sname)) = found else {
                    return json!({ "error": "Matching Hue scene not found. Call list_devices(kind='light_group') to inspect available room scenes." });
                };
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "activate_hue_scene",
                        "arguments": args,
                        "summary": format!("Activate Hue scene '{sname}' in {rname}"),
                    });
                }
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: "scene.activate".into(),
                    input: json!({ "scene_id": sid }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(5000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "room": rname, "scene": sname }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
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
            "create_unified_scene" => {
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let description = args
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let icon = args
                    .get("icon")
                    .and_then(Value::as_str)
                    .unwrap_or("sparkles")
                    .to_string();
                let color = args
                    .get("color")
                    .and_then(Value::as_str)
                    .unwrap_or("#f59e0b")
                    .to_string();
                let raw_actions = args
                    .get("actions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut actions = Vec::new();
                for a in raw_actions {
                    if let (Some(rid_s), Some(cmd)) = (
                        a.get("resource_id").and_then(Value::as_str),
                        a.get("command_name").and_then(Value::as_str),
                    ) && let Ok(rid) = rid_s.parse::<ResourceId>()
                    {
                        actions.push(crate::UnifiedSceneAction {
                            resource_id: rid,
                            command_name: cmd.to_string(),
                            input: a.get("input").cloned().unwrap_or_else(|| json!({})),
                            label: a.get("label").and_then(Value::as_str).map(str::to_string),
                        });
                    }
                }
                if name.is_empty() || actions.is_empty() {
                    return json!({ "error": "name and at least one valid action {resource_id, command_name, input} are required." });
                }
                if !explicit_approval || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "create_unified_scene",
                        "arguments": args,
                        "summary": format!("Create unified scene '{name}' ({} actions)", actions.len()),
                    });
                }
                match self
                    .upsert_unified_scene(
                        actor,
                        crate::UnifiedScene {
                            id: String::new(),
                            name,
                            description,
                            icon,
                            color,
                            actions,
                        },
                    )
                    .await
                {
                    Ok(saved) => json!({ "ok": true, "scene": saved }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "set_adaptive_lighting" => {
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "set_adaptive_lighting",
                        "arguments": args,
                        "summary": "Update circadian adaptive lighting",
                    });
                }
                if args
                    .get("apply_now")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    let rep = self.run_adaptive_lighting_pass(true).await;
                    return json!({ "ok": true, "report": rep });
                }
                let mut cfg = self.load_adaptive_lighting_config().await;
                if let Some(en) = args.get("enabled").and_then(Value::as_bool) {
                    cfg.enabled = en;
                }
                match self.save_adaptive_lighting_config(actor, cfg).await {
                    Ok(st) => {
                        json!({ "ok": true, "status": st.current, "enabled": st.config.enabled })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "search_camera_events" => {
                let requested_hours = args
                    .get("hours")
                    .and_then(Value::as_i64)
                    .unwrap_or(24)
                    .clamp(1, 168);
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let q_lower = query.as_deref().unwrap_or("").to_ascii_lowercase();

                let resources = self.store().list_resources().await.unwrap_or_default();
                let cameras: Vec<sentinel_core::Resource> = resources
                    .iter()
                    .filter(|r| matches!(r.kind, ResourceKind::Camera | ResourceKind::Doorbell))
                    .cloned()
                    .collect();
                let name_map: HashMap<ResourceId, String> =
                    resources.into_iter().map(|r| (r.id, r.name)).collect();

                // Match specific cameras mentioned by name (e.g. "front door", "driveway", "chuck", "bullet")
                let matched_cams: Vec<sentinel_core::Resource> = if q_lower.is_empty() {
                    cameras.clone()
                } else {
                    let specific: Vec<sentinel_core::Resource> = cameras
                        .iter()
                        .filter(|c| {
                            let cname = c.name.to_ascii_lowercase();
                            if q_lower.contains(&cname) {
                                return true;
                            }
                            cname
                                .split(|ch: char| !ch.is_ascii_alphanumeric())
                                .filter(|tok| {
                                    tok.len() >= 4
                                        && !matches!(*tok, "doorbell" | "camera" | "cam" | "door")
                                })
                                .any(|tok| q_lower.contains(tok))
                        })
                        .cloned()
                        .collect();
                    if specific.is_empty() {
                        cameras.clone()
                    } else {
                        specific
                    }
                };

                // Optional specific detection filter (only when the user explicitly asked for person/vehicle/package/animal/ring)
                let detect_filter: Option<&'static str> = if q_lower.contains("person")
                    || q_lower.contains("people")
                    || q_lower.contains("someone")
                    || q_lower.contains("who ")
                {
                    Some("person")
                } else if q_lower.contains("vehicle")
                    || q_lower.contains("car ")
                    || q_lower.ends_with(" car")
                    || q_lower.contains("truck")
                {
                    Some("vehicle")
                } else if q_lower.contains("package") || q_lower.contains("delivery") {
                    Some("package")
                } else if q_lower.contains("animal")
                    || q_lower.contains("dog")
                    || q_lower.contains("cat")
                    || q_lower.contains("deer")
                {
                    Some("animal")
                } else if q_lower.contains("ring") || q_lower.contains("rang") {
                    Some("ring")
                } else {
                    None
                };

                // Load recent AI captions to enrich matching events
                let captions = self
                    .store()
                    .list_camera_event_captions(
                        None,
                        Some((Utc::now() - chrono::Duration::hours(168)).timestamp_millis()),
                        None,
                        60,
                    )
                    .await
                    .unwrap_or_default();

                // Query live Protect NVR timelines concurrently across target cameras; auto-widen 24h -> 72h if empty
                let now_ms = Utc::now().timestamp_millis();
                let mut effective_hours = requested_hours;
                let mut collected: Vec<Value> = Vec::new();

                for try_hours in [requested_hours, requested_hours.max(72)] {
                    effective_hours = try_hours;
                    let start_ms = now_ms - try_hours * 3_600_000;
                    let mut join = JoinSet::new();
                    for cam in &matched_cams {
                        let app = self.clone();
                        let act = actor.clone();
                        let cid = cam.id;
                        let cname = cam.name.clone();
                        join.spawn(async move {
                            let evs = app
                                .list_camera_timeline(&act, cid, start_ms, now_ms)
                                .await
                                .unwrap_or_default();
                            (cid, cname, evs)
                        });
                    }
                    let mut raw_timeline: Vec<(
                        ResourceId,
                        String,
                        sentinel_integrations::CameraTimelineEvent,
                    )> = Vec::new();
                    while let Some(res) = join.join_next().await {
                        if let Ok((cid, cname, evs)) = res {
                            for ev in evs {
                                raw_timeline.push((cid, cname.clone(), ev));
                            }
                        }
                    }
                    // Sort newest first
                    raw_timeline.sort_by_key(|(_, _, ev)| std::cmp::Reverse(ev.start_ms));

                    let mut items = Vec::new();
                    for (cid, cname, ev) in raw_timeline {
                        if let Some(df) = detect_filter {
                            let matched_df = ev
                                .smart_detect_types
                                .iter()
                                .any(|t| t.eq_ignore_ascii_case(df))
                                || ev.event_type.to_ascii_lowercase().contains(df);
                            if !matched_df {
                                continue;
                            }
                        }
                        let label = if ev.event_type.eq_ignore_ascii_case("ring") {
                            "Doorbell Ring".to_string()
                        } else if !ev.smart_detect_types.is_empty() {
                            ev.smart_detect_types
                                .iter()
                                .map(|s| {
                                    let mut ch = s.chars();
                                    match ch.next() {
                                        Some(first) => {
                                            format!("{}{}", first.to_ascii_uppercase(), ch.as_str())
                                        }
                                        None => "Motion".to_string(),
                                    }
                                })
                                .collect::<Vec<_>>()
                                .join(" · ")
                        } else {
                            "Motion".to_string()
                        };
                        let clip_start = (ev.start_ms - 2_000).max(0);
                        let raw_end = ev.end_ms.unwrap_or(ev.start_ms + 15_000);
                        let clip_end = raw_end.min(ev.start_ms + 35_000).max(ev.start_ms + 10_000);
                        let duration_secs = (raw_end - ev.start_ms).max(1_000) / 1_000;
                        let thumbnail_url = if ev.has_thumbnail && !ev.id.is_empty() {
                            format!("/api/v1/resources/{cid}/events/{}/thumbnail", ev.id)
                        } else {
                            format!("/api/v1/resources/{cid}/snapshot-at?ts={}", ev.start_ms)
                        };
                        let clip_url = format!(
                            "/api/v1/resources/{cid}/clip?start={clip_start}&end={clip_end}"
                        );
                        let matched_caption = captions
                            .iter()
                            .find(|c| {
                                c.resource_id == cid
                                    && (c.timestamp_ms - ev.start_ms).abs() <= 120_000
                            })
                            .map(|c| c.caption.clone());
                        let time_local = chrono::DateTime::from_timestamp_millis(ev.start_ms)
                            .map(|dt| {
                                let local = dt.with_timezone(&chrono::Local);
                                let today = chrono::Local::now().date_naive();
                                if local.date_naive() == today {
                                    local.format("%-I:%M %p").to_string()
                                } else if local.date_naive() == today - chrono::Duration::days(1) {
                                    local.format("Yesterday %-I:%M %p").to_string()
                                } else {
                                    local.format("%b %-d · %-I:%M %p").to_string()
                                }
                            })
                            .unwrap_or_default();

                        items.push(json!({
                            "event_id": ev.id,
                            "resource_id": cid,
                            "camera_name": cname,
                            "event_type": ev.event_type,
                            "smart_detect_types": ev.smart_detect_types,
                            "label": label,
                            "timestamp_ms": ev.start_ms,
                            "end_ms": ev.end_ms,
                            "duration_secs": duration_secs,
                            "time_local": time_local,
                            "thumbnail_url": thumbnail_url,
                            "clip_url": clip_url,
                            "caption": matched_caption,
                        }));
                        if items.len() >= 10 {
                            break;
                        }
                    }

                    if !items.is_empty() || try_hours >= 72 {
                        collected = items;
                        break;
                    }
                }

                // Fallback to per-camera domain_events if Protect NVR returned nothing
                if collected.is_empty() {
                    let cutoff = Utc::now() - chrono::Duration::hours(effective_hours);
                    let mut fallback_events = Vec::new();
                    for cam in &matched_cams {
                        if let Ok(evs) = self.store().list_events(Some(cam.id), None, 25).await {
                            for e in evs {
                                if matches!(
                                    e.event_type.as_str(),
                                    "smart.detected" | "doorbell.ring" | "motion.detected"
                                ) {
                                    fallback_events.push(e);
                                }
                            }
                        }
                    }
                    fallback_events.sort_by_key(|e| std::cmp::Reverse(e.timestamp));
                    for e in fallback_events {
                        if e.timestamp < cutoff {
                            continue;
                        }
                        let cam_name = e
                            .resource_id
                            .and_then(|rid| name_map.get(&rid).cloned())
                            .unwrap_or_else(|| "Camera".into());
                        let label = if e.event_type == "doorbell.ring" {
                            "Doorbell Ring".to_string()
                        } else {
                            e.payload
                                .get("smart_type")
                                .and_then(Value::as_str)
                                .unwrap_or("Motion")
                                .to_string()
                        };
                        let ts_ms = e.timestamp.timestamp_millis();
                        let rid_str = e.resource_id.map(|r| r.to_string()).unwrap_or_default();
                        let local_t = e
                            .timestamp
                            .with_timezone(&chrono::Local)
                            .format("%-I:%M %p")
                            .to_string();
                        collected.push(json!({
                            "event_id": e.id.to_string(),
                            "resource_id": e.resource_id,
                            "camera_name": cam_name,
                            "event_type": e.event_type,
                            "smart_detect_types": [],
                            "label": label,
                            "timestamp_ms": ts_ms,
                            "duration_secs": 15,
                            "time_local": local_t,
                            "thumbnail_url": if rid_str.is_empty() { Value::Null } else { json!(format!("/api/v1/resources/{rid_str}/snapshot-at?ts={ts_ms}")) },
                            "clip_url": if rid_str.is_empty() { Value::Null } else { json!(format!("/api/v1/resources/{rid_str}/clip?start={}&end={}", ts_ms - 2_000, ts_ms + 18_000)) },
                        }));
                        if collected.len() >= 8 {
                            break;
                        }
                    }
                }

                let cap_json: Vec<Value> = captions
                    .into_iter()
                    .take(8)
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

                json!({
                    "window_hours": effective_hours,
                    "count": collected.len(),
                    "events": collected,
                    "captions": cap_json,
                })
            }
            "analyze_camera_live" => {
                let target_id = match self
                    .resolve_resource_arg(args, Some(ResourceKind::Camera))
                    .await
                {
                    Some(id) => Some(id),
                    None => {
                        self.resolve_resource_arg(args, Some(ResourceKind::Doorbell))
                            .await
                    }
                };
                let Some(rid) = target_id else {
                    return json!({ "error": "Camera not found. Pass resource_id or camera_name." });
                };
                let cam_name = self
                    .store()
                    .get_resource(rid)
                    .await
                    .map(|r| r.name)
                    .unwrap_or_else(|_| "Camera".into());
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
                        "camera_name": cam_name,
                        "snapshot_url": format!("/api/v1/resources/{rid}/snapshot?t={}", Utc::now().timestamp_millis()),
                        "caption": cap.caption,
                        "tags": cap.tags,
                        "model": cap.model,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "send_doorbell_message" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Doorbell))
                    .await
                else {
                    return json!({ "error": "Doorbell camera not found." });
                };
                let text = args
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(30)
                    .collect::<String>();
                let msg_type = args.get("message_type").and_then(Value::as_str).unwrap_or(
                    if text.is_empty() {
                        "RESET"
                    } else {
                        "CUSTOM_MESSAGE"
                    },
                );
                let duration_minutes = args
                    .get("duration_minutes")
                    .and_then(Value::as_u64)
                    .unwrap_or(60);
                if !explicit_approval || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "send_doorbell_message",
                        "arguments": args,
                        "summary": format!("Display '{text}' on doorbell LCD"),
                    });
                }
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: "camera.set_lcd_message".into(),
                    input: json!({
                        "message_type": msg_type,
                        "text": text,
                        "duration_minutes": duration_minutes,
                    }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(8000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "resource_id": rid, "text": text }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "get_climate_status" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let members = self.list_household_members_internal().await;
                let member_map: std::collections::HashMap<String, String> = members
                    .iter()
                    .map(|m| (m.id.clone(), m.name.clone()))
                    .collect();

                let raw_query = args
                    .get("query")
                    .or_else(|| args.get("room"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();

                let thermostat_res: Vec<&Resource> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::Thermostat)
                    .collect();
                let sensor_res: Vec<&Resource> = resources
                    .iter()
                    .filter(|r| {
                        r.kind == ResourceKind::Sensor
                            && (r.state.get("current_temp_f").is_some()
                                || r.state.get("temperature").is_some()
                                || r.state.get("humidity").is_some())
                    })
                    .collect();

                let to_sensor_json = |r: &Resource| {
                    let assigned_to: Vec<String> = crate::ai_memory::resource_assigned_user_ids(r)
                        .into_iter()
                        .filter_map(|uid| member_map.get(&uid).cloned())
                        .collect();
                    json!({
                        "id": r.id,
                        "name": r.name,
                        "kind": r.kind,
                        "current_temp_f": r.state.get("current_temp_f").or_else(|| r.state.get("temperature")),
                        "humidity": r.state.get("humidity"),
                        "occupied": r.state.get("occupied"),
                        "assigned_to": assigned_to,
                        "custom_aliases": crate::ai_memory::resource_custom_aliases(r),
                    })
                };

                let thermostats: Vec<Value> = thermostat_res
                    .iter()
                    .map(|r| {
                        let assigned_to: Vec<String> =
                            crate::ai_memory::resource_assigned_user_ids(r)
                                .into_iter()
                                .filter_map(|uid| member_map.get(&uid).cloned())
                                .collect();
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "current_temp_f": r.state.get("current_temp_f"),
                            "target_heat_f": r.state.get("target_heat_f"),
                            "target_cool_f": r.state.get("target_cool_f"),
                            "humidity": r.state.get("humidity"),
                            "hvac_mode": r.state.get("hvac_mode"),
                            "hold_active": r.state.get("hold_active"),
                            "assigned_to": assigned_to,
                        })
                    })
                    .collect();
                let sensors: Vec<Value> = sensor_res.iter().map(|r| to_sensor_json(r)).collect();

                // Extract specific room/member query tokens (e.g. "How hot is Freddy's room?" -> ["freddy"])
                const CLIMATE_STOP: &[&str] = &[
                    "how",
                    "hot",
                    "cold",
                    "warm",
                    "cool",
                    "chilly",
                    "freezing",
                    "what",
                    "whats",
                    "is",
                    "it",
                    "the",
                    "in",
                    "at",
                    "my",
                    "our",
                    "of",
                    "temp",
                    "temperature",
                    "degrees",
                    "humidity",
                    "humid",
                    "climate",
                    "thermostat",
                    "ecobee",
                    "hvac",
                    "room",
                    "bedroom",
                    "sensor",
                    "check",
                    "tell",
                    "me",
                    "status",
                    "house",
                    "home",
                    "right",
                    "now",
                    "currently",
                    "inside",
                    "indoor",
                ];
                let q_tokens: Vec<String> = crate::ai_memory::split_normalized_words(raw_query)
                    .into_iter()
                    .filter(|w| !CLIMATE_STOP.contains(&w.as_str()))
                    .collect();

                let mut focused_sensors: Vec<Value> = Vec::new();
                let mut matched_member_name: Option<String> = None;
                let mut unmatched_message: Option<String> = None;

                if !q_tokens.is_empty() {
                    let all_climate: Vec<&Resource> = sensor_res
                        .iter()
                        .chain(thermostat_res.iter())
                        .copied()
                        .collect();

                    // 1. Check Household Members (accounts + child/family profiles + nicknames + room_hint!)
                    let matched_member = members.iter().find(|m| {
                        let mut m_words: Vec<String> =
                            crate::ai_memory::split_normalized_words(&m.name);
                        if let Some(ref un) = m.username {
                            m_words.push(un.to_ascii_lowercase());
                        }
                        for n in &m.nicknames {
                            m_words.extend(crate::ai_memory::split_normalized_words(n));
                        }
                        q_tokens.iter().any(|t| {
                            m_words
                                .iter()
                                .any(|w| crate::ai_memory::word_matches_token(w, t))
                        })
                    });

                    if let Some(m) = matched_member {
                        matched_member_name = Some(m.name.clone());
                        // 1a. Climate sensors explicitly assigned to this member
                        for r in &all_climate {
                            if crate::ai_memory::resource_assigned_user_ids(r)
                                .iter()
                                .any(|uid| uid == &m.id)
                            {
                                focused_sensors.push(to_sensor_json(r));
                            }
                        }
                        // 1b. Room hint match if not explicitly assigned yet
                        if focused_sensors.is_empty()
                            && let Some(ref rh) = m.room_hint
                        {
                            let rh_words = crate::ai_memory::split_normalized_words(rh);
                            for r in &all_climate {
                                let r_words = crate::ai_memory::split_normalized_words(&r.name);
                                if rh_words.iter().any(|rw| {
                                    r_words
                                        .iter()
                                        .any(|w| crate::ai_memory::word_matches_token(w, rw))
                                }) {
                                    focused_sensors.push(to_sensor_json(r));
                                }
                            }
                        }
                    }

                    // 2. Direct room sensor / alias match
                    if focused_sensors.is_empty() {
                        for r in &all_climate {
                            let name_words = crate::ai_memory::split_normalized_words(&r.name);
                            let alias_words: Vec<String> =
                                crate::ai_memory::resource_custom_aliases(r)
                                    .into_iter()
                                    .flat_map(|a| crate::ai_memory::split_normalized_words(&a))
                                    .collect();
                            let hit = q_tokens.iter().any(|t| {
                                name_words
                                    .iter()
                                    .chain(alias_words.iter())
                                    .any(|w| crate::ai_memory::word_matches_token(w, t))
                            });
                            if hit {
                                focused_sensors.push(to_sensor_json(r));
                            }
                        }
                    }

                    // 3. ZERO-GUESS GUARDRAIL: if they asked about a specific person/room (e.g. Freddy)
                    // and ZERO sensors matched, be honest and list the available room sensors!
                    if focused_sensors.is_empty() {
                        let avail: Vec<String> = all_climate
                            .iter()
                            .map(|r| {
                                if let Some(tf) = r
                                    .state
                                    .get("current_temp_f")
                                    .or_else(|| r.state.get("temperature"))
                                    .and_then(Value::as_f64)
                                {
                                    format!("{} ({tf:.1}°F)", r.name)
                                } else {
                                    r.name.clone()
                                }
                            })
                            .collect();
                        let subject = matched_member_name
                            .clone()
                            .unwrap_or_else(|| q_tokens.join(" "));
                        unmatched_message = Some(format!(
                            "No temperature sensor is assigned to **{subject}** yet, so I didn't guess. Available sensors: {}. You can add a child/family profile in **Settings → Users** and assign their room sensor right from **Climate** or **Devices**.",
                            if avail.is_empty() {
                                "none".to_string()
                            } else {
                                avail.join(", ")
                            }
                        ));
                    }
                }

                json!({
                    "thermostats": thermostats,
                    "sensors": sensors,
                    "focused_sensors": focused_sensors,
                    "matched_member": matched_member_name,
                    "unmatched_message": unmatched_message,
                })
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
                let target_id = match self
                    .resolve_resource_arg(args, Some(ResourceKind::Camera))
                    .await
                {
                    Some(id) => Some(id),
                    None => {
                        self.resolve_resource_arg(args, Some(ResourceKind::Doorbell))
                            .await
                    }
                };
                let Some(rid) = target_id else {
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
                let circuits = self
                    .store()
                    .list_house_circuits(None)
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
                                || a.manufacturer
                                    .as_deref()
                                    .is_some_and(|m| m.to_ascii_lowercase().contains(qs))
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
                            "location": a.location_text,
                        })
                    })
                    .collect();
                let matched_circuits: Vec<Value> = circuits
                    .iter()
                    .filter(|c| {
                        q.as_deref().is_none_or(|qs| {
                            c.label_verbatim.to_ascii_lowercase().contains(qs)
                                || c.note
                                    .as_deref()
                                    .is_some_and(|n| n.to_ascii_lowercase().contains(qs))
                        })
                    })
                    .take(12)
                    .map(|c| {
                        json!({
                            "positions": c.positions,
                            "label": c.label_verbatim,
                            "amps": c.amperes,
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
                    "circuits": matched_circuits,
                    "overdue_tasks": overdue,
                    "upcoming_tasks": upcoming,
                })
            }
            "search_house_manuals" => {
                let q = args.get("query").and_then(Value::as_str).unwrap_or("");
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(6)
                    .clamp(1, 15);
                let hits = self
                    .store()
                    .search_house_document_pages(q, None, limit)
                    .await
                    .unwrap_or_default();
                json!({
                    "count": hits.len(),
                    "hits": hits.into_iter().map(|h| json!({
                        "document_id": h.document_id,
                        "document_title": h.document_title,
                        "page_number": h.page_number,
                        "snippet": h.snippet,
                    })).collect::<Vec<_>>(),
                })
            }
            "list_automations" => {
                let autos = self.store().list_automations().await.unwrap_or_default();
                json!({
                    "count": autos.len(),
                    "automations": autos.into_iter().map(|a| json!({
                        "id": a.id,
                        "name": a.name,
                        "enabled": a.enabled,
                        "description": a.description,
                    })).collect::<Vec<_>>(),
                })
            }
            "toggle_automation" => {
                let id_or_name = args
                    .get("automation_id")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let enabled = args.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let autos = self.store().list_automations().await.unwrap_or_default();
                let Some(mut target) = autos.into_iter().find(|a| {
                    a.id.to_string() == id_or_name
                        || a.name
                            .to_ascii_lowercase()
                            .contains(&id_or_name.to_ascii_lowercase())
                }) else {
                    return json!({ "error": "Automation not found." });
                };
                if !explicit_approval || !actor.has_scope(PermissionScope::Admin) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "toggle_automation",
                        "arguments": { "automation_id": target.id, "enabled": enabled },
                        "summary": format!("{} automation '{}'", if enabled { "Enable" } else { "Disable" }, target.name),
                    });
                }
                target.enabled = enabled;
                match self.store().upsert_automation(&target).await {
                    Ok(_) => json!({ "ok": true, "name": target.name, "enabled": enabled }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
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
            "clip_url_to_reader" => {
                let url = args.get("url").and_then(Value::as_str).unwrap_or("");
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let note = args.get("note").and_then(Value::as_str).map(str::to_string);
                match self.clip_url_to_reading_list(actor, url, title, note).await {
                    Ok(art) => {
                        json!({ "ok": true, "id": art.id, "title": art.title, "url": art.url })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            // ── Living Adaptive Memory Tools ─────────────────────────────────
            "remember_fact" => {
                let category = args
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("preference")
                    .to_string();
                let key = args
                    .get("memory_key")
                    .and_then(Value::as_str)
                    .unwrap_or("preference:general")
                    .to_string();
                let content = args
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let household_wide = args
                    .get("household_wide")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if content.is_empty() {
                    return json!({ "error": "content is required" });
                }
                match self
                    .store()
                    .upsert_ai_memory(UpsertAiMemory {
                        actor_id: if household_wide {
                            None
                        } else {
                            Some(actor.actor_id)
                        },
                        category,
                        memory_key: key,
                        content,
                        confidence: 0.98,
                        source: "explicit".into(),
                        evidence_count: 1,
                    })
                    .await
                {
                    Ok(rec) => {
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::MemoryLearned {
                                memory: rec.clone(),
                            },
                        );
                        json!({ "ok": true, "memory": rec })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "forget_memory" => {
                let key_or_id = args
                    .get("memory_key")
                    .or_else(|| args.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                match self
                    .store()
                    .delete_ai_memory_by_key(Some(actor.actor_id), key_or_id.to_string())
                    .await
                {
                    Ok(deleted) => json!({ "ok": deleted, "removed": key_or_id }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "list_memories" => {
                let list = self
                    .store()
                    .list_ai_memories(Some(actor.actor_id), 60)
                    .await
                    .unwrap_or_default();
                json!({ "count": list.len(), "memories": list })
            }
            other => {
                if let Some(ext_res) = self
                    .execute_extended_agent_tool(
                        actor,
                        other,
                        args,
                        allow_auto_mutate,
                        explicit_approval,
                    )
                    .await
                {
                    ext_res
                } else {
                    json!({ "error": format!("Guardrail rejected unknown tool '{other}'") })
                }
            }
        }
    }

    pub(crate) async fn resolve_resource_arg(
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
                    r.kind == pk
                        || (pk == ResourceKind::Camera && r.kind == ResourceKind::Doorbell)
                        || (pk == ResourceKind::Doorbell && r.kind == ResourceKind::Camera)
                })
                .map(|r| r.id);
        }
        None
    }
}

// ── Natural-Language Helpers & Prompt Construction ───────────────────────────

fn extract_percentage(lower: &str) -> Option<u64> {
    for tok in lower.split_whitespace() {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '%');
        if let Some(num_str) = clean.strip_suffix('%')
            && let Ok(v) = num_str.parse::<u64>()
        {
            return Some(v.clamp(0, 100));
        }
    }
    if lower.contains("dim") || lower.contains("brightness") {
        for tok in lower.split_whitespace() {
            if let Ok(v) = tok.parse::<u64>()
                && v <= 100
            {
                return Some(v);
            }
        }
    }
    None
}

fn extract_target_temp(lower: &str) -> Option<f64> {
    if !(lower.contains("set ")
        || lower.contains("make ")
        || lower.contains("turn ")
        || lower.contains("adjust "))
    {
        return None;
    }
    for tok in lower.split_whitespace() {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
        if let Ok(v) = clean.parse::<f64>()
            && (55.0..=85.0).contains(&v)
        {
            return Some(v);
        }
    }
    None
}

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

fn build_agent_system_prompt(
    custom_instructions: &str,
    memories: &[AiMemoryRecord],
    modules_prompt_block: &str,
) -> String {
    let now_str = chrono::Local::now().format("%A, %B %e, %Y at %I:%M %p");
    let mut p = format!(
        "You are Sentinel, the intelligent, private, self-hosted household control brain running on the homeowner's local server. Current local time: {now_str}.\n\
        You have direct agentic tools over the entire house: Philips Hue & LIFX lights/rooms/scenes, Circadian Adaptive Lighting, Unified Cross-Brand Scenes, Ecobee thermostats, UniFi Protect cameras & AI Vision, Doorbell LCD messages, Energy/PoE cost insights, House Operations assets, breakers & indexed PDF manuals, Automations, RSS Reader, and persistent Household Memory.\n\n\
        Core behavioral rules:\n\
        1. Act directly and decisively when the user asks you to control something (e.g., 'turn off my bedroom lights' -> call `control_lights(query='bedroom', on=false)` immediately, without asking unnecessary clarifying questions).\n\
        2. Use learned household habits & memories automatically: e.g., if the user says 'turn off my lights' without a room name, `control_lights(query='my lights', on=false)` uses their saved alias or most-frequently toggled interior room and avoids untouched porch/exterior lights.\n\
        3. Learn continuously: whenever the user corrects you, states a preference, defines a shorthand (e.g. 'when I say my lights I mean bedroom', 'keep bedroom at 68 at night', 'our car is a silver SUV'), or teaches you a household fact, IMMEDIATELY call `remember_fact` so you remember it forever across every future chat.\n\
        4. DETERMINISTIC GROUNDING RULE: NEVER claim you turned off a device, adjusted a thermostat, logged maintenance, sent a push, or saved memory unless you ACTUALLY called the tool in this turn and received `ok: true`. Never invent device names, temperatures, camera sightings, client IPs, or manual specs—always call a tool to read live state first. When a high-impact tool returns `pending_approval: true`, explicitly tell the homeowner to tap **Approve & Run**."
    );

    if !memories.is_empty() {
        p.push_str("\n\nLearned Household Memory & User Habits (apply automatically):\n");
        for m in memories.iter().take(25) {
            p.push_str(&format!(
                "- [{} | {}] `{}`: {}\n",
                m.category, m.source, m.memory_key, m.content
            ));
        }
    }

    if !modules_prompt_block.trim().is_empty() {
        p.push_str(modules_prompt_block);
    }

    if !custom_instructions.trim().is_empty() {
        p.push_str("\nHomeowner System Instructions:\n");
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
    let mut defs = vec![
        json!({
            "name": "get_home_overview",
            "description": "Get live household summary: device counts, offline devices, cameras, currently lit lights, room list, and thermostat temps.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_devices",
            "description": "List household devices (camera, light, light_group, thermostat, switch, network) with IDs, live state, and Hue room scenes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "description": "Optional filter: camera, light, light_group, thermostat, switch" },
                    "query": { "type": "string", "description": "Optional name substring filter" }
                }
            }
        }),
        json!({
            "name": "control_lights",
            "description": "Control one or more Hue/LIFX lights or rooms simultaneously. Handles room names ('bedroom', 'office', 'living room'), 'all lights', OR ambiguous shorthand ('my lights') using learned user habits & aliases (avoiding untouched porch/exterior lights unless explicitly named).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Room name, bulb name, 'all lights', or 'my lights'" },
                    "resource_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional explicit resource UUIDs" },
                    "on": { "type": "boolean" },
                    "brightness": { "type": "integer", "description": "0-100" },
                    "kelvin": { "type": "integer", "description": "Color temperature 2000-6500K" },
                    "hue": { "type": "number", "description": "0-360" },
                    "saturation": { "type": "number", "description": "0-100" }
                }
            }
        }),
        json!({
            "name": "activate_hue_scene",
            "description": "Activate a native Philips Hue room scene (e.g. 'Concentrate', 'Relax', 'Savanna Sunset') in a named room.",
            "parameters": {
                "type": "object",
                "required": ["scene_name"],
                "properties": {
                    "room": { "type": "string" },
                    "scene_name": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_unified_scenes",
            "description": "List cross-brand Unified Scenes (Hue + LIFX + Ecobee) and Circadian Adaptive Lighting status.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "activate_unified_scene",
            "description": "Activate a cross-brand Unified Scene by name or ID across Hue, LIFX, and Ecobee.",
            "parameters": {
                "type": "object",
                "properties": {
                    "scene_name": { "type": "string" },
                    "scene_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "create_unified_scene",
            "description": "Create and save a new Unified Cross-Brand Scene combining Hue, LIFX, and Ecobee actions.",
            "parameters": {
                "type": "object",
                "required": ["name", "actions"],
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "icon": { "type": "string" },
                    "color": { "type": "string" },
                    "actions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "resource_id": { "type": "string" },
                                "command_name": { "type": "string" },
                                "input": { "type": "object" },
                                "label": { "type": "string" }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "set_adaptive_lighting",
            "description": "Enable/disable Circadian Adaptive Lighting or immediately apply the current solar Kelvin curve to active Hue & LIFX bulbs.",
            "parameters": {
                "type": "object",
                "properties": {
                    "enabled": { "type": "boolean" },
                    "apply_now": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "get_climate_status",
            "description": "Inspect all thermostats AND room temperature/occupancy sensors. Pass optional 'query' (e.g. \"Freddy's room\", 'nursery', 'master') to deterministically resolve a specific family member's or room's temperature sensor.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional person or room name to focus on" }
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
            "name": "search_camera_events",
            "description": "Search AI camera event captions and Protect detection events in natural language (packages, vehicles, front door, people).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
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
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "question": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "snooze_camera_alerts",
            "description": "Snooze push alerts for a camera for N minutes (0 clears snooze).",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "minutes": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "send_doorbell_message",
            "description": "Display a short custom or preset message (up to 30 chars) on a UniFi Protect doorbell LCD screen, or reset it.",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "text": { "type": "string", "description": "Up to 30 chars; empty resets screen" },
                    "message_type": { "type": "string", "enum": ["CUSTOM_MESSAGE", "LEAVE_PACKAGE_AT_DOOR", "DO_NOT_DISTURB", "WELCOME", "RESET"] },
                    "duration_minutes": { "type": "integer" }
                }
            }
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
            "description": "Search House Operations assets (HVAC, appliances, water, electrical), breaker panel circuits, and overdue/upcoming maintenance tasks.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "search_house_manuals",
            "description": "Full-text search across indexed PDF owner manuals & house documents (filter sizes, reset procedures, wiring specs, warranty info).",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "list_automations",
            "description": "List all household automations & their enabled status.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "toggle_automation",
            "description": "Enable or disable a Sentinel automation by ID or name.",
            "parameters": {
                "type": "object",
                "required": ["enabled"],
                "properties": {
                    "automation_id": { "type": "string" },
                    "name": { "type": "string" },
                    "enabled": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "search_rss_articles",
            "description": "Search RSS feeds and Reading List articles (unread, saved, or by keyword).",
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
            "name": "clip_url_to_reader",
            "description": "Archive any web article URL into Sentinel's Reading List in full-text Reader Mode.",
            "parameters": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": { "type": "string" },
                    "title": { "type": "string" },
                    "note": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "remember_fact",
            "description": "Save a learned user shorthand, preference, correction, or household fact permanently into Sentinel Memory (e.g., alias:my_lights -> 'Bedroom lights, not porch lights'). Call this whenever the user teaches or corrects you.",
            "parameters": {
                "type": "object",
                "required": ["memory_key", "content"],
                "properties": {
                    "category": { "type": "string", "enum": ["alias", "preference", "habit", "fact", "rule"] },
                    "memory_key": { "type": "string", "description": "Stable snake_case key e.g. alias:my_lights or pref:bedtime_temp" },
                    "content": { "type": "string", "description": "Clear natural-language rule or fact" },
                    "household_wide": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "forget_memory",
            "description": "Delete a saved memory or learned habit by its ID or memory_key.",
            "parameters": {
                "type": "object",
                "required": ["memory_key"],
                "properties": {
                    "memory_key": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_memories",
            "description": "List all saved user preferences, aliases, and learned behavioral habits.",
            "parameters": { "type": "object", "properties": {} }
        }),
    ];
    defs.extend(crate::ai_tools_ext::extended_tool_definitions());
    defs
}

fn extract_added_member_name(text: &str) -> Option<String> {
    let trimmed = text.trim().trim_end_matches(['.', '!', '?']);
    let lower = trimmed.to_ascii_lowercase();
    // Patterns: "add Freddy as a child", "add my son Freddy", "add my daughter Mia as a child"
    let after_prefix = if let Some(idx) = lower.find("my son ") {
        &trimmed[idx + 7..]
    } else if let Some(idx) = lower.find("my daughter ") {
        &trimmed[idx + 12..]
    } else if let Some(idx) = lower.find("add ") {
        &trimmed[idx + 4..]
    } else {
        let idx = lower.find("create ")?;
        &trimmed[idx + 7..]
    };
    let cut = after_prefix
        .to_ascii_lowercase()
        .find(" as ")
        .map_or(after_prefix, |i| &after_prefix[..i]);
    let clean = cut
        .trim()
        .trim_matches(['"', '\'', '“', '”'])
        .trim()
        .to_string();
    if clean.len() >= 2 && clean.len() <= 40 {
        Some(clean)
    } else {
        None
    }
}

fn extract_assign_device_intent(text: &str) -> Option<(String, String)> {
    let trimmed = text.trim().trim_end_matches(['.', '!', '?']);
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("assign ") && !lower.contains(" assign ") {
        return None;
    }
    let start = if lower.starts_with("assign ") {
        7
    } else {
        lower.find(" assign ")? + 8
    };
    let rest = &trimmed[start..];
    let rest_lower = rest.to_ascii_lowercase();
    let to_idx = rest_lower.rfind(" to ")?;
    let dev = rest[..to_idx]
        .trim()
        .trim_start_matches("the ")
        .trim_matches(['"', '\'', '“', '”'])
        .trim();
    let member = rest[to_idx + 4..]
        .trim()
        .trim_matches(['"', '\'', '“', '”'])
        .trim();
    if dev.len() >= 2 && member.len() >= 2 {
        Some((dev.to_string(), member.to_string()))
    } else {
        None
    }
}
