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
use crate::schema::{ai_chat_messages, ai_chat_sessions, article_notes, camera_event_captions};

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
        })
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
}
