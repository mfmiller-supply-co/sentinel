use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64_STD;
use chrono::Utc;
use serde_json::{Value, json};
use tokio::sync::Semaphore;

use sentinel_core::{ActorContext, DomainError, DomainEvent, DomainResult, ResourceId};
use sentinel_storage::{CameraEventCaptionRecord, NewCameraEventCaption};

use crate::AppService;

use super::ai_http_client;
use super::types::{DailyBriefAiNarrative, EffectiveModelRuntime};

// ── Rate Limiter for Background Auto-Captioning ──────────────────────────────

static CAPTION_SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
static CAPTION_COOLDOWN: OnceLock<Mutex<HashMap<ResourceId, Instant>>> = OnceLock::new();

fn caption_semaphore() -> Arc<Semaphore> {
    CAPTION_SEM
        .get_or_init(|| Arc::new(Semaphore::new(1)))
        .clone()
}

impl AppService {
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
            && let Ok(jpeg) = self
                .fetch_resource_snapshot(actor, resource_id, Some("main"))
                .await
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

    // ── Replayable AI Daily Brief Narrative (Cached per Day) ─────────────────

    /// Generates (or returns today's cached) executive AI morning brief synthesized
    /// from live household telemetry, weather, schedule, maintenance, and reader highlights.
    pub async fn get_or_generate_daily_brief_ai(
        &self,
        context_json: &Value,
        force_refresh: bool,
    ) -> DailyBriefAiNarrative {
        const PREF_KEY: &str = "briefing.ai_narrative_v1";
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();

        if !force_refresh
            && let Ok(Some(saved)) = self.store().get_preference(PREF_KEY).await
            && let Ok(parsed) = serde_json::from_value::<DailyBriefAiNarrative>(saved)
            && parsed.day == today
            && !parsed.headline.trim().is_empty()
        {
            return parsed;
        }

        let fallback = build_deterministic_daily_brief(&today, context_json);
        let rt = self.resolve_runtime(None).await;
        if rt.provider == "local" || rt.chat_model.trim().is_empty() {
            return fallback;
        }

        let system_prompt = "You are Sentinel, a calm, sharp, friendly private household AI assistant preparing a morning Daily Brief slide deck for the homeowner. \
Respond ONLY with valid compact JSON (no markdown fences) matching this exact schema: \
{\"headline\":\"short punchy 4-8 word day headline\",\"greeting_note\":\"2 concise warm sentences setting up the day based on weather, home status, and schedule\",\"focus_points\":[\"3 to 4 crisp actionable or notable bullet points, max 14 words each\"],\"day_prep_tip\":\"1 practical tip for weather, comfort, or home tasks today\",\"evening_outlook\":\"1 short sentence previewing tonight's home automations or sleep routines\"}. \
Be grounded strictly in the provided JSON facts; never invent devices, events, or temperatures.";

        let user_prompt = format!(
            "Here is today's live household telemetry snapshot:\n{}",
            serde_json::to_string(context_json).unwrap_or_default()
        );

        match call_text_completion_model(&rt, system_prompt, &user_prompt).await {
            Ok(raw) => {
                if let Some(mut narrative) = parse_daily_brief_json(&raw, &today, &rt.chat_model) {
                    narrative.source = "ai".into();
                    if let Ok(val) = serde_json::to_value(&narrative) {
                        let _ = self.store().set_preference(PREF_KEY.to_string(), val).await;
                    }
                    return narrative;
                }
                fallback
            }
            Err(err) => {
                tracing::debug!(error = %err, "AI Daily Brief generation fell back to local summary");
                fallback
            }
        }
    }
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

pub(super) async fn call_text_completion_model(
    rt: &EffectiveModelRuntime,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let client = ai_http_client();
    let timeout = Duration::from_secs(18);
    let fut = async {
        match rt.provider.as_str() {
            "ollama" => {
                let body = json!({
                    "model": rt.chat_model,
                    "stream": false,
                    "messages": [
                        { "role": "system", "content": system_prompt },
                        { "role": "user", "content": user_prompt }
                    ]
                });
                let resp = client
                    .post(format!("{}/api/chat", rt.base_url))
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("ollama brief HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                Ok(val
                    .pointer("/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string())
            }
            "openai" => {
                let body = json!({
                    "model": rt.chat_model,
                    "max_tokens": 420,
                    "temperature": 0.4,
                    "messages": [
                        { "role": "system", "content": system_prompt },
                        { "role": "user", "content": user_prompt }
                    ]
                });
                let mut req = client
                    .post(format!("{}/chat/completions", rt.base_url))
                    .json(&body);
                if let Some(ref key) = rt.api_key {
                    req = req.bearer_auth(key);
                }
                let resp = req.send().await.map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("openai brief HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                Ok(val
                    .pointer("/choices/0/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string())
            }
            "anthropic" => {
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Anthropic API key".to_string())?;
                let body = json!({
                    "model": rt.chat_model,
                    "max_tokens": 420,
                    "system": system_prompt,
                    "messages": [{ "role": "user", "content": user_prompt }]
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
                    return Err(format!("anthropic brief HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                Ok(val
                    .pointer("/content/0/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string())
            }
            "gemini" => {
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Gemini API key".to_string())?;
                let body = json!({
                    "system_instruction": { "parts": [{ "text": system_prompt }] },
                    "contents": [{ "parts": [{ "text": user_prompt }] }]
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
                    return Err(format!("gemini brief HTTP {}", resp.status()));
                }
                let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                Ok(val
                    .pointer("/candidates/0/content/parts/0/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string())
            }
            _ => Err("local provider".into()),
        }
    };

    tokio::time::timeout(timeout, fut)
        .await
        .map_err(|_| "AI Daily Brief timed out".to_string())?
}

fn parse_daily_brief_json(raw: &str, today: &str, model: &str) -> Option<DailyBriefAiNarrative> {
    let trimmed = raw.trim();
    let json_slice = match (trimmed.find('{'), trimmed.rfind('}')) {
        (Some(start), Some(end)) if end > start => &trimmed[start..=end],
        _ => return None,
    };
    let val: Value = serde_json::from_str(json_slice).ok()?;
    let headline = val.get("headline")?.as_str()?.trim().to_string();
    let greeting_note = val.get("greeting_note")?.as_str()?.trim().to_string();
    if headline.is_empty() || greeting_note.is_empty() {
        return None;
    }
    let focus_points: Vec<String> = val
        .get("focus_points")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(4)
                .collect()
        })
        .unwrap_or_default();
    let day_prep_tip = val
        .get("day_prep_tip")
        .and_then(Value::as_str)
        .unwrap_or("All core home systems are nominal and ready for the day.")
        .trim()
        .to_string();
    let evening_outlook = val
        .get("evening_outlook")
        .and_then(Value::as_str)
        .unwrap_or("Sunset lighting and bedtime routines are armed for tonight.")
        .trim()
        .to_string();

    Some(DailyBriefAiNarrative {
        day: today.to_string(),
        generated_at: Utc::now(),
        source: "ai".into(),
        model: model.to_string(),
        headline,
        greeting_note,
        focus_points,
        day_prep_tip,
        evening_outlook,
    })
}

fn build_deterministic_daily_brief(today: &str, ctx: &Value) -> DailyBriefAiNarrative {
    use chrono::Timelike;
    let hour = chrono::Local::now().hour();
    let headline = if hour < 12 {
        "Your Morning Home Rundown".to_string()
    } else if hour < 17 {
        "Your Afternoon Home Pulse".to_string()
    } else {
        "Your Evening Home Rundown".to_string()
    };

    let detections = ctx
        .pointer("/security/total_detections")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let offline = ctx
        .pointer("/resilience/offline_count")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let overdue = ctx
        .pointer("/house/overdue_maintenance")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let weather_str = ctx.get("weather").and_then(Value::as_str);
    let scheduled_count = ctx
        .get("scheduled_automations")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let unread_count = ctx
        .get("top_unread_headlines")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);

    let greeting_note = match weather_str {
        Some(w) if !w.trim().is_empty() => format!(
            "Outside it's {w}. Inside, your home logged {detections} camera detection{} over the last 24 hours with {} scheduled automation{} ready.",
            if detections == 1 { "" } else { "s" },
            scheduled_count,
            if scheduled_count == 1 { "" } else { "s" },
        ),
        _ => format!(
            "Your home is steady and online with {detections} camera detection{} over the past 24 hours and {scheduled_count} scheduled automation{} queued for today.",
            if detections == 1 { "" } else { "s" },
            if scheduled_count == 1 { "" } else { "s" },
        ),
    };

    let mut focus_points = Vec::new();
    if offline > 0 {
        focus_points.push(format!(
            "{offline} device{} currently offline — check Network or Lights if unexpected.",
            if offline == 1 { "" } else { "s" }
        ));
    } else {
        focus_points.push("All core integrations and sensors are reporting healthy.".into());
    }
    if overdue > 0 {
        focus_points.push(format!(
            "{overdue} overdue house maintenance task{} waiting in House Operations.",
            if overdue == 1 { "" } else { "s" }
        ));
    }
    if scheduled_count > 0 {
        focus_points.push(format!(
            "{scheduled_count} scheduled lighting & home rules armed across today's timeline."
        ));
    }
    if unread_count > 0 {
        focus_points.push(format!(
            "{unread_count} fresh unread headlines ready in your Reader."
        ));
    }

    DailyBriefAiNarrative {
        day: today.to_string(),
        generated_at: Utc::now(),
        source: "local".into(),
        model: "sentinel-local".into(),
        headline,
        greeting_note,
        focus_points,
        day_prep_tip:
            "Swipe through Climate, Overnight Security, Schedule, and Reader picks below — replay anytime from the Briefing bar."
                .into(),
        evening_outlook:
            "Sunset lighting triggers and bedtime routines are armed automatically for tonight."
                .into(),
    }
}
