use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use sentinel_storage::{AiChatMessageRecord, AiChatSessionRecord};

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
    0.55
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
    #[serde(default)]
    pub message_id: Option<String>,
    #[serde(default)]
    pub trace_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AudioTranscriptionResult {
    pub ok: bool,
    pub text: String,
    pub provider: String,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyBriefAiNarrative {
    pub day: String,
    pub generated_at: chrono::DateTime<Utc>,
    pub source: String,
    pub model: String,
    pub headline: String,
    pub greeting_note: String,
    pub focus_points: Vec<String>,
    pub day_prep_tip: String,
    pub evening_outlook: String,
}

#[derive(Debug, Clone)]
pub(crate) struct EffectiveModelRuntime {
    pub(crate) provider: String,
    pub(crate) base_url: String,
    pub(crate) chat_model: String,
    pub(crate) vision_model: String,
    pub(crate) api_key: Option<String>,
    pub(crate) system_prompt_extra: String,
    pub(crate) temperature: f64,
    pub(crate) max_tool_rounds: usize,
    pub(crate) allow_safe_auto_actions: bool,
    pub(crate) routed_tier: Option<String>,
    pub(crate) routed_profile_name: Option<String>,
}
