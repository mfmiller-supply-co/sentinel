//! Persistent Adaptive Household Memory, Behavioral Habit Learning from Command History,
//! Smart Fuzzy Light/Room Disambiguation, and Upgradeable AI Model Profiles.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{Local, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, ActorId, DomainError, DomainResult, PermissionScope, Resource, ResourceId,
    ResourceKind,
};
use sentinel_storage::{
    AiMemoryRecord, AiModelProfileRecord, UpsertAiMemory, UpsertAiModelProfile,
};

use crate::AppService;

// ── Public DTOs ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AiModelProfileView {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub chat_model: String,
    pub vision_model: String,
    pub has_api_key: bool,
    pub system_prompt: String,
    pub temperature: f64,
    pub max_tool_rounds: i32,
    pub is_default: bool,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SaveAiModelProfileRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub chat_model: String,
    #[serde(default)]
    pub vision_model: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default = "default_temp")]
    pub temperature: f64,
    #[serde(default = "default_rounds")]
    pub max_tool_rounds: i32,
    #[serde(default)]
    pub is_default: bool,
}

fn default_temp() -> f64 {
    0.2
}
fn default_rounds() -> i32 {
    8
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SaveAiMemoryRequest {
    #[serde(default = "default_cat")]
    pub category: String,
    pub memory_key: String,
    pub content: String,
    #[serde(default)]
    pub household_wide: bool,
}

fn default_cat() -> String {
    "preference".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankCitation {
    pub id: String,
    pub title: String,
    pub kind: String,
    #[serde(default)]
    pub trust_tier: String,
    pub rel_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer_uri: Option<String>,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentPlanStep {
    pub label: String,
    pub status: String,
}

/// Real-time Server-Sent Events emitted during an Agentic Home Chat turn.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentStreamEvent {
    Status {
        message: String,
    },
    Thinking {
        text: String,
        elapsed_ms: u64,
    },
    Plan {
        title: String,
        steps: Vec<AgentPlanStep>,
    },
    ModulesLoaded {
        modules: Vec<crate::ai_memory_modules::LoadedModuleBadge>,
        total_tokens: i32,
    },
    MemoryBankAssembled {
        memories_count: usize,
        pointers_count: usize,
        source: String,
        citations: Vec<MemoryBankCitation>,
    },
    ToolStart {
        tool: String,
        label: String,
    },
    ToolDone {
        tool: String,
        status: String,
        duration_ms: u64,
        trace: Value,
    },
    MemoryLearned {
        memory: AiMemoryRecord,
    },
    Delta {
        text: String,
    },
    Done {
        response: crate::ai_agent::AgentChatTurnResponse,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone)]
pub struct ResolvedLightSelection {
    pub targets: Vec<Resource>,
    pub reason: String,
    pub used_learned_habit: bool,
}

static HABIT_REFRESH_THROTTLE: OnceLock<Mutex<HashMap<ActorId, Instant>>> = OnceLock::new();

pub fn profile_to_view(rec: AiModelProfileRecord) -> AiModelProfileView {
    AiModelProfileView {
        id: rec.id,
        name: rec.name,
        provider: rec.provider,
        base_url: rec.base_url,
        chat_model: rec.chat_model,
        vision_model: rec.vision_model,
        has_api_key: rec
            .api_key_encrypted
            .as_deref()
            .is_some_and(|s| !s.is_empty()),
        system_prompt: rec.system_prompt,
        temperature: rec.temperature,
        max_tool_rounds: rec.max_tool_rounds,
        is_default: rec.is_default,
    }
}

pub fn is_exterior_light_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    l.contains("porch")
        || l.contains("exterior")
        || l.contains("outside")
        || l.contains("outdoor")
        || l.contains("driveway")
        || l.contains("flood")
        || l.contains("patio")
        || l.contains("yard")
        || l.contains("landscape")
        || l.contains("garage door")
        || l.contains("front door")
}

fn is_human_command(actor_label: &str) -> bool {
    let l = actor_label.to_ascii_lowercase();
    !l.starts_with("system:")
        && l != "adaptive-lighting"
        && l != "snapshot-warmer"
        && l != "guest-wifi-timer"
        && !l.contains("automation")
}

impl AppService {
    // ── Model Profiles CRUD ──────────────────────────────────────────────────

    pub async fn list_ai_model_profiles(&self) -> DomainResult<Vec<AiModelProfileView>> {
        let rows = self
            .store()
            .list_ai_model_profiles()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(rows.into_iter().map(profile_to_view).collect())
    }

    pub async fn save_ai_model_profile(
        &self,
        actor: &ActorContext,
        req: SaveAiModelProfileRequest,
    ) -> DomainResult<AiModelProfileView> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to manage AI model profiles".into(),
            ));
        }
        let name = req.name.trim().to_string();
        if name.is_empty() {
            return Err(DomainError::Validation(
                "profile name cannot be empty".into(),
            ));
        }
        let provider = crate::ai_agent::normalize_provider(&req.provider);
        let api_key_encrypted = match req.api_key {
            Some(ref raw) if raw.trim().is_empty() => None,
            Some(ref raw) => Some(
                self.store()
                    .secrets()
                    .encrypt_string(raw.trim())
                    .map_err(|e| DomainError::Internal(format!("encrypt key: {e}")))?,
            ),
            None => None,
        };

        let saved = self
            .store()
            .upsert_ai_model_profile(UpsertAiModelProfile {
                id: req.id,
                name,
                provider: provider.clone(),
                base_url: req.base_url.trim().trim_end_matches('/').to_string(),
                chat_model: req.chat_model.trim().to_string(),
                vision_model: req.vision_model.trim().to_string(),
                api_key_encrypted,
                system_prompt: req.system_prompt.trim().chars().take(4000).collect(),
                temperature: req.temperature.clamp(0.0, 2.0),
                max_tool_rounds: req.max_tool_rounds.clamp(1, 12),
                is_default: req.is_default,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if saved.is_default {
            self.sync_default_profile_to_ai_config(&saved).await;
        }
        Ok(profile_to_view(saved))
    }

    pub async fn activate_default_ai_model_profile(
        &self,
        actor: &ActorContext,
        profile_id: &str,
    ) -> DomainResult<AiModelProfileView> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to switch default AI profile".into(),
            ));
        }
        let updated = self
            .store()
            .set_default_ai_model_profile(profile_id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("model profile not found".into()))?;
        self.sync_default_profile_to_ai_config(&updated).await;
        Ok(profile_to_view(updated))
    }

    pub async fn delete_ai_model_profile(
        &self,
        actor: &ActorContext,
        profile_id: &str,
    ) -> DomainResult<bool> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to delete AI profile".into(),
            ));
        }
        self.store()
            .delete_ai_model_profile(profile_id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    async fn sync_default_profile_to_ai_config(&self, p: &AiModelProfileRecord) {
        let mut cfg = self.load_stored_ai_config().await;
        cfg.provider = p.provider.clone();
        cfg.base_url = p.base_url.clone();
        cfg.chat_model = p.chat_model.clone();
        cfg.vision_model = p.vision_model.clone();
        if p.api_key_encrypted.is_some() {
            cfg.api_key_encrypted = p.api_key_encrypted.clone();
        }
        if !p.system_prompt.trim().is_empty() {
            cfg.custom_instructions = p.system_prompt.clone();
        }
        if let Ok(val) = serde_json::to_value(&cfg) {
            let _ = self
                .store()
                .set_preference(crate::ai_agent::AI_CONFIG_PREF_KEY.to_string(), val)
                .await;
        }
    }

    // ── Persistent Memory CRUD & Behavioral Habit Learning ───────────────────

    pub async fn list_actor_memories(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AiMemoryRecord>> {
        self.store()
            .list_ai_memories(Some(actor.actor_id), 100)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn save_explicit_memory(
        &self,
        actor: &ActorContext,
        req: SaveAiMemoryRequest,
    ) -> DomainResult<AiMemoryRecord> {
        if req.content.trim().is_empty() || req.memory_key.trim().is_empty() {
            return Err(DomainError::Validation(
                "memory_key and content are required".into(),
            ));
        }
        self.store()
            .upsert_ai_memory(UpsertAiMemory {
                actor_id: if req.household_wide {
                    None
                } else {
                    Some(actor.actor_id)
                },
                category: req.category,
                memory_key: req.memory_key,
                content: req.content,
                confidence: 1.0,
                source: "explicit".into(),
                evidence_count: 1,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn delete_actor_memory(&self, _actor: &ActorContext, id: &str) -> DomainResult<bool> {
        self.store()
            .delete_ai_memory(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    /// Lazily refreshes behavioral habits at most once every 15 minutes per actor.
    pub async fn maybe_refresh_behavioral_habits(&self, actor: &ActorContext) {
        let should_run = {
            let map = HABIT_REFRESH_THROTTLE.get_or_init(|| Mutex::new(HashMap::new()));
            let mut guard = map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match guard.get(&actor.actor_id) {
                Some(ts) if ts.elapsed() < Duration::from_secs(900) => false,
                _ => {
                    guard.insert(actor.actor_id, Instant::now());
                    true
                }
            }
        };
        if should_run {
            let _ = self.learn_household_habits(actor).await;
        }
    }

    /// Analyzes real human command history (`command_executions`) to automatically learn
    /// room & light toggle affinities, untouched exterior lights, evening habits, and
    /// preferred thermostat temperatures—persisting them into `ai_memories` (never overwriting
    /// explicit user rules!).
    pub async fn learn_household_habits(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AiMemoryRecord>> {
        let execs = self
            .store()
            .list_command_executions(500)
            .await
            .unwrap_or_default();
        let resources = self.store().list_resources().await.unwrap_or_default();
        let res_by_id: HashMap<ResourceId, &Resource> =
            resources.iter().map(|r| (r.id, r)).collect();

        // Map individual light external_id -> parent Hue room name
        let mut ext_to_room: HashMap<String, String> = HashMap::new();
        for r in &resources {
            if r.kind == ResourceKind::LightGroup
                && let Some(arr) = r
                    .metadata
                    .get("member_light_external_ids")
                    .and_then(Value::as_array)
            {
                for v in arr {
                    if let Some(ext) = v.as_str() {
                        ext_to_room.insert(ext.to_string(), r.name.clone());
                    }
                }
            }
        }

        let mut light_counts: HashMap<String, usize> = HashMap::new();
        let mut night_light_counts: HashMap<String, usize> = HashMap::new();
        let mut heat_temps: Vec<f64> = Vec::new();
        let mut cool_temps: Vec<f64> = Vec::new();
        let mut touched_light_names: HashSet<String> = HashSet::new();

        for ex in &execs {
            if !is_human_command(&ex.actor_label) {
                continue;
            }
            let local_hour = ex.created_at.with_timezone(&Local).hour();
            let is_night = local_hour >= 21 || local_hour <= 2;

            if matches!(
                ex.command_name.as_str(),
                "switch.set_state"
                    | "light.set_brightness"
                    | "light.set_color"
                    | "light.set_color_temp"
                    | "scene.activate"
            ) && let Some(rid) = ex.resource_id
                && let Some(res) = res_by_id.get(&rid)
                && matches!(
                    res.kind,
                    ResourceKind::Light | ResourceKind::LightGroup | ResourceKind::Floodlight
                )
            {
                let bucket = if res.kind == ResourceKind::LightGroup {
                    res.name.clone()
                } else {
                    ext_to_room
                        .get(&res.external_id)
                        .cloned()
                        .unwrap_or_else(|| res.name.clone())
                };
                touched_light_names.insert(res.name.to_ascii_lowercase());
                touched_light_names.insert(bucket.to_ascii_lowercase());
                *light_counts.entry(bucket.clone()).or_insert(0) += 1;
                if is_night {
                    *night_light_counts.entry(bucket).or_insert(0) += 1;
                }
            } else if ex.command_name == "climate.set_target_temperature" {
                if let Some(t) = ex
                    .input_redacted
                    .get("target_temp_f")
                    .and_then(Value::as_f64)
                {
                    let mode = ex
                        .input_redacted
                        .get("mode")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if mode == "cool" {
                        cool_temps.push(t);
                    } else {
                        heat_temps.push(t);
                    }
                }
                if let Some(h) = ex
                    .input_redacted
                    .get("heat_setpoint_f")
                    .and_then(Value::as_f64)
                {
                    heat_temps.push(h);
                }
                if let Some(c) = ex
                    .input_redacted
                    .get("cool_setpoint_f")
                    .and_then(Value::as_f64)
                {
                    cool_temps.push(c);
                }
            }
        }

        let mut learned: Vec<AiMemoryRecord> = Vec::new();

        // 1. Default Light / Room Affinity + Untouched Exterior Lights
        let mut ranked_lights: Vec<(String, usize)> = light_counts
            .into_iter()
            .filter(|(name, _)| !is_exterior_light_name(name))
            .collect();
        ranked_lights.sort_by_key(|a| std::cmp::Reverse(a.1));

        let never_toggled: Vec<String> = resources
            .iter()
            .filter(|r| {
                matches!(
                    r.kind,
                    ResourceKind::Light | ResourceKind::LightGroup | ResourceKind::Floodlight
                ) && !touched_light_names.contains(&r.name.to_ascii_lowercase())
                    && is_exterior_light_name(&r.name)
            })
            .map(|r| r.name.clone())
            .take(6)
            .collect();

        if !ranked_lights.is_empty() {
            let top_str = ranked_lights
                .iter()
                .take(3)
                .map(|(n, c)| format!("{n} ({c}x)"))
                .collect::<Vec<_>>()
                .join(", ");
            let excl_str = if never_toggled.is_empty() {
                "Do not toggle exterior/porch lights unless explicitly requested.".to_string()
            } else {
                format!(
                    "Rarely/never manually toggled exterior lights (avoid unless explicitly named): {}.",
                    never_toggled.join(", ")
                )
            };
            let content = format!(
                "When user says 'my lights' or 'the lights' without specifying a room, their most frequently manually controlled lights are: {top_str}. {excl_str}"
            );
            let total_evidence: i32 = ranked_lights.iter().take(3).map(|(_, c)| *c as i32).sum();
            let conf = (0.65 + (f64::from(total_evidence).min(20.0) / 60.0)).min(0.95);
            if let Ok(rec) = self
                .store()
                .upsert_ai_memory(UpsertAiMemory {
                    actor_id: Some(actor.actor_id),
                    category: "habit".into(),
                    memory_key: "habit:default_lights".into(),
                    content,
                    confidence: conf,
                    source: "learned_habit".into(),
                    evidence_count: total_evidence,
                })
                .await
            {
                learned.push(rec);
            }
        }

        // 2. Late-Night Lighting Habit
        let mut ranked_night: Vec<(String, usize)> = night_light_counts
            .into_iter()
            .filter(|(name, _)| !is_exterior_light_name(name))
            .collect();
        ranked_night.sort_by_key(|a| std::cmp::Reverse(a.1));
        if let Some((top_room, cnt)) = ranked_night.first()
            && *cnt >= 2
        {
            let content = format!(
                "Between 9 PM and 2 AM, the user most often toggles {top_room} lights ({cnt}x manually)."
            );
            if let Ok(rec) = self
                .store()
                .upsert_ai_memory(UpsertAiMemory {
                    actor_id: Some(actor.actor_id),
                    category: "habit".into(),
                    memory_key: "habit:night_lights".into(),
                    content,
                    confidence: 0.78,
                    source: "learned_habit".into(),
                    evidence_count: *cnt as i32,
                })
                .await
            {
                learned.push(rec);
            }
        }

        // 3. Thermostat Preferred Temperatures
        if !heat_temps.is_empty() || !cool_temps.is_empty() {
            let mut parts = Vec::new();
            if !heat_temps.is_empty() {
                let avg = heat_temps.iter().sum::<f64>() / (heat_temps.len() as f64);
                parts.push(format!("heating around {avg:.0}°F"));
            }
            if !cool_temps.is_empty() {
                let avg = cool_temps.iter().sum::<f64>() / (cool_temps.len() as f64);
                parts.push(format!("cooling around {avg:.0}°F"));
            }
            let content = format!("User typically prefers {}.", parts.join(" and "));
            if let Ok(rec) = self
                .store()
                .upsert_ai_memory(UpsertAiMemory {
                    actor_id: Some(actor.actor_id),
                    category: "habit".into(),
                    memory_key: "habit:thermostat_preference".into(),
                    content,
                    confidence: 0.75,
                    source: "learned_habit".into(),
                    evidence_count: (heat_temps.len() + cool_temps.len()) as i32,
                })
                .await
            {
                learned.push(rec);
            }
        }

        Ok(learned)
    }

    /// Deterministic room, household-member, alias & bulb resolver:
    /// 1. Direct UUIDs
    /// 2. Explicit whole-house intent ("all lights", "every light")
    /// 3. Named Sentinel household member ownership (`assigned_user_ids`) & nicknames ("Kelsie's light" -> `Kels' Lamp`)
    /// 4. Explicit bulb/alias/room name match (individual bulb matches never broaden to the whole room!)
    /// 5. HARD ZERO-GUESS GUARDRAIL: if the user named a specific person, room, or device that matched nothing,
    ///    FAIL CLOSED with empty targets — NEVER fall through to the "my lights" habit!
    /// 6. Personal shorthand ("my light" / "my lights" / "the lights") -> actor's assigned lights first,
    ///    then explicit `ai_memories`, then learned behavioral habit (always skipping exterior/porch).
    pub async fn resolve_light_targets(
        &self,
        actor: &ActorContext,
        query: Option<&str>,
        explicit_ids: &[ResourceId],
    ) -> ResolvedLightSelection {
        let resources = self.store().list_resources().await.unwrap_or_default();
        let light_groups: Vec<Resource> = resources
            .iter()
            .filter(|r| r.kind == ResourceKind::LightGroup)
            .cloned()
            .collect();
        let lights: Vec<Resource> = resources
            .iter()
            .filter(|r| matches!(r.kind, ResourceKind::Light | ResourceKind::Floodlight))
            .cloned()
            .collect();

        // 0. Direct UUIDs supplied by tool call
        if !explicit_ids.is_empty() {
            let set: HashSet<ResourceId> = explicit_ids.iter().copied().collect();
            let matched: Vec<Resource> = resources
                .into_iter()
                .filter(|r| set.contains(&r.id))
                .collect();
            if !matched.is_empty() {
                return ResolvedLightSelection {
                    targets: matched,
                    reason: "Matched requested device ID(s)".into(),
                    used_learned_habit: false,
                };
            }
        }

        let raw_q = query.unwrap_or("").trim().to_ascii_lowercase();

        // Detect whole-house intent ("all lights", "every light", "whole house")
        let wants_all = raw_q.contains("all lights")
            || raw_q.contains("every light")
            || raw_q.contains("whole house")
            || raw_q == "all";
        if wants_all {
            let include_exterior = raw_q.contains("exterior")
                || raw_q.contains("outside")
                || raw_q.contains("porch")
                || raw_q.contains("everything");
            let pool = if !light_groups.is_empty() {
                light_groups.clone()
            } else {
                lights.clone()
            };
            let mut chosen: Vec<Resource> = pool
                .into_iter()
                .filter(|r| include_exterior || !is_exterior_light_name(&r.name))
                .collect();
            let grouped_exts: HashSet<String> = light_groups
                .iter()
                .flat_map(|g| {
                    g.metadata
                        .get("member_light_external_ids")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v.as_str().map(str::to_string))
                })
                .collect();
            for l in &lights {
                if !grouped_exts.contains(&l.external_id)
                    && (include_exterior || !is_exterior_light_name(&l.name))
                    && !chosen.iter().any(|c| c.id == l.id)
                {
                    chosen.push(l.clone());
                }
            }
            return ResolvedLightSelection {
                targets: chosen,
                reason: if include_exterior {
                    "All house lights (including exterior)".into()
                } else {
                    "All interior lights (kept exterior/porch untouched)".into()
                },
                used_learned_habit: false,
            };
        }

        let tokens = extract_light_query_tokens(&raw_q);
        let members = self.list_household_members_internal().await;

        // 1. Named target given (e.g. "Kelsie's light", "Freddy's lamp", "bedroom", "Matt's lamp", "desk")
        if !tokens.is_empty() {
            // 1a. Check ALL Sentinel Household Members (login accounts + child/family/pet profiles + nicknames!)
            let member_candidates: Vec<(String, String, Vec<String>, Option<String>)> = members
                .iter()
                .map(|m| {
                    let mut aliases: Vec<String> = Vec::new();
                    if let Some(ref un) = m.username {
                        let u = un.to_ascii_lowercase();
                        if !u.is_empty() {
                            aliases.push(u);
                        }
                    }
                    for w in split_normalized_words(&m.name) {
                        if !aliases.contains(&w) {
                            aliases.push(w);
                        }
                    }
                    for nick in &m.nicknames {
                        for w in split_normalized_words(nick) {
                            if !aliases.contains(&w) {
                                aliases.push(w);
                            }
                        }
                    }
                    (m.id.clone(), m.name.clone(), aliases, m.room_hint.clone())
                })
                .collect();

            let matched_members: Vec<&(String, String, Vec<String>, Option<String>)> =
                member_candidates
                    .iter()
                    .filter(|(_, _, aliases, _)| {
                        tokens
                            .iter()
                            .any(|tok| aliases.iter().any(|al| word_matches_token(al, tok)))
                    })
                    .collect();

            if matched_members.len() == 1 {
                let (member_id, member_label, member_aliases, room_hint) = matched_members[0];
                let remaining_tokens: Vec<String> = tokens
                    .iter()
                    .filter(|tok| !member_aliases.iter().any(|al| word_matches_token(al, tok)))
                    .cloned()
                    .collect();

                // First: lights explicitly assigned to this Sentinel household member (account or child!)
                let assigned_lights: Vec<Resource> = lights
                    .iter()
                    .chain(light_groups.iter())
                    .filter(|r| {
                        resource_assigned_user_ids(r)
                            .iter()
                            .any(|uid| uid == member_id)
                    })
                    .cloned()
                    .collect();

                if !assigned_lights.is_empty() {
                    let narrowed = if !remaining_tokens.is_empty() {
                        let sub = match_lights_by_tokens(&remaining_tokens, &[], &assigned_lights);
                        if !sub.is_empty() {
                            sub
                        } else {
                            assigned_lights
                        }
                    } else {
                        assigned_lights
                    };
                    return ResolvedLightSelection {
                        targets: narrowed,
                        reason: format!("Assigned to {member_label}"),
                        used_learned_habit: false,
                    };
                }

                // Second: if no explicit assignment yet, match individual bulbs/aliases bearing
                // this member's name, nicknames, or unambiguous >=4-char prefix (e.g. Kels' <-> Kelsie)
                let by_member_name = match_lights_by_tokens(member_aliases, &[], &lights);
                if !by_member_name.is_empty() {
                    return ResolvedLightSelection {
                        targets: by_member_name,
                        reason: format!("Matched {member_label}'s light"),
                        used_learned_habit: false,
                    };
                }

                // Third: if the member has a room_hint (e.g. Freddy -> "Nursery"), check lights in that room
                if let Some(rh) = room_hint {
                    let rh_tokens = split_normalized_words(rh);
                    let by_room_hint = match_lights_by_tokens(&rh_tokens, &light_groups, &lights);
                    if !by_room_hint.is_empty() {
                        return ResolvedLightSelection {
                            targets: by_room_hint,
                            reason: format!("Matched {member_label}'s room ({rh})"),
                            used_learned_habit: false,
                        };
                    }
                }
            }

            // 1b. Direct bulb, custom alias, or room match (individual bulbs take priority over whole rooms!)
            let matched = match_lights_by_tokens(&tokens, &light_groups, &lights);
            if !matched.is_empty() {
                return ResolvedLightSelection {
                    targets: matched,
                    reason: format!("Matched '{}'", tokens.join(" ")),
                    used_learned_habit: false,
                };
            }

            // 1c. HARD DETERMINISTIC ZERO-GUESS GUARDRAIL:
            // The user explicitly named a specific person, room, or device that didn't match anything.
            // NEVER silently fall through to "my lights" / whole-room habit!
            let available: Vec<String> = lights
                .iter()
                .map(|r| r.name.clone())
                .chain(light_groups.iter().map(|r| format!("{} (room)", r.name)))
                .take(12)
                .collect();
            let avail_note = if available.is_empty() {
                "No lights are currently configured.".to_string()
            } else {
                format!(
                    "Available lights: {}. You can also assign lights to family members on any device page or in Lights.",
                    available.join(", ")
                )
            };
            return ResolvedLightSelection {
                targets: Vec::new(),
                reason: format!(
                    "No light matched '{}', so I didn't guess or change anything. {avail_note}",
                    tokens.join(" ")
                ),
                used_learned_habit: false,
            };
        }

        // 2. Ambiguous personal shorthand ("turn off my lamp" / "my lights" / "the lights"):
        // 2a. If the current actor has lights explicitly assigned to them, prefer deterministic ownership!
        let actor_id_str = actor.actor_id.to_string();
        let actor_assigned: Vec<Resource> = lights
            .iter()
            .chain(light_groups.iter())
            .filter(|r| {
                resource_assigned_user_ids(r)
                    .iter()
                    .any(|uid| uid == &actor_id_str)
            })
            .cloned()
            .collect();
        let wants_personal = raw_q.contains("my ") || raw_q.is_empty();
        if wants_personal && !actor_assigned.is_empty() {
            return ResolvedLightSelection {
                targets: actor_assigned,
                reason: format!("Assigned to {}", actor.label),
                used_learned_habit: false,
            };
        }

        // 2a-ii. If the current actor hasn't explicitly assigned lights yet, check individual lights
        // matching their own account/display name or Household Member aliases (e.g. "Matt" -> "Matt's Lamp").
        if wants_personal {
            let mut self_aliases: Vec<String> = split_normalized_words(&actor.label);
            if let Some(me) = members.iter().find(|m| m.id == actor_id_str) {
                if let Some(ref un) = me.username {
                    let u = un.to_ascii_lowercase();
                    if !u.is_empty() && !self_aliases.contains(&u) {
                        self_aliases.push(u);
                    }
                }
                for w in split_normalized_words(&me.name) {
                    if !self_aliases.contains(&w) {
                        self_aliases.push(w);
                    }
                }
                for nick in &me.nicknames {
                    for w in split_normalized_words(nick) {
                        if !self_aliases.contains(&w) {
                            self_aliases.push(w);
                        }
                    }
                }
            }
            if !self_aliases.is_empty() {
                let by_self_name = match_lights_by_tokens(&self_aliases, &[], &lights);
                if !by_self_name.is_empty() {
                    return ResolvedLightSelection {
                        targets: by_self_name,
                        reason: format!("Matched {}'s light", actor.label),
                        used_learned_habit: false,
                    };
                }
            }
        }

        // 2b. Check explicit saved memories ("when I say my lights I mean ...")
        let memories = self
            .store()
            .list_ai_memories(Some(actor.actor_id), 60)
            .await
            .unwrap_or_default();

        for mem in memories
            .iter()
            .filter(|m| m.source == "explicit" || m.category == "alias")
        {
            let mk = mem.memory_key.to_ascii_lowercase();
            let mc = mem.content.to_ascii_lowercase();
            if mk.contains("light") || mc.contains("my lights") || mc.contains("the lights") {
                let matched = match_lights_mentioned_in_text(&mc, &light_groups, &lights);
                if !matched.is_empty() {
                    return ResolvedLightSelection {
                        targets: matched,
                        reason: format!("Applied saved preference ({})", mem.memory_key),
                        used_learned_habit: true,
                    };
                }
            }
        }

        // 2c. Learned behavioral habit from manual command history (ONLY for generic "my lights" / "the lights")
        let execs = self
            .store()
            .list_command_executions(300)
            .await
            .unwrap_or_default();
        let mut counts: HashMap<ResourceId, usize> = HashMap::new();
        for ex in &execs {
            if is_human_command(&ex.actor_label)
                && matches!(
                    ex.command_name.as_str(),
                    "switch.set_state"
                        | "light.set_brightness"
                        | "light.set_color"
                        | "light.set_color_temp"
                )
                && let Some(rid) = ex.resource_id
            {
                *counts.entry(rid).or_insert(0) += 1;
            }
        }
        let mut ranked_interior: Vec<(Resource, usize)> = light_groups
            .iter()
            .chain(lights.iter())
            .filter(|r| !is_exterior_light_name(&r.name))
            .filter_map(|r| counts.get(&r.id).copied().map(|c| (r.clone(), c)))
            .collect();
        ranked_interior.sort_by_key(|a| std::cmp::Reverse(a.1));

        if let Some((top_res, cnt)) = ranked_interior.first() {
            let mut chosen = vec![top_res.clone()];
            let mut covered_ext_ids: HashSet<String> = HashSet::new();
            if let Some(arr) = top_res
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            {
                for v in arr {
                    if let Some(ext) = v.as_str() {
                        covered_ext_ids.insert(ext.to_string());
                    }
                }
            }
            let top_lower = top_res.name.to_ascii_lowercase();
            for l in &lights {
                if l.id == top_res.id || covered_ext_ids.contains(&l.external_id) {
                    continue;
                }
                let room_meta = l
                    .metadata
                    .get("room")
                    .or_else(|| l.metadata.get("group_label"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if (l.name.to_ascii_lowercase().contains(&top_lower)
                    || room_meta.contains(&top_lower))
                    && !is_exterior_light_name(&l.name)
                {
                    chosen.push(l.clone());
                }
            }
            return ResolvedLightSelection {
                targets: chosen,
                reason: format!(
                    "Learned habit: '{}' is your most toggled light ({cnt}x manually; skipped porch/exterior)",
                    top_res.name
                ),
                used_learned_habit: true,
            };
        }

        // If nothing is assigned, no alias is saved, and no history exists, fail cleanly instead of guessing!
        ResolvedLightSelection {
            targets: Vec::new(),
            reason: "Please specify which light or room you want to control, or assign your personal lights to your profile.".into(),
            used_learned_habit: false,
        }
    }
}

pub fn resource_assigned_user_ids(res: &Resource) -> Vec<String> {
    res.metadata
        .get("assigned_user_ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub fn resource_custom_aliases(res: &Resource) -> Vec<String> {
    res.metadata
        .get("custom_aliases")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Normalize possessives (`kelsie's` -> `kelsie`, `kels'` -> `kels`, `matt’s` -> `matt`)
/// and split into lowercase alphanumeric words.
pub fn split_normalized_words(raw: &str) -> Vec<String> {
    let cleaned = raw
        .to_ascii_lowercase()
        .replace('’', "'")
        .replace("'s", " ")
        .replace('\'', " ");
    cleaned
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2)
        .map(str::to_string)
        .collect()
}

pub fn extract_light_query_tokens(raw_q: &str) -> Vec<String> {
    const STOP_WORDS: &[&str] = &[
        "turn",
        "switch",
        "set",
        "dim",
        "brighten",
        "make",
        "toggle",
        "put",
        "shut",
        "kill",
        "on",
        "off",
        "my",
        "the",
        "a",
        "an",
        "to",
        "at",
        "in",
        "of",
        "for",
        "please",
        "now",
        "light",
        "lights",
        "lamp",
        "lamps",
        "bulb",
        "bulbs",
        "room",
        "warm",
        "cool",
        "white",
        "cozy",
        "bright",
        "dark",
        "percent",
        "can",
        "you",
        "could",
        "would",
        "just",
        "is",
        "are",
        "was",
        "were",
        "be",
        "what",
        "which",
        "check",
        "status",
        "currently",
        "still",
        "any",
        "left",
        "did",
        "i",
        "leave",
        "it",
        "all",
        "tell",
        "me",
        "if",
        "whether",
    ];
    split_normalized_words(raw_q)
        .into_iter()
        .filter(|w| !STOP_WORDS.contains(&w.as_str()) && !w.chars().all(|c| c.is_ascii_digit()))
        .collect()
}

/// Deterministic word matching that handles exact matches, substrings of >=3 chars,
/// and unambiguous nickname/stem prefixes of >=4 chars (e.g. `kels` <-> `kelsie`, `matt` <-> `matthew`).
pub fn word_matches_token(candidate_word: &str, query_token: &str) -> bool {
    if candidate_word == query_token {
        return true;
    }
    if query_token.len() >= 3 && candidate_word.contains(query_token) {
        return true;
    }
    if candidate_word.len() >= 4 && query_token.starts_with(candidate_word) {
        return true;
    }
    if query_token.len() >= 4 && candidate_word.starts_with(query_token) {
        return true;
    }
    false
}

fn text_matches_tokens(text: &str, tokens: &[String]) -> bool {
    let words = split_normalized_words(text);
    tokens
        .iter()
        .any(|tok| words.iter().any(|w| word_matches_token(w, tok)))
}

fn match_lights_by_tokens(
    tokens: &[String],
    light_groups: &[Resource],
    lights: &[Resource],
) -> Vec<Resource> {
    let mut matched_groups: Vec<Resource> = Vec::new();
    let mut covered_ext_ids: HashSet<String> = HashSet::new();

    for g in light_groups {
        let alias_hit = resource_custom_aliases(g)
            .iter()
            .any(|a| text_matches_tokens(a, tokens));
        if text_matches_tokens(&g.name, tokens) || alias_hit {
            matched_groups.push(g.clone());
            if let Some(arr) = g
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            {
                for v in arr {
                    if let Some(ext) = v.as_str() {
                        covered_ext_ids.insert(ext.to_string());
                    }
                }
            }
        }
    }

    // Match individual bulbs by name, custom aliases, or room metadata.
    // Note: if a specific individual bulb matched by its OWN name/alias (e.g. "Kels' Lamp"),
    // and NO group matched, we ONLY return the individual bulb — never the whole room!
    let mut matched_direct_bulbs: Vec<Resource> = Vec::new();
    let mut matched_room_bulbs: Vec<Resource> = Vec::new();

    for l in lights {
        let name_hit = text_matches_tokens(&l.name, tokens);
        let alias_hit = resource_custom_aliases(l)
            .iter()
            .any(|a| text_matches_tokens(a, tokens));
        if name_hit || alias_hit {
            if !covered_ext_ids.contains(&l.external_id) || matched_groups.is_empty() {
                matched_direct_bulbs.push(l.clone());
            }
            continue;
        }
        if covered_ext_ids.contains(&l.external_id) {
            continue;
        }
        let room_meta = l
            .metadata
            .get("room")
            .or_else(|| l.metadata.get("group_label"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if !room_meta.is_empty() && text_matches_tokens(room_meta, tokens) {
            matched_room_bulbs.push(l.clone());
        }
    }

    let mut out = matched_groups;
    for l in matched_direct_bulbs.into_iter().chain(matched_room_bulbs) {
        if !out.iter().any(|existing| existing.id == l.id) {
            out.push(l);
        }
    }
    out
}

fn match_lights_mentioned_in_text(
    text_lower: &str,
    light_groups: &[Resource],
    lights: &[Resource],
) -> Vec<Resource> {
    let mut matched: Vec<Resource> = Vec::new();
    let mut covered_ext_ids: HashSet<String> = HashSet::new();

    for g in light_groups {
        let n = g.name.to_ascii_lowercase();
        if n.len() >= 3 && text_lower.contains(&n) {
            matched.push(g.clone());
            if let Some(arr) = g
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            {
                for v in arr {
                    if let Some(ext) = v.as_str() {
                        covered_ext_ids.insert(ext.to_string());
                    }
                }
            }
        }
    }
    for l in lights {
        if covered_ext_ids.contains(&l.external_id) {
            continue;
        }
        let n = l.name.to_ascii_lowercase();
        if n.len() >= 3 && text_lower.contains(&n) {
            matched.push(l.clone());
        }
    }
    matched
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use sentinel_core::{
        AppleHomeMode, Capability, CapabilityKind, IntegrationInstanceId, ResourceHealth,
        ResourceId, ResourceKind, TrustState,
    };
    use serde_json::json;
    use std::collections::BTreeMap;

    fn mock_res(
        kind: ResourceKind,
        name: &str,
        ext_id: &str,
        metadata: BTreeMap<String, Value>,
    ) -> Resource {
        let now = Utc::now();
        Resource {
            id: ResourceId::new(),
            integration_instance_id: IntegrationInstanceId::new(),
            external_id: ext_id.to_string(),
            kind,
            name: name.to_string(),
            manufacturer: None,
            model: None,
            firmware_version: None,
            health: ResourceHealth::Healthy,
            trust_state: TrustState::Authorized,
            apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            ],
            state: json!({}),
            metadata,
            last_seen_at: Some(now),
            created_at: now,
            updated_at: now,
        }
    }

    #[test]
    fn exterior_detection_catches_porch_and_preserves_bedroom() {
        assert!(is_exterior_light_name("Front Porch Light"));
        assert!(is_exterior_light_name("Driveway Floodlight"));
        assert!(is_exterior_light_name("Back Patio Sconce"));
        assert!(!is_exterior_light_name("Bedroom"));
        assert!(!is_exterior_light_name("Living Room Lamp"));
    }

    #[test]
    fn bedroom_match_combines_hue_room_and_lifx_bulb_without_duplicating_members_or_porch() {
        let mut group_meta = BTreeMap::new();
        group_meta.insert("member_light_external_ids".into(), json!(["hue-bulb-1"]));
        let mut lifx_meta = BTreeMap::new();
        lifx_meta.insert("room".into(), json!("Bedroom"));

        let groups = vec![
            mock_res(
                ResourceKind::LightGroup,
                "Bedroom",
                "hue-group-1",
                group_meta,
            ),
            mock_res(
                ResourceKind::LightGroup,
                "Front Porch",
                "hue-group-2",
                BTreeMap::new(),
            ),
        ];
        let lights = vec![
            mock_res(
                ResourceKind::Light,
                "Bedroom Ceiling",
                "hue-bulb-1",
                BTreeMap::new(),
            ),
            mock_res(
                ResourceKind::Light,
                "Nightstand Strip",
                "lifx-d073d5",
                lifx_meta,
            ),
            mock_res(
                ResourceKind::Light,
                "Porch Sconce",
                "hue-bulb-9",
                BTreeMap::new(),
            ),
        ];

        let matched = match_lights_by_tokens(&["bedroom".to_string()], &groups, &lights);
        let names: Vec<&str> = matched.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Bedroom", "Nightstand Strip"]);
    }

    #[test]
    fn kelsie_query_matches_kels_lamp_without_touching_master_room() {
        let mut group_meta = BTreeMap::new();
        group_meta.insert(
            "member_light_external_ids".into(),
            json!(["hue-kels", "hue-matt"]),
        );
        let groups = vec![mock_res(
            ResourceKind::LightGroup,
            "Master",
            "hue-master",
            group_meta,
        )];
        let lights = vec![
            mock_res(
                ResourceKind::Light,
                "Kels' Lamp",
                "hue-kels",
                BTreeMap::new(),
            ),
            mock_res(
                ResourceKind::Light,
                "Matt's lamp",
                "hue-matt",
                BTreeMap::new(),
            ),
        ];

        let tokens = extract_light_query_tokens("Turn off Kelsie's light");
        assert_eq!(tokens, vec!["kelsie"]);
        let matched = match_lights_by_tokens(&tokens, &groups, &lights);
        let names: Vec<&str> = matched.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Kels' Lamp"]);
    }

    #[test]
    fn custom_alias_matches_individual_bulb_and_unknown_name_returns_empty() {
        let mut meta = BTreeMap::new();
        meta.insert("custom_aliases".into(), json!(["Freddy's Nightlight"]));
        let groups = vec![mock_res(
            ResourceKind::LightGroup,
            "Master",
            "hue-master",
            BTreeMap::new(),
        )];
        let lights = vec![
            mock_res(ResourceKind::Light, "Nursery Bulb", "lifx-1", meta),
            mock_res(
                ResourceKind::Light,
                "Matt's lamp",
                "hue-matt",
                BTreeMap::new(),
            ),
        ];

        let hit_tokens = extract_light_query_tokens("turn off Freddy's light");
        let hit = match_lights_by_tokens(&hit_tokens, &groups, &lights);
        assert_eq!(hit.len(), 1);
        assert_eq!(hit[0].name, "Nursery Bulb");

        let miss_tokens = extract_light_query_tokens("turn off Grandpa's light");
        let miss = match_lights_by_tokens(&miss_tokens, &groups, &lights);
        assert!(miss.is_empty());
    }
}
