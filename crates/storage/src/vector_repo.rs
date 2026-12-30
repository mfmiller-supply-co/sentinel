//! Native SQLite Vector Knowledge Store (`ai_vector_chunks`) & Rolling Chat Summaries (`ai_chat_summaries`).

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ai_repo::AiChatSessionRecord;
use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{ai_chat_sessions, ai_chat_summaries, ai_vector_chunks};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiVectorChunkRecord {
    pub id: String,
    pub source_kind: String,
    pub source_id: String,
    pub title: String,
    pub section: String,
    pub content: String,
    pub content_hash: String,
    pub embedder_id: String,
    pub embedding_dim: i32,
    #[serde(skip_serializing)]
    pub embedding_blob: Vec<u8>,
    pub metadata: Value,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct UpsertAiVectorChunk {
    pub id: String,
    pub source_kind: String,
    pub source_id: String,
    pub title: String,
    pub section: String,
    pub content: String,
    pub content_hash: String,
    pub embedder_id: String,
    pub embedding_dim: i32,
    pub embedding_blob: Vec<u8>,
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatSummaryRecord {
    pub session_id: String,
    pub summary: String,
    pub summarized_message_count: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorIndexStats {
    pub total_chunks: usize,
    pub by_source: HashMap<String, usize>,
    pub embedders: HashMap<String, usize>,
    pub dominant_embedder: Option<String>,
    pub embedding_dim: i32,
    pub total_vector_bytes: usize,
    pub last_updated_at: Option<DateTime<Utc>>,
}

#[derive(Queryable, Selectable, Insertable, Debug, Clone)]
#[diesel(table_name = ai_vector_chunks)]
struct AiVectorChunkRow {
    id: String,
    source_kind: String,
    source_id: String,
    title: String,
    section: String,
    content: String,
    content_hash: String,
    embedder_id: String,
    embedding_dim: i32,
    embedding_blob: Vec<u8>,
    metadata_json: String,
    updated_at: String,
}

#[derive(Queryable, Selectable, Insertable, Debug, Clone)]
#[diesel(table_name = ai_chat_summaries)]
struct AiChatSummaryRow {
    session_id: String,
    summary: String,
    summarized_message_count: i32,
    updated_at: String,
}

fn parse_ts(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

impl From<AiVectorChunkRow> for AiVectorChunkRecord {
    fn from(r: AiVectorChunkRow) -> Self {
        let metadata = serde_json::from_str(&r.metadata_json)
            .unwrap_or_else(|_| Value::Object(Default::default()));
        Self {
            id: r.id,
            source_kind: r.source_kind,
            source_id: r.source_id,
            title: r.title,
            section: r.section,
            content: r.content,
            content_hash: r.content_hash,
            embedder_id: r.embedder_id,
            embedding_dim: r.embedding_dim,
            embedding_blob: r.embedding_blob,
            metadata,
            updated_at: parse_ts(&r.updated_at),
        }
    }
}

impl From<AiChatSummaryRow> for AiChatSummaryRecord {
    fn from(r: AiChatSummaryRow) -> Self {
        Self {
            session_id: r.session_id,
            summary: r.summary,
            summarized_message_count: r.summarized_message_count,
            updated_at: parse_ts(&r.updated_at),
        }
    }
}

/// L2-normalizes a float vector in-place and packs it as little-endian `f32` bytes.
pub fn pack_f32_embedding(vec: &[f32]) -> Vec<u8> {
    let norm = vec
        .iter()
        .map(|v| (*v as f64) * (*v as f64))
        .sum::<f64>()
        .sqrt();
    let inv = if norm > 1e-12 {
        (1.0 / norm) as f32
    } else {
        1.0
    };
    let mut out = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        out.extend_from_slice(&(v * inv).to_le_bytes());
    }
    out
}

/// Unpacks little-endian `f32` bytes back into a float vector.
pub fn unpack_f32_embedding(bytes: &[u8]) -> Vec<f32> {
    let n = bytes.len() / 4;
    let mut out = Vec::with_capacity(n);
    for &chunk in bytes.as_chunks::<4>().0 {
        out.push(f32::from_le_bytes(chunk));
    }
    out
}

/// Fast cosine similarity between a unit-normalized `query` slice and packed little-endian `f32` bytes.
pub fn cosine_similarity_packed(query_unit: &[f32], packed_unit: &[u8]) -> f32 {
    if query_unit.is_empty() || packed_unit.len() != query_unit.len() * 4 {
        return 0.0;
    }
    let mut dot = 0.0_f32;
    for (&q, &chunk) in query_unit.iter().zip(packed_unit.as_chunks::<4>().0) {
        let v = f32::from_le_bytes(chunk);
        dot += q * v;
    }
    dot.clamp(-1.0, 1.0)
}

impl Store {
    pub async fn list_ai_vector_chunks(
        &self,
        source_kinds: Option<Vec<String>>,
    ) -> StorageResult<Vec<AiVectorChunkRecord>> {
        self.db
            .run(move |conn| {
                let rows: Vec<AiVectorChunkRow> = match source_kinds {
                    Some(kinds) if !kinds.is_empty() => ai_vector_chunks::table
                        .filter(ai_vector_chunks::source_kind.eq_any(kinds))
                        .load(conn)?,
                    _ => ai_vector_chunks::table.load(conn)?,
                };
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn list_ai_vector_chunk_hashes(
        &self,
        source_kind: Option<String>,
    ) -> StorageResult<HashMap<String, (String, String)>> {
        self.db
            .run(move |conn| {
                let rows: Vec<(String, String, String)> = match source_kind {
                    Some(kind) => ai_vector_chunks::table
                        .filter(ai_vector_chunks::source_kind.eq(kind))
                        .select((
                            ai_vector_chunks::id,
                            ai_vector_chunks::content_hash,
                            ai_vector_chunks::embedder_id,
                        ))
                        .load(conn)?,
                    None => ai_vector_chunks::table
                        .select((
                            ai_vector_chunks::id,
                            ai_vector_chunks::content_hash,
                            ai_vector_chunks::embedder_id,
                        ))
                        .load(conn)?,
                };
                Ok(rows
                    .into_iter()
                    .map(|(id, hash, emb)| (id, (hash, emb)))
                    .collect())
            })
            .await
    }

    pub async fn upsert_ai_vector_chunk(&self, input: UpsertAiVectorChunk) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                let now = Utc::now().to_rfc3339();
                let meta_json =
                    serde_json::to_string(&input.metadata).unwrap_or_else(|_| "{}".into());
                let row = AiVectorChunkRow {
                    id: input.id.clone(),
                    source_kind: input.source_kind.clone(),
                    source_id: input.source_id.clone(),
                    title: input.title.clone(),
                    section: input.section.clone(),
                    content: input.content.clone(),
                    content_hash: input.content_hash.clone(),
                    embedder_id: input.embedder_id.clone(),
                    embedding_dim: input.embedding_dim,
                    embedding_blob: input.embedding_blob.clone(),
                    metadata_json: meta_json.clone(),
                    updated_at: now.clone(),
                };
                diesel::insert_into(ai_vector_chunks::table)
                    .values(&row)
                    .on_conflict(ai_vector_chunks::id)
                    .do_update()
                    .set((
                        ai_vector_chunks::source_kind.eq(&input.source_kind),
                        ai_vector_chunks::source_id.eq(&input.source_id),
                        ai_vector_chunks::title.eq(&input.title),
                        ai_vector_chunks::section.eq(&input.section),
                        ai_vector_chunks::content.eq(&input.content),
                        ai_vector_chunks::content_hash.eq(&input.content_hash),
                        ai_vector_chunks::embedder_id.eq(&input.embedder_id),
                        ai_vector_chunks::embedding_dim.eq(input.embedding_dim),
                        ai_vector_chunks::embedding_blob.eq(&input.embedding_blob),
                        ai_vector_chunks::metadata_json.eq(&meta_json),
                        ai_vector_chunks::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn prune_ai_vector_chunks_for_kind(
        &self,
        source_kind: String,
        keep_ids: HashSet<String>,
    ) -> StorageResult<usize> {
        self.db
            .run(move |conn| {
                let existing: Vec<String> = ai_vector_chunks::table
                    .filter(ai_vector_chunks::source_kind.eq(&source_kind))
                    .select(ai_vector_chunks::id)
                    .load(conn)?;
                let stale: Vec<String> = existing
                    .into_iter()
                    .filter(|id| !keep_ids.contains(id))
                    .collect();
                if stale.is_empty() {
                    return Ok(0);
                }
                let deleted = diesel::delete(
                    ai_vector_chunks::table.filter(ai_vector_chunks::id.eq_any(&stale)),
                )
                .execute(conn)?;
                Ok(deleted)
            })
            .await
    }

    pub async fn delete_ai_vector_chunks_by_source(
        &self,
        source_kind: String,
        source_id: String,
    ) -> StorageResult<usize> {
        self.db
            .run(move |conn| {
                let deleted = diesel::delete(
                    ai_vector_chunks::table
                        .filter(ai_vector_chunks::source_kind.eq(&source_kind))
                        .filter(ai_vector_chunks::source_id.eq(&source_id)),
                )
                .execute(conn)?;
                Ok(deleted)
            })
            .await
    }

    pub async fn get_ai_vector_stats(&self) -> StorageResult<VectorIndexStats> {
        self.db
            .run(move |conn| {
                let rows: Vec<(String, String, i32, Vec<u8>, String)> = ai_vector_chunks::table
                    .select((
                        ai_vector_chunks::source_kind,
                        ai_vector_chunks::embedder_id,
                        ai_vector_chunks::embedding_dim,
                        ai_vector_chunks::embedding_blob,
                        ai_vector_chunks::updated_at,
                    ))
                    .load(conn)?;
                let mut by_source: HashMap<String, usize> = HashMap::new();
                let mut embedders: HashMap<String, usize> = HashMap::new();
                let mut total_vector_bytes = 0usize;
                let mut last_updated_at: Option<DateTime<Utc>> = None;
                let mut dim_by_embedder: HashMap<String, i32> = HashMap::new();

                for (kind, emb, dim, blob, upd) in &rows {
                    *by_source.entry(kind.clone()).or_insert(0) += 1;
                    *embedders.entry(emb.clone()).or_insert(0) += 1;
                    dim_by_embedder.entry(emb.clone()).or_insert(*dim);
                    total_vector_bytes += blob.len();
                    let ts = parse_ts(upd);
                    if last_updated_at.is_none_or(|prev| ts > prev) {
                        last_updated_at = Some(ts);
                    }
                }
                let dominant_embedder = embedders
                    .iter()
                    .max_by_key(|(_, c)| *c)
                    .map(|(k, _)| k.clone());
                let embedding_dim = dominant_embedder
                    .as_ref()
                    .and_then(|e| dim_by_embedder.get(e).copied())
                    .unwrap_or(0);

                Ok(VectorIndexStats {
                    total_chunks: rows.len(),
                    by_source,
                    embedders,
                    dominant_embedder,
                    embedding_dim,
                    total_vector_bytes,
                    last_updated_at,
                })
            })
            .await
    }

    pub async fn list_recent_ai_chat_sessions_all(
        &self,
        limit: i64,
    ) -> StorageResult<Vec<AiChatSessionRecord>> {
        let cap = limit.clamp(1, 200);
        self.db
            .run(move |conn| {
                let rows: Vec<(String, String, String, String, String)> = ai_chat_sessions::table
                    .select((
                        ai_chat_sessions::id,
                        ai_chat_sessions::actor_id,
                        ai_chat_sessions::title,
                        ai_chat_sessions::created_at,
                        ai_chat_sessions::updated_at,
                    ))
                    .order(ai_chat_sessions::updated_at.desc())
                    .limit(cap)
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .filter_map(|(id, actor_id_str, title, created_at, updated_at)| {
                        let actor_id = uuid::Uuid::parse_str(&actor_id_str)
                            .ok()
                            .map(sentinel_core::ActorId)?;
                        Some(AiChatSessionRecord {
                            id,
                            actor_id,
                            title,
                            created_at: parse_ts(&created_at),
                            updated_at: parse_ts(&updated_at),
                        })
                    })
                    .collect())
            })
            .await
    }

    pub async fn get_ai_chat_summary(
        &self,
        session_id: String,
    ) -> StorageResult<Option<AiChatSummaryRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<AiChatSummaryRow> = ai_chat_summaries::table
                    .filter(ai_chat_summaries::session_id.eq(&session_id))
                    .first(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn upsert_ai_chat_summary(
        &self,
        session_id: String,
        summary: String,
        summarized_message_count: i32,
    ) -> StorageResult<AiChatSummaryRecord> {
        self.db
            .run(move |conn| {
                let now = Utc::now().to_rfc3339();
                let row = AiChatSummaryRow {
                    session_id: session_id.clone(),
                    summary: summary.clone(),
                    summarized_message_count,
                    updated_at: now.clone(),
                };
                diesel::insert_into(ai_chat_summaries::table)
                    .values(&row)
                    .on_conflict(ai_chat_summaries::session_id)
                    .do_update()
                    .set((
                        ai_chat_summaries::summary.eq(&summary),
                        ai_chat_summaries::summarized_message_count.eq(summarized_message_count),
                        ai_chat_summaries::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                Ok(row.into())
            })
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_normalizes_and_computes_cosine_similarity() {
        let a = pack_f32_embedding(&[3.0, 4.0, 0.0]);
        let b = pack_f32_embedding(&[6.0, 8.0, 0.0]);
        let c = pack_f32_embedding(&[0.0, 0.0, 5.0]);
        let a_vec = unpack_f32_embedding(&a);
        assert!((cosine_similarity_packed(&a_vec, &b) - 1.0).abs() < 1e-5);
        assert!(cosine_similarity_packed(&a_vec, &c).abs() < 1e-5);
    }
}
