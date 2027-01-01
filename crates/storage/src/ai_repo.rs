//! Storage repository for Reader article notes/highlights, AI camera event captions,
//! and Agentic Home Chat sessions & messages.

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use sentinel_core::{ActorId, ResourceId};

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{
    ai_chat_messages, ai_chat_sessions, ai_memories, ai_memory_modules, ai_model_profiles,
    article_notes, camera_event_captions,
};

// ── Public Domain Records ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArticleHighlight {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub color: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArticleNoteRecord {
    pub article_id: String,
    pub note: String,
    pub highlights: Vec<ArticleHighlight>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraEventCaptionRecord {
    pub id: String,
    pub resource_id: ResourceId,
    pub event_id: Option<String>,
    pub timestamp_ms: i64,
    pub detection_type: String,
    pub caption: String,
    pub tags: Vec<String>,
    pub provider: String,
    pub model: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewCameraEventCaption {
    pub resource_id: ResourceId,
    pub event_id: Option<String>,
    pub timestamp_ms: i64,
    pub detection_type: String,
    pub caption: String,
    pub tags: Vec<String>,
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatSessionRecord {
    pub id: String,
    pub actor_id: ActorId,
    pub title: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatMessageRecord {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub tool_calls: Vec<Value>,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatSearchHit {
    pub session_id: String,
    pub session_title: String,
    pub message_id: String,
    pub role: String,
    pub snippet: String,
    pub pinned: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMemoryRecord {
    pub id: String,
    pub actor_id: Option<ActorId>,
    pub category: String,
    pub memory_key: String,
    pub content: String,
    pub confidence: f64,
    pub source: String,
    pub evidence_count: i32,
    pub last_used_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct UpsertAiMemory {
    pub actor_id: Option<ActorId>,
    pub category: String,
    pub memory_key: String,
    pub content: String,
    pub confidence: f64,
    pub source: String,
    pub evidence_count: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiModelProfileRecord {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub chat_model: String,
    pub vision_model: String,
    pub api_key_encrypted: Option<String>,
    pub system_prompt: String,
    pub temperature: f64,
    pub max_tool_rounds: i32,
    pub is_default: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct UpsertAiModelProfile {
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub chat_model: String,
    pub vision_model: String,
    pub api_key_encrypted: Option<String>,
    pub system_prompt: String,
    pub temperature: f64,
    pub max_tool_rounds: i32,
    pub is_default: bool,
}

// ── Diesel Row Structs ───────────────────────────────────────────────────────

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = article_notes)]
struct ArticleNoteRow {
    article_id: String,
    note: String,
    highlights_json: String,
    updated_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = camera_event_captions)]
struct CameraEventCaptionRow {
    id: String,
    resource_id: String,
    event_id: Option<String>,
    timestamp_ms: i64,
    detection_type: String,
    caption: String,
    tags_json: String,
    provider: String,
    model: String,
    created_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_chat_sessions)]
struct AiChatSessionRow {
    id: String,
    actor_id: String,
    title: String,
    created_at: String,
    updated_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_chat_messages)]
struct AiChatMessageRow {
    id: String,
    session_id: String,
    role: String,
    content: String,
    tool_calls_json: String,
    created_at: String,
    pinned: i32,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_memories)]
struct AiMemoryRow {
    id: String,
    actor_id: Option<String>,
    category: String,
    memory_key: String,
    content: String,
    confidence: f64,
    source: String,
    evidence_count: i32,
    last_used_at: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_model_profiles)]
struct AiModelProfileRow {
    id: String,
    name: String,
    provider: String,
    base_url: String,
    chat_model: String,
    vision_model: String,
    api_key_encrypted: Option<String>,
    system_prompt: String,
    temperature: f64,
    max_tool_rounds: i32,
    is_default: i32,
    created_at: String,
    updated_at: String,
}

fn parse_dt(raw: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(raw)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

impl From<ArticleNoteRow> for ArticleNoteRecord {
    fn from(r: ArticleNoteRow) -> Self {
        Self {
            article_id: r.article_id,
            note: r.note,
            highlights: serde_json::from_str(&r.highlights_json).unwrap_or_default(),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

impl From<CameraEventCaptionRow> for CameraEventCaptionRecord {
    fn from(r: CameraEventCaptionRow) -> Self {
        Self {
            id: r.id,
            resource_id: r.resource_id.parse().unwrap_or_else(|_| ResourceId::new()),
            event_id: r.event_id,
            timestamp_ms: r.timestamp_ms,
            detection_type: r.detection_type,
            caption: r.caption,
            tags: serde_json::from_str(&r.tags_json).unwrap_or_default(),
            provider: r.provider,
            model: r.model,
            created_at: parse_dt(&r.created_at),
        }
    }
}

impl From<AiChatSessionRow> for AiChatSessionRecord {
    fn from(r: AiChatSessionRow) -> Self {
        Self {
            id: r.id,
            actor_id: r.actor_id.parse().unwrap_or_else(|_| ActorId(Uuid::nil())),
            title: r.title,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

impl From<AiChatMessageRow> for AiChatMessageRecord {
    fn from(r: AiChatMessageRow) -> Self {
        Self {
            id: r.id,
            session_id: r.session_id,
            role: r.role,
            content: r.content,
            tool_calls: serde_json::from_str(&r.tool_calls_json).unwrap_or_default(),
            created_at: parse_dt(&r.created_at),
            pinned: r.pinned != 0,
        }
    }
}

impl From<AiMemoryRow> for AiMemoryRecord {
    fn from(r: AiMemoryRow) -> Self {
        Self {
            id: r.id,
            actor_id: r.actor_id.and_then(|s| s.parse().ok()),
            category: r.category,
            memory_key: r.memory_key,
            content: r.content,
            confidence: r.confidence,
            source: r.source,
            evidence_count: r.evidence_count,
            last_used_at: r.last_used_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

impl From<AiModelProfileRow> for AiModelProfileRecord {
    fn from(r: AiModelProfileRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            provider: r.provider,
            base_url: r.base_url,
            chat_model: r.chat_model,
            vision_model: r.vision_model,
            api_key_encrypted: r.api_key_encrypted,
            system_prompt: r.system_prompt,
            temperature: r.temperature,
            max_tool_rounds: r.max_tool_rounds,
            is_default: r.is_default != 0,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMemoryModuleRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    /// `"builtin_live"` | `"custom"` | `"markdown_file"`
    pub kind: String,
    /// `"always"` | `"auto"` | `"schedule"` | `"manual"`
    pub activation_mode: String,
    pub trigger_keywords: Vec<String>,
    pub schedule_window: Option<String>,
    pub source_path: Option<String>,
    pub content: String,
    pub token_estimate: i32,
    pub enabled: bool,
    pub priority: i32,
    pub last_synced_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct UpsertAiMemoryModule {
    pub id: Option<String>,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub kind: String,
    pub activation_mode: String,
    pub trigger_keywords: Vec<String>,
    pub schedule_window: Option<String>,
    pub source_path: Option<String>,
    pub content: String,
    pub enabled: bool,
    pub priority: i32,
    pub last_synced_at: Option<DateTime<Utc>>,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_memory_modules)]
struct AiMemoryModuleRow {
    id: String,
    slug: String,
    name: String,
    description: String,
    icon: String,
    kind: String,
    activation_mode: String,
    trigger_keywords: String,
    schedule_window: Option<String>,
    source_path: Option<String>,
    content: String,
    token_estimate: i32,
    enabled: i32,
    priority: i32,
    last_synced_at: Option<String>,
    created_at: String,
    updated_at: String,
}

fn estimate_tokens(text: &str) -> i32 {
    let chars = text.trim().chars().count();
    if chars == 0 {
        0
    } else {
        chars.div_ceil(4).min(i32::MAX as usize) as i32
    }
}

impl From<AiMemoryModuleRow> for AiMemoryModuleRecord {
    fn from(r: AiMemoryModuleRow) -> Self {
        let trigger_keywords = r
            .trigger_keywords
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        Self {
            id: r.id,
            slug: r.slug,
            name: r.name,
            description: r.description,
            icon: r.icon,
            kind: r.kind,
            activation_mode: r.activation_mode,
            trigger_keywords,
            schedule_window: r.schedule_window.filter(|s| !s.trim().is_empty()),
            source_path: r.source_path.filter(|s| !s.trim().is_empty()),
            content: r.content,
            token_estimate: r.token_estimate,
            enabled: r.enabled != 0,
            priority: r.priority,
            last_synced_at: r.last_synced_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

// ── Store Methods ────────────────────────────────────────────────────────────

impl Store {
    pub async fn get_article_note(
        &self,
        article_id: String,
    ) -> StorageResult<Option<ArticleNoteRecord>> {
        self.db
            .run(move |conn| {
                let row = article_notes::table
                    .filter(article_notes::article_id.eq(&article_id))
                    .select(ArticleNoteRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(ArticleNoteRecord::from))
            })
            .await
    }

    pub async fn upsert_article_note(
        &self,
        article_id: String,
        note: String,
        highlights: Vec<ArticleHighlight>,
    ) -> StorageResult<ArticleNoteRecord> {
        let now = Utc::now();
        let updated_at_str = now.to_rfc3339();
        let highlights_json =
            serde_json::to_string(&highlights).unwrap_or_else(|_| "[]".to_string());
        let row = ArticleNoteRow {
            article_id: article_id.clone(),
            note: note.clone(),
            highlights_json: highlights_json.clone(),
            updated_at: updated_at_str.clone(),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(article_notes::table)
                    .values(&row)
                    .on_conflict(article_notes::article_id)
                    .do_update()
                    .set((
                        article_notes::note.eq(&row.note),
                        article_notes::highlights_json.eq(&row.highlights_json),
                        article_notes::updated_at.eq(&row.updated_at),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(ArticleNoteRecord {
            article_id,
            note,
            highlights,
            updated_at: now,
        })
    }

    pub async fn save_camera_event_caption(
        &self,
        input: NewCameraEventCaption,
    ) -> StorageResult<CameraEventCaptionRecord> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let tags_json = serde_json::to_string(&input.tags).unwrap_or_else(|_| "[]".to_string());
        let row = CameraEventCaptionRow {
            id: id.clone(),
            resource_id: input.resource_id.to_string(),
            event_id: input.event_id.clone(),
            timestamp_ms: input.timestamp_ms,
            detection_type: input.detection_type.clone(),
            caption: input.caption.clone(),
            tags_json,
            provider: input.provider.clone(),
            model: input.model.clone(),
            created_at: now.to_rfc3339(),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(camera_event_captions::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(CameraEventCaptionRecord {
            id,
            resource_id: input.resource_id,
            event_id: input.event_id,
            timestamp_ms: input.timestamp_ms,
            detection_type: input.detection_type,
            caption: input.caption,
            tags: input.tags,
            provider: input.provider,
            model: input.model,
            created_at: now,
        })
    }

    pub async fn list_camera_event_captions(
        &self,
        resource_id: Option<ResourceId>,
        since_ms: Option<i64>,
        query: Option<String>,
        limit: i64,
    ) -> StorageResult<Vec<CameraEventCaptionRecord>> {
        let cap = limit.clamp(1, 200);
        let res_str = resource_id.map(|r| r.to_string());
        let q_tokens: Vec<String> = query
            .unwrap_or_default()
            .to_ascii_lowercase()
            .split_whitespace()
            .map(str::trim)
            .filter(|t| t.len() >= 2)
            .map(str::to_string)
            .collect();

        self.db
            .run(move |conn| {
                let mut stmt = camera_event_captions::table.into_boxed();
                if let Some(ref rid) = res_str {
                    stmt = stmt.filter(camera_event_captions::resource_id.eq(rid));
                }
                if let Some(since) = since_ms {
                    stmt = stmt.filter(camera_event_captions::timestamp_ms.ge(since));
                }
                // Fetch a slightly wider set when filtering by multi-token natural language query
                let fetch_limit = if q_tokens.is_empty() {
                    cap
                } else {
                    (cap * 5).min(500)
                };
                let rows: Vec<CameraEventCaptionRow> = stmt
                    .order(camera_event_captions::timestamp_ms.desc())
                    .limit(fetch_limit)
                    .select(CameraEventCaptionRow::as_select())
                    .load(conn)?;

                let mut items: Vec<CameraEventCaptionRecord> = rows
                    .into_iter()
                    .map(CameraEventCaptionRecord::from)
                    .collect();

                if !q_tokens.is_empty() {
                    let mut scored: Vec<(usize, CameraEventCaptionRecord)> = items
                        .into_iter()
                        .filter_map(|item| {
                            let haystack = format!(
                                "{} {} {}",
                                item.caption.to_ascii_lowercase(),
                                item.detection_type.to_ascii_lowercase(),
                                item.tags.join(" ").to_ascii_lowercase()
                            );
                            let hits = q_tokens
                                .iter()
                                .filter(|tok| haystack.contains(tok.as_str()))
                                .count();
                            if hits > 0 { Some((hits, item)) } else { None }
                        })
                        .collect();
                    scored.sort_by(|a, b| {
                        b.0.cmp(&a.0)
                            .then_with(|| b.1.timestamp_ms.cmp(&a.1.timestamp_ms))
                    });
                    items = scored
                        .into_iter()
                        .take(cap as usize)
                        .map(|(_, item)| item)
                        .collect();
                }

                Ok(items)
            })
            .await
    }

    pub async fn create_ai_chat_session(
        &self,
        actor_id: ActorId,
        title: String,
    ) -> StorageResult<AiChatSessionRecord> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let row = AiChatSessionRow {
            id: id.clone(),
            actor_id: actor_id.to_string(),
            title: title.clone(),
            created_at: now_str.clone(),
            updated_at: now_str,
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_chat_sessions::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiChatSessionRecord {
            id,
            actor_id,
            title,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn list_ai_chat_sessions(
        &self,
        actor_id: ActorId,
        limit: i64,
    ) -> StorageResult<Vec<AiChatSessionRecord>> {
        let actor_str = actor_id.to_string();
        let cap = limit.clamp(1, 100);
        self.db
            .run(move |conn| {
                let rows: Vec<AiChatSessionRow> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .order(ai_chat_sessions::updated_at.desc())
                    .limit(cap)
                    .select(AiChatSessionRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiChatSessionRecord::from).collect())
            })
            .await
    }

    pub async fn get_ai_chat_session(
        &self,
        session_id: String,
    ) -> StorageResult<Option<AiChatSessionRecord>> {
        self.db
            .run(move |conn| {
                let row = ai_chat_sessions::table
                    .filter(ai_chat_sessions::id.eq(&session_id))
                    .select(AiChatSessionRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiChatSessionRecord::from))
            })
            .await
    }

    pub async fn update_ai_chat_session_title(
        &self,
        session_id: String,
        title: String,
    ) -> StorageResult<()> {
        let updated_at = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                diesel::update(
                    ai_chat_sessions::table.filter(ai_chat_sessions::id.eq(&session_id)),
                )
                .set((
                    ai_chat_sessions::title.eq(&title),
                    ai_chat_sessions::updated_at.eq(&updated_at),
                ))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_ai_chat_session(
        &self,
        actor_id: ActorId,
        session_id: String,
    ) -> StorageResult<bool> {
        let actor_str = actor_id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(
                    ai_chat_messages::table.filter(ai_chat_messages::session_id.eq(&session_id)),
                )
                .execute(conn)?;
                let deleted = diesel::delete(
                    ai_chat_sessions::table
                        .filter(ai_chat_sessions::id.eq(&session_id))
                        .filter(ai_chat_sessions::actor_id.eq(&actor_str)),
                )
                .execute(conn)?;
                Ok(deleted > 0)
            })
            .await
    }

    pub async fn append_ai_chat_message(
        &self,
        session_id: String,
        role: String,
        content: String,
        tool_calls: Vec<Value>,
    ) -> StorageResult<AiChatMessageRecord> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let tool_calls_json =
            serde_json::to_string(&tool_calls).unwrap_or_else(|_| "[]".to_string());
        let row = AiChatMessageRow {
            id: id.clone(),
            session_id: session_id.clone(),
            role: role.clone(),
            content: content.clone(),
            tool_calls_json,
            created_at: now_str.clone(),
            pinned: 0,
        };
        let sid_touch = session_id.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_chat_messages::table)
                    .values(&row)
                    .execute(conn)?;
                diesel::update(ai_chat_sessions::table.filter(ai_chat_sessions::id.eq(&sid_touch)))
                    .set(ai_chat_sessions::updated_at.eq(&now_str))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiChatMessageRecord {
            id,
            session_id,
            role,
            content,
            tool_calls,
            created_at: now,
            pinned: false,
        })
    }

    pub async fn set_ai_chat_message_pinned(
        &self,
        actor_id: ActorId,
        message_id: &str,
        pinned: bool,
    ) -> StorageResult<Option<AiChatMessageRecord>> {
        let mid = message_id.to_string();
        let actor_str = actor_id.to_string();
        let pin_val = i32::from(pinned);
        self.db
            .run(move |conn| {
                let Some(row): Option<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::id.eq(&mid))
                    .select(AiChatMessageRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let owned: Option<String> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::id.eq(&row.session_id))
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .select(ai_chat_sessions::id)
                    .first(conn)
                    .optional()?;
                if owned.is_none() {
                    return Ok(None);
                }
                diesel::update(ai_chat_messages::table.filter(ai_chat_messages::id.eq(&mid)))
                    .set(ai_chat_messages::pinned.eq(pin_val))
                    .execute(conn)?;
                let mut rec = AiChatMessageRecord::from(row);
                rec.pinned = pinned;
                Ok(Some(rec))
            })
            .await
    }

    pub async fn list_pinned_ai_chat_messages(
        &self,
        actor_id: ActorId,
        limit: i64,
    ) -> StorageResult<Vec<AiChatSearchHit>> {
        let actor_str = actor_id.to_string();
        let cap = limit.clamp(1, 80);
        self.db
            .run(move |conn| {
                let sessions: Vec<AiChatSessionRow> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .select(AiChatSessionRow::as_select())
                    .load(conn)?;
                let title_map: std::collections::HashMap<String, String> =
                    sessions.into_iter().map(|s| (s.id, s.title)).collect();
                if title_map.is_empty() {
                    return Ok(Vec::new());
                }
                let sids: Vec<String> = title_map.keys().cloned().collect();
                let rows: Vec<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::session_id.eq_any(&sids))
                    .filter(ai_chat_messages::pinned.ne(0))
                    .order(ai_chat_messages::created_at.desc())
                    .limit(cap)
                    .select(AiChatMessageRow::as_select())
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let snippet: String = r.content.chars().take(180).collect();
                        let session_title = title_map
                            .get(&r.session_id)
                            .cloned()
                            .unwrap_or_else(|| "Chat".into());
                        AiChatSearchHit {
                            session_id: r.session_id,
                            session_title,
                            message_id: r.id,
                            role: r.role,
                            snippet,
                            pinned: r.pinned != 0,
                            created_at: parse_dt(&r.created_at),
                        }
                    })
                    .collect())
            })
            .await
    }

    pub async fn search_ai_chat_messages(
        &self,
        actor_id: ActorId,
        query: &str,
        limit: i64,
    ) -> StorageResult<Vec<AiChatSearchHit>> {
        let actor_str = actor_id.to_string();
        let q = query.trim().to_ascii_lowercase();
        let cap = limit.clamp(1, 40);
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let like_pattern = format!("%{}%", q.replace('%', "\\%").replace('_', "\\_"));
        self.db
            .run(move |conn| {
                let sessions: Vec<AiChatSessionRow> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .select(AiChatSessionRow::as_select())
                    .load(conn)?;
                let title_map: std::collections::HashMap<String, String> =
                    sessions.into_iter().map(|s| (s.id, s.title)).collect();
                if title_map.is_empty() {
                    return Ok(Vec::new());
                }
                let sids: Vec<String> = title_map.keys().cloned().collect();
                let rows: Vec<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::session_id.eq_any(&sids))
                    .filter(ai_chat_messages::content.like(&like_pattern))
                    .order(ai_chat_messages::created_at.desc())
                    .limit(cap)
                    .select(AiChatMessageRow::as_select())
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let lower = r.content.to_ascii_lowercase();
                        let snippet = if let Some(pos) = lower.find(&q) {
                            let start = r
                                .content
                                .char_indices()
                                .rev()
                                .find(|(i, _)| *i <= pos.saturating_sub(45))
                                .map(|(i, _)| i)
                                .unwrap_or(0);
                            let mut s: String = r.content[start..].chars().take(160).collect();
                            if start > 0 {
                                s = format!("…{s}");
                            }
                            s
                        } else {
                            r.content.chars().take(160).collect()
                        };
                        let session_title = title_map
                            .get(&r.session_id)
                            .cloned()
                            .unwrap_or_else(|| "Chat".into());
                        AiChatSearchHit {
                            session_id: r.session_id,
                            session_title,
                            message_id: r.id,
                            role: r.role,
                            snippet,
                            pinned: r.pinned != 0,
                            created_at: parse_dt(&r.created_at),
                        }
                    })
                    .collect())
            })
            .await
    }

    /// Deletes the target message and all messages created at or after it inside an
    /// actor-owned session so Edit & Re-run can branch cleanly in-place.
    pub async fn truncate_ai_chat_session_from_message(
        &self,
        actor_id: ActorId,
        session_id: &str,
        message_id: &str,
    ) -> StorageResult<Option<usize>> {
        let actor_str = actor_id.to_string();
        let sid = session_id.to_string();
        let mid = message_id.to_string();
        self.db
            .run(move |conn| {
                let owned: Option<String> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::id.eq(&sid))
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .select(ai_chat_sessions::id)
                    .first(conn)
                    .optional()?;
                if owned.is_none() {
                    return Ok(None);
                }
                let Some(target): Option<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::id.eq(&mid))
                    .filter(ai_chat_messages::session_id.eq(&sid))
                    .select(AiChatMessageRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let deleted = diesel::delete(
                    ai_chat_messages::table
                        .filter(ai_chat_messages::session_id.eq(&sid))
                        .filter(ai_chat_messages::created_at.ge(&target.created_at)),
                )
                .execute(conn)?;
                Ok(Some(deleted))
            })
            .await
    }

    /// Forks an actor-owned session at `message_id` (inclusive), copying all messages
    /// up to that point into a brand-new conversation so the user can explore tangents
    /// without altering the original thread.
    pub async fn fork_ai_chat_session_from_message(
        &self,
        actor_id: ActorId,
        session_id: &str,
        message_id: &str,
    ) -> StorageResult<Option<AiChatSessionRecord>> {
        let actor_str = actor_id.to_string();
        let sid = session_id.to_string();
        let mid = message_id.to_string();
        self.db
            .run(move |conn| {
                let Some(src_session): Option<AiChatSessionRow> = ai_chat_sessions::table
                    .filter(ai_chat_sessions::id.eq(&sid))
                    .filter(ai_chat_sessions::actor_id.eq(&actor_str))
                    .select(AiChatSessionRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let Some(target): Option<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::id.eq(&mid))
                    .filter(ai_chat_messages::session_id.eq(&sid))
                    .select(AiChatMessageRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };

                let to_copy: Vec<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::session_id.eq(&sid))
                    .filter(ai_chat_messages::created_at.le(&target.created_at))
                    .order(ai_chat_messages::created_at.asc())
                    .select(AiChatMessageRow::as_select())
                    .load(conn)?;

                let now = Utc::now();
                let now_str = now.to_rfc3339();
                let new_sid = Uuid::new_v4().to_string();
                let base_title = src_session.title.trim_end_matches(" (Fork)");
                let new_title: String = format!("{base_title} (Fork)").chars().take(64).collect();
                let new_session_row = AiChatSessionRow {
                    id: new_sid.clone(),
                    actor_id: actor_str.clone(),
                    title: new_title.clone(),
                    created_at: now_str.clone(),
                    updated_at: now_str,
                };
                diesel::insert_into(ai_chat_sessions::table)
                    .values(&new_session_row)
                    .execute(conn)?;

                for m in to_copy {
                    let cloned = AiChatMessageRow {
                        id: Uuid::new_v4().to_string(),
                        session_id: new_sid.clone(),
                        role: m.role,
                        content: m.content,
                        tool_calls_json: m.tool_calls_json,
                        created_at: m.created_at,
                        pinned: m.pinned,
                    };
                    diesel::insert_into(ai_chat_messages::table)
                        .values(&cloned)
                        .execute(conn)?;
                }

                Ok(Some(AiChatSessionRecord {
                    id: new_sid,
                    actor_id,
                    title: new_title,
                    created_at: now,
                    updated_at: now,
                }))
            })
            .await
    }

    pub async fn list_ai_chat_messages(
        &self,
        session_id: String,
        limit: i64,
    ) -> StorageResult<Vec<AiChatMessageRecord>> {
        let cap = limit.clamp(1, 200);
        self.db
            .run(move |conn| {
                let rows: Vec<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::session_id.eq(&session_id))
                    .order(ai_chat_messages::created_at.asc())
                    .limit(cap)
                    .select(AiChatMessageRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiChatMessageRecord::from).collect())
            })
            .await
    }

    pub async fn get_ai_chat_message(
        &self,
        message_id: &str,
    ) -> StorageResult<Option<AiChatMessageRecord>> {
        let mid = message_id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiChatMessageRow> = ai_chat_messages::table
                    .filter(ai_chat_messages::id.eq(&mid))
                    .select(AiChatMessageRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiChatMessageRecord::from))
            })
            .await
    }

    pub async fn update_ai_chat_message_tool_calls(
        &self,
        message_id: &str,
        tool_calls: &[Value],
    ) -> StorageResult<bool> {
        let mid = message_id.to_string();
        let tool_calls_json =
            serde_json::to_string(tool_calls).unwrap_or_else(|_| "[]".to_string());
        self.db
            .run(move |conn| {
                let updated =
                    diesel::update(ai_chat_messages::table.filter(ai_chat_messages::id.eq(&mid)))
                        .set(ai_chat_messages::tool_calls_json.eq(tool_calls_json))
                        .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    // ── Persistent Adaptive Household Memory ─────────────────────────────────

    pub async fn list_ai_memories(
        &self,
        actor_id: Option<ActorId>,
        limit: i64,
    ) -> StorageResult<Vec<AiMemoryRecord>> {
        let cap = limit.clamp(1, 200);
        let actor_str = actor_id.map(|a| a.to_string());
        self.db
            .run(move |conn| {
                let mut stmt = ai_memories::table.into_boxed();
                if let Some(ref aid) = actor_str {
                    stmt = stmt.filter(
                        ai_memories::actor_id
                            .is_null()
                            .or(ai_memories::actor_id.eq(aid)),
                    );
                }
                let rows: Vec<AiMemoryRow> = stmt
                    .order((
                        ai_memories::confidence.desc(),
                        ai_memories::updated_at.desc(),
                    ))
                    .limit(cap)
                    .select(AiMemoryRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiMemoryRecord::from).collect())
            })
            .await
    }

    pub async fn upsert_ai_memory(&self, input: UpsertAiMemory) -> StorageResult<AiMemoryRecord> {
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let actor_str = input.actor_id.map(|a| a.to_string());
        let key_norm = input.memory_key.trim().to_ascii_lowercase();
        let category = if input.category.trim().is_empty() {
            "preference".to_string()
        } else {
            input.category.trim().to_ascii_lowercase()
        };
        let content = input.content.trim().to_string();
        let confidence = input.confidence.clamp(0.1, 1.0);
        let source = input.source.trim().to_string();
        let evidence = input.evidence_count.max(1);

        self.db
            .run(move |conn| {
                // Check for an existing memory with the same (actor_id, memory_key)
                let existing: Option<AiMemoryRow> = match actor_str.as_deref() {
                    Some(aid) => ai_memories::table
                        .filter(ai_memories::actor_id.eq(aid))
                        .filter(ai_memories::memory_key.eq(&key_norm))
                        .select(AiMemoryRow::as_select())
                        .first(conn)
                        .optional()?,
                    None => ai_memories::table
                        .filter(ai_memories::actor_id.is_null())
                        .filter(ai_memories::memory_key.eq(&key_norm))
                        .select(AiMemoryRow::as_select())
                        .first(conn)
                        .optional()?,
                };

                if let Some(prev) = existing {
                    // Never overwrite an explicit user rule with an automatic learned habit
                    if prev.source == "explicit" && source == "learned_habit" {
                        return Ok(AiMemoryRecord::from(prev));
                    }
                    let next_evidence = if source == "learned_habit" {
                        evidence
                    } else {
                        prev.evidence_count.saturating_add(1)
                    };
                    let next_conf = confidence.max(prev.confidence);
                    diesel::update(ai_memories::table.filter(ai_memories::id.eq(&prev.id)))
                        .set((
                            ai_memories::category.eq(&category),
                            ai_memories::content.eq(&content),
                            ai_memories::confidence.eq(next_conf),
                            ai_memories::source.eq(&source),
                            ai_memories::evidence_count.eq(next_evidence),
                            ai_memories::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;
                    let updated = ai_memories::table
                        .filter(ai_memories::id.eq(&prev.id))
                        .select(AiMemoryRow::as_select())
                        .first(conn)?;
                    return Ok(AiMemoryRecord::from(updated));
                }

                let id = Uuid::new_v4().to_string();
                let row = AiMemoryRow {
                    id: id.clone(),
                    actor_id: actor_str,
                    category,
                    memory_key: key_norm,
                    content,
                    confidence,
                    source,
                    evidence_count: evidence,
                    last_used_at: None,
                    created_at: now_str.clone(),
                    updated_at: now_str,
                };
                diesel::insert_into(ai_memories::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(AiMemoryRecord::from(row))
            })
            .await
    }

    pub async fn delete_ai_memory(&self, id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n = diesel::delete(ai_memories::table.filter(ai_memories::id.eq(&id)))
                    .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn delete_ai_memory_by_key(
        &self,
        actor_id: Option<ActorId>,
        key_or_id: String,
    ) -> StorageResult<bool> {
        let actor_str = actor_id.map(|a| a.to_string());
        let norm = key_or_id.trim().to_ascii_lowercase();
        self.db
            .run(move |conn| {
                let by_id =
                    diesel::delete(ai_memories::table.filter(ai_memories::id.eq(&key_or_id)))
                        .execute(conn)?;
                if by_id > 0 {
                    return Ok(true);
                }
                let by_key = match actor_str.as_deref() {
                    Some(aid) => diesel::delete(
                        ai_memories::table
                            .filter(ai_memories::memory_key.eq(&norm))
                            .filter(
                                ai_memories::actor_id
                                    .is_null()
                                    .or(ai_memories::actor_id.eq(aid)),
                            ),
                    )
                    .execute(conn)?,
                    None => {
                        diesel::delete(ai_memories::table.filter(ai_memories::memory_key.eq(&norm)))
                            .execute(conn)?
                    }
                };
                Ok(by_key > 0)
            })
            .await
    }

    // ── Upgradeable AI Model Profiles ────────────────────────────────────────

    pub async fn list_ai_model_profiles(&self) -> StorageResult<Vec<AiModelProfileRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<AiModelProfileRow> = ai_model_profiles::table
                    .order((
                        ai_model_profiles::is_default.desc(),
                        ai_model_profiles::updated_at.desc(),
                    ))
                    .select(AiModelProfileRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiModelProfileRecord::from).collect())
            })
            .await
    }

    pub async fn get_ai_model_profile(
        &self,
        id: String,
    ) -> StorageResult<Option<AiModelProfileRecord>> {
        self.db
            .run(move |conn| {
                let row = ai_model_profiles::table
                    .filter(ai_model_profiles::id.eq(&id))
                    .select(AiModelProfileRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiModelProfileRecord::from))
            })
            .await
    }

    pub async fn upsert_ai_model_profile(
        &self,
        input: UpsertAiModelProfile,
    ) -> StorageResult<AiModelProfileRecord> {
        let now = Utc::now().to_rfc3339();
        let id = input
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let is_def = i32::from(input.is_default);
        let temp = input.temperature.clamp(0.0, 2.0);
        let max_rounds = input.max_tool_rounds.clamp(1, 12);

        self.db
            .run(move |conn| {
                if is_def != 0 {
                    diesel::update(ai_model_profiles::table)
                        .set(ai_model_profiles::is_default.eq(0))
                        .execute(conn)?;
                }
                let existing: Option<AiModelProfileRow> = ai_model_profiles::table
                    .filter(ai_model_profiles::id.eq(&id))
                    .select(AiModelProfileRow::as_select())
                    .first(conn)
                    .optional()?;

                if let Some(prev) = existing {
                    let key_enc = input.api_key_encrypted.or(prev.api_key_encrypted);
                    diesel::update(ai_model_profiles::table.filter(ai_model_profiles::id.eq(&id)))
                        .set((
                            ai_model_profiles::name.eq(&input.name),
                            ai_model_profiles::provider.eq(&input.provider),
                            ai_model_profiles::base_url.eq(&input.base_url),
                            ai_model_profiles::chat_model.eq(&input.chat_model),
                            ai_model_profiles::vision_model.eq(&input.vision_model),
                            ai_model_profiles::api_key_encrypted.eq(&key_enc),
                            ai_model_profiles::system_prompt.eq(&input.system_prompt),
                            ai_model_profiles::temperature.eq(temp),
                            ai_model_profiles::max_tool_rounds.eq(max_rounds),
                            ai_model_profiles::is_default.eq(is_def),
                            ai_model_profiles::updated_at.eq(&now),
                        ))
                        .execute(conn)?;
                    let updated = ai_model_profiles::table
                        .filter(ai_model_profiles::id.eq(&id))
                        .select(AiModelProfileRow::as_select())
                        .first(conn)?;
                    return Ok(AiModelProfileRecord::from(updated));
                }

                let row = AiModelProfileRow {
                    id: id.clone(),
                    name: input.name,
                    provider: input.provider,
                    base_url: input.base_url,
                    chat_model: input.chat_model,
                    vision_model: input.vision_model,
                    api_key_encrypted: input.api_key_encrypted,
                    system_prompt: input.system_prompt,
                    temperature: temp,
                    max_tool_rounds: max_rounds,
                    is_default: is_def,
                    created_at: now.clone(),
                    updated_at: now,
                };
                diesel::insert_into(ai_model_profiles::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(AiModelProfileRecord::from(row))
            })
            .await
    }

    pub async fn set_default_ai_model_profile(
        &self,
        id: String,
    ) -> StorageResult<Option<AiModelProfileRecord>> {
        self.db
            .run(move |conn| {
                let exists: Option<AiModelProfileRow> = ai_model_profiles::table
                    .filter(ai_model_profiles::id.eq(&id))
                    .select(AiModelProfileRow::as_select())
                    .first(conn)
                    .optional()?;
                if exists.is_none() {
                    return Ok(None);
                }
                diesel::update(ai_model_profiles::table)
                    .set(ai_model_profiles::is_default.eq(0))
                    .execute(conn)?;
                diesel::update(ai_model_profiles::table.filter(ai_model_profiles::id.eq(&id)))
                    .set(ai_model_profiles::is_default.eq(1))
                    .execute(conn)?;
                let updated = ai_model_profiles::table
                    .filter(ai_model_profiles::id.eq(&id))
                    .select(AiModelProfileRow::as_select())
                    .first(conn)?;
                Ok(Some(AiModelProfileRecord::from(updated)))
            })
            .await
    }

    pub async fn delete_ai_model_profile(&self, id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n =
                    diesel::delete(ai_model_profiles::table.filter(ai_model_profiles::id.eq(&id)))
                        .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    // ── Sentinel Memory Modules ("Brain Cartridges") ─────────────────────────

    pub async fn list_ai_memory_modules(&self) -> StorageResult<Vec<AiMemoryModuleRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<AiMemoryModuleRow> = ai_memory_modules::table
                    .order((
                        ai_memory_modules::priority.desc(),
                        ai_memory_modules::name.asc(),
                    ))
                    .select(AiMemoryModuleRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiMemoryModuleRecord::from).collect())
            })
            .await
    }

    pub async fn get_ai_memory_module(
        &self,
        id_or_slug: String,
    ) -> StorageResult<Option<AiMemoryModuleRecord>> {
        self.db
            .run(move |conn| {
                let row = ai_memory_modules::table
                    .filter(
                        ai_memory_modules::id
                            .eq(&id_or_slug)
                            .or(ai_memory_modules::slug.eq(&id_or_slug)),
                    )
                    .select(AiMemoryModuleRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiMemoryModuleRecord::from))
            })
            .await
    }

    pub async fn upsert_ai_memory_module(
        &self,
        input: UpsertAiMemoryModule,
    ) -> StorageResult<AiMemoryModuleRecord> {
        let now = Utc::now().to_rfc3339();
        let slug = input.slug.trim().to_ascii_lowercase();
        let keywords_csv = input
            .trigger_keywords
            .iter()
            .map(|k| k.trim().to_ascii_lowercase())
            .filter(|k| !k.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let token_est = estimate_tokens(&input.content);
        let enabled_i = i32::from(input.enabled);
        let priority = input.priority.clamp(0, 100);
        let synced_str = input.last_synced_at.map(|dt| dt.to_rfc3339());
        let target_id = input.id.filter(|s| !s.trim().is_empty());

        self.db
            .run(move |conn| {
                let existing: Option<AiMemoryModuleRow> = if let Some(ref tid) = target_id {
                    ai_memory_modules::table
                        .filter(ai_memory_modules::id.eq(tid))
                        .select(AiMemoryModuleRow::as_select())
                        .first(conn)
                        .optional()?
                } else {
                    ai_memory_modules::table
                        .filter(ai_memory_modules::slug.eq(&slug))
                        .select(AiMemoryModuleRow::as_select())
                        .first(conn)
                        .optional()?
                };

                if let Some(prev) = existing {
                    let final_synced = synced_str.or(prev.last_synced_at);
                    diesel::update(
                        ai_memory_modules::table.filter(ai_memory_modules::id.eq(&prev.id)),
                    )
                    .set((
                        ai_memory_modules::slug.eq(&slug),
                        ai_memory_modules::name.eq(&input.name),
                        ai_memory_modules::description.eq(&input.description),
                        ai_memory_modules::icon.eq(&input.icon),
                        ai_memory_modules::kind.eq(&input.kind),
                        ai_memory_modules::activation_mode.eq(&input.activation_mode),
                        ai_memory_modules::trigger_keywords.eq(&keywords_csv),
                        ai_memory_modules::schedule_window.eq(&input.schedule_window),
                        ai_memory_modules::source_path.eq(&input.source_path),
                        ai_memory_modules::content.eq(&input.content),
                        ai_memory_modules::token_estimate.eq(token_est),
                        ai_memory_modules::enabled.eq(enabled_i),
                        ai_memory_modules::priority.eq(priority),
                        ai_memory_modules::last_synced_at.eq(&final_synced),
                        ai_memory_modules::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                    let updated = ai_memory_modules::table
                        .filter(ai_memory_modules::id.eq(&prev.id))
                        .select(AiMemoryModuleRow::as_select())
                        .first(conn)?;
                    return Ok(AiMemoryModuleRecord::from(updated));
                }

                let id = target_id.unwrap_or_else(|| Uuid::new_v4().to_string());
                let row = AiMemoryModuleRow {
                    id: id.clone(),
                    slug,
                    name: input.name,
                    description: input.description,
                    icon: input.icon,
                    kind: input.kind,
                    activation_mode: input.activation_mode,
                    trigger_keywords: keywords_csv,
                    schedule_window: input.schedule_window,
                    source_path: input.source_path,
                    content: input.content,
                    token_estimate: token_est,
                    enabled: enabled_i,
                    priority,
                    last_synced_at: synced_str,
                    created_at: now.clone(),
                    updated_at: now,
                };
                diesel::insert_into(ai_memory_modules::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(AiMemoryModuleRecord::from(row))
            })
            .await
    }

    pub async fn set_ai_memory_module_enabled(
        &self,
        id: String,
        enabled: bool,
    ) -> StorageResult<Option<AiMemoryModuleRecord>> {
        let now = Utc::now().to_rfc3339();
        let enabled_i = i32::from(enabled);
        self.db
            .run(move |conn| {
                let updated_n =
                    diesel::update(ai_memory_modules::table.filter(ai_memory_modules::id.eq(&id)))
                        .set((
                            ai_memory_modules::enabled.eq(enabled_i),
                            ai_memory_modules::updated_at.eq(&now),
                        ))
                        .execute(conn)?;
                if updated_n == 0 {
                    return Ok(None);
                }
                let row = ai_memory_modules::table
                    .filter(ai_memory_modules::id.eq(&id))
                    .select(AiMemoryModuleRow::as_select())
                    .first(conn)?;
                Ok(Some(AiMemoryModuleRecord::from(row)))
            })
            .await
    }

    pub async fn update_ai_memory_module_content(
        &self,
        id: String,
        content: String,
        synced_at: DateTime<Utc>,
    ) -> StorageResult<Option<AiMemoryModuleRecord>> {
        let now = Utc::now().to_rfc3339();
        let synced_str = synced_at.to_rfc3339();
        let token_est = estimate_tokens(&content);
        self.db
            .run(move |conn| {
                let n =
                    diesel::update(ai_memory_modules::table.filter(ai_memory_modules::id.eq(&id)))
                        .set((
                            ai_memory_modules::content.eq(&content),
                            ai_memory_modules::token_estimate.eq(token_est),
                            ai_memory_modules::last_synced_at.eq(Some(&synced_str)),
                            ai_memory_modules::updated_at.eq(&now),
                        ))
                        .execute(conn)?;
                if n == 0 {
                    return Ok(None);
                }
                let row = ai_memory_modules::table
                    .filter(ai_memory_modules::id.eq(&id))
                    .select(AiMemoryModuleRow::as_select())
                    .first(conn)?;
                Ok(Some(AiMemoryModuleRecord::from(row)))
            })
            .await
    }

    pub async fn delete_ai_memory_module(&self, id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n =
                    diesel::delete(ai_memory_modules::table.filter(ai_memory_modules::id.eq(&id)))
                        .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }
}
