use std::time::Instant;

use serde_json::Value;

use sentinel_core::{ActorContext, DomainError, DomainResult, PermissionScope};

use crate::AppService;

use super::ai_http_client;
use super::types::{
    AI_CONFIG_PREF_KEY, AiConfigView, AiProviderTestResult, EffectiveModelRuntime, StoredAiConfig,
    UpdateAiConfigRequest,
};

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
        "gemini" => "gemini-3.5-flash-lite",
        _ => "sentinel-local-v2",
    }
}

pub(crate) fn default_vision_model(provider: &str) -> &'static str {
    match provider {
        "ollama" => "llava",
        "openai" => "gpt-4o-mini",
        "anthropic" => "claude-sonnet-4-20250514",
        "gemini" => "gemini-3.5-flash-lite",
        _ => "sentinel-local-heuristic",
    }
}

pub(crate) fn migrate_retired_model(provider: &str, model: &str) -> String {
    let trimmed = model.trim();
    if provider == "gemini"
        && matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "gemini-2.5-flash" | "gemini-2.0-flash" | "gemini-1.5-flash"
        )
    {
        return default_chat_model("gemini").to_string();
    }
    trimmed.to_string()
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
                migrate_retired_model(&provider, &cfg.chat_model)
            },
            vision_model: if cfg.vision_model.trim().is_empty() {
                default_vision_model(&provider).to_string()
            } else {
                migrate_retired_model(&provider, &cfg.vision_model)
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

    pub(crate) async fn resolve_runtime(&self, profile_id: Option<&str>) -> EffectiveModelRuntime {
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
                    migrate_retired_model(&provider, &prof.chat_model)
                },
                vision_model: if prof.vision_model.trim().is_empty() {
                    default_vision_model(&provider).to_string()
                } else {
                    migrate_retired_model(&provider, &prof.vision_model)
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
                migrate_retired_model(&provider, &base_cfg.chat_model)
            },
            vision_model: if base_cfg.vision_model.trim().is_empty() {
                default_vision_model(&provider).to_string()
            } else {
                migrate_retired_model(&provider, &base_cfg.vision_model)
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
                        let mut models: Vec<String> = body
                            .get("models")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter(|m| {
                                        m.get("supportedGenerationMethods")
                                            .and_then(Value::as_array)
                                            .is_some_and(|methods| {
                                                methods.iter().any(|v| {
                                                    v.as_str() == Some("generateContent")
                                                })
                                            })
                                    })
                                    .filter_map(|m| m.get("name").and_then(Value::as_str))
                                    .map(|s| s.strip_prefix("models/").unwrap_or(s).to_string())
                                    .filter(|m| {
                                        m.starts_with("gemini-")
                                            && !m.contains("embedding")
                                            && !m.contains("1.0")
                                            && !m.contains("1.5")
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        models.sort();
                        models.reverse();
                        models.truncate(30);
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
}
