//! Derived SQLite WAL index (`diesel::r2d2`) for `memory_nodes`, `memory_edges`,
//! `memory_fts` (FTS5), `memory_recall_log`, and `maintenance_runs`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use diesel::connection::SimpleConnection;
use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, CustomizeConnection, Pool};
use diesel::sql_types::{BigInt, Binary, Double, Integer, Nullable, Text};
use diesel::sqlite::SqliteConnection;
use tokio::sync::Semaphore;

use crate::embed::{EmbeddingBundle, decode_f32_le, encode_f32_le};
use crate::types::{
    EdgeRelation, GraphNode, MaintenanceRunRecord, MemoryBankError, MemoryBankResult, MemoryEdge,
    MemoryKind, MemoryNote, MemoryNoteSummary, MemoryStatus, NoteLink, TrustTier, scope_allows,
    truncate_chars,
};

#[derive(Debug, Clone)]
struct SqliteCustomizer {
    busy_timeout_ms: u64,
}

impl CustomizeConnection<SqliteConnection, diesel::r2d2::Error> for SqliteCustomizer {
    fn on_acquire(&self, conn: &mut SqliteConnection) -> Result<(), diesel::r2d2::Error> {
        conn.batch_execute(&format!(
            "PRAGMA busy_timeout = {};
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;",
            self.busy_timeout_ms
        ))
        .map_err(diesel::r2d2::Error::QueryError)
    }
}

/// Thread-safe SQLite WAL connection pool for the Memory Bank derived index.
#[derive(Clone)]
pub struct MemoryStore {
    pool: Pool<ConnectionManager<SqliteConnection>>,
    blocking_permits: Arc<Semaphore>,
    db_path: PathBuf,
}

/// Stored row representation of `memory_nodes` including vector blobs.
#[derive(Debug, Clone)]
pub struct StoredNodeRow {
    pub id: String,
    pub rel_path: String,
    pub title: String,
    pub kind: MemoryKind,
    pub status: MemoryStatus,
    pub trust_tier: TrustTier,
    pub salience: f64,
    pub confidence: f64,
    pub access_count: i64,
    pub pinned: bool,
    pub authoritative: bool,
    pub scope: String,
    pub tags: Vec<String>,
    pub entities: Vec<String>,
    pub routes: Vec<String>,
    pub pointer_uri: Option<String>,
    pub superseded_by: Option<String>,
    pub archive_reason: Option<String>,
    pub archived_at: Option<String>,
    pub body: String,
    pub content_hash: String,
    pub embedder_id: String,
    pub embedding_dim: usize,
    pub embedding_vec: Option<Vec<f32>>,
    pub local_embedding_vec: Vec<f32>,
    pub token_estimate: usize,
    pub last_accessed_at: Option<String>,
    pub last_decayed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl StoredNodeRow {
    /// Converts to a [`MemoryNote`] (without custom `extra` YAML keys; caller loads file if needed).
    #[must_use]
    pub fn to_memory_note(&self, links: Vec<NoteLink>) -> MemoryNote {
        MemoryNote {
            id: self.id.clone(),
            rel_path: self.rel_path.clone(),
            title: self.title.clone(),
            kind: self.kind,
            status: self.status,
            trust_tier: self.trust_tier,
            salience: self.salience,
            confidence: self.confidence,
            access_count: self.access_count,
            pinned: self.pinned,
            authoritative: self.authoritative,
            scope: self.scope.clone(),
            tags: self.tags.clone(),
            entities: self.entities.clone(),
            routes: self.routes.clone(),
            pointer_uri: self.pointer_uri.clone(),
            superseded_by: self.superseded_by.clone(),
            archive_reason: self.archive_reason.clone(),
            archived_at: self.archived_at.clone(),
            last_accessed_at: self.last_accessed_at.clone(),
            last_decayed_at: self.last_decayed_at.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            links,
            body: self.body.clone(),
            extra: BTreeMap::new(),
        }
    }

    /// Converts to a compact [`MemoryNoteSummary`].
    #[must_use]
    pub fn to_summary(&self) -> MemoryNoteSummary {
        MemoryNoteSummary {
            id: self.id.clone(),
            rel_path: self.rel_path.clone(),
            title: self.title.clone(),
            kind: self.kind,
            status: self.status,
            trust_tier: self.trust_tier,
            salience: self.salience,
            confidence: self.confidence,
            access_count: self.access_count,
            pinned: self.pinned,
            authoritative: self.authoritative,
            scope: self.scope.clone(),
            tags: self.tags.clone(),
            entities: self.entities.clone(),
            routes: self.routes.clone(),
            pointer_uri: self.pointer_uri.clone(),
            superseded_by: self.superseded_by.clone(),
            archive_reason: self.archive_reason.clone(),
            archived_at: self.archived_at.clone(),
            last_accessed_at: self.last_accessed_at.clone(),
            updated_at: self.updated_at.clone(),
            body_preview: truncate_chars(&self.body, 220),
        }
    }

    /// Converts to a [`GraphNode`].
    #[must_use]
    pub fn to_graph_node(&self) -> GraphNode {
        GraphNode {
            id: self.id.clone(),
            title: self.title.clone(),
            kind: self.kind,
            status: self.status,
            trust_tier: self.trust_tier,
            salience: self.salience,
            pinned: self.pinned,
            authoritative: self.authoritative,
            scope: self.scope.clone(),
            pointer_uri: self.pointer_uri.clone(),
            rel_path: self.rel_path.clone(),
        }
    }
}

/// Recall log entry read back for sleep-cycle strengthening.
#[derive(Debug, Clone)]
pub struct RecallLogRow {
    pub id: String,
    pub recalled_ids: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, QueryableByName)]
struct RawNodeRow {
    #[diesel(sql_type = Text)]
    id: String,
    #[diesel(sql_type = Text)]
    rel_path: String,
    #[diesel(sql_type = Text)]
    title: String,
    #[diesel(sql_type = Text)]
    kind: String,
    #[diesel(sql_type = Text)]
    status: String,
    #[diesel(sql_type = Text)]
    trust_tier: String,
    #[diesel(sql_type = Double)]
    salience: f64,
    #[diesel(sql_type = Double)]
    confidence: f64,
    #[diesel(sql_type = BigInt)]
    access_count: i64,
    #[diesel(sql_type = Integer)]
    pinned: i32,
    #[diesel(sql_type = Integer)]
    authoritative: i32,
    #[diesel(sql_type = Text)]
    scope: String,
    #[diesel(sql_type = Text)]
    tags_json: String,
    #[diesel(sql_type = Text)]
    entities_json: String,
    #[diesel(sql_type = Text)]
    routes_json: String,
    #[diesel(sql_type = Nullable<Text>)]
    pointer_uri: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    superseded_by: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    archive_reason: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    archived_at: Option<String>,
    #[diesel(sql_type = Text)]
    body: String,
    #[diesel(sql_type = Text)]
    content_hash: String,
    #[diesel(sql_type = Text)]
    embedder_id: String,
    #[diesel(sql_type = Integer)]
    embedding_dim: i32,
    #[diesel(sql_type = Nullable<Binary>)]
    embedding_blob: Option<Vec<u8>>,
    #[diesel(sql_type = Binary)]
    local_embedding_blob: Vec<u8>,
    #[diesel(sql_type = Integer)]
    token_estimate: i32,
    #[diesel(sql_type = Nullable<Text>)]
    last_accessed_at: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    last_decayed_at: Option<String>,
    #[diesel(sql_type = Text)]
    created_at: String,
    #[diesel(sql_type = Text)]
    updated_at: String,
}

impl RawNodeRow {
    fn into_stored(self) -> MemoryBankResult<StoredNodeRow> {
        let kind: MemoryKind = self.kind.parse()?;
        let status: MemoryStatus = self.status.parse()?;
        let trust_tier: TrustTier = self.trust_tier.parse()?;
        let tags: Vec<String> = serde_json::from_str(&self.tags_json).unwrap_or_default();
        let entities: Vec<String> = serde_json::from_str(&self.entities_json).unwrap_or_default();
        let routes: Vec<String> = serde_json::from_str(&self.routes_json).unwrap_or_default();
        Ok(StoredNodeRow {
            id: self.id,
            rel_path: self.rel_path,
            title: self.title,
            kind,
            status,
            trust_tier,
            salience: self.salience,
            confidence: self.confidence,
            access_count: self.access_count,
            pinned: self.pinned != 0,
            authoritative: self.authoritative != 0,
            scope: self.scope,
            tags,
            entities,
            routes,
            pointer_uri: self.pointer_uri,
            superseded_by: self.superseded_by,
            archive_reason: self.archive_reason,
            archived_at: self.archived_at,
            body: self.body,
            content_hash: self.content_hash,
            embedder_id: self.embedder_id,
            embedding_dim: self.embedding_dim.max(0) as usize,
            embedding_vec: self.embedding_blob.as_deref().map(decode_f32_le),
            local_embedding_vec: decode_f32_le(&self.local_embedding_blob),
            token_estimate: self.token_estimate.max(0) as usize,
            last_accessed_at: self.last_accessed_at,
            last_decayed_at: self.last_decayed_at,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

#[derive(Debug, QueryableByName)]
struct RawEdgeRow {
    #[diesel(sql_type = Text)]
    id: String,
    #[diesel(sql_type = Text)]
    source_id: String,
    #[diesel(sql_type = Text)]
    target_id: String,
    #[diesel(sql_type = Text)]
    relation: String,
    #[diesel(sql_type = Double)]
    weight: f64,
    #[diesel(sql_type = BigInt)]
    evidence_count: i64,
    #[diesel(sql_type = Text)]
    provenance: String,
    #[diesel(sql_type = Text)]
    updated_at: String,
}

impl RawEdgeRow {
    fn into_edge(self) -> MemoryBankResult<MemoryEdge> {
        let relation: EdgeRelation = self.relation.parse()?;
        Ok(MemoryEdge {
            id: self.id,
            source_id: self.source_id,
            target_id: self.target_id,
            relation,
            weight: self.weight,
            evidence_count: self.evidence_count,
            provenance: self.provenance,
            updated_at: self.updated_at,
        })
    }
}

#[derive(Debug, QueryableByName)]
struct RawFtsScore {
    #[diesel(sql_type = Text)]
    node_id: String,
    #[diesel(sql_type = Double)]
    rank: f64,
}

#[derive(Debug, QueryableByName)]
struct RawMaintenanceRow {
    #[diesel(sql_type = Text)]
    id: String,
    #[diesel(sql_type = Text)]
    run_date: String,
    #[diesel(sql_type = Text)]
    trigger_source: String,
    #[diesel(sql_type = Integer)]
    reviewed_count: i32,
    #[diesel(sql_type = Integer)]
    strengthened_count: i32,
    #[diesel(sql_type = Integer)]
    decayed_count: i32,
    #[diesel(sql_type = Integer)]
    archived_count: i32,
    #[diesel(sql_type = Integer)]
    edges_reinforced: i32,
    #[diesel(sql_type = Text)]
    digest_rel_path: String,
    #[diesel(sql_type = Text)]
    summary_markdown: String,
    #[diesel(sql_type = Text)]
    archived_ids_json: String,
    #[diesel(sql_type = Text)]
    created_at: String,
}

#[derive(Debug, QueryableByName)]
struct RawRecallRow {
    #[diesel(sql_type = Text)]
    id: String,
    #[diesel(sql_type = Text)]
    recalled_ids_json: String,
    #[diesel(sql_type = Text)]
    created_at: String,
}

#[derive(Debug, QueryableByName)]
struct TextVal {
    #[diesel(sql_type = Text)]
    val: String,
}

#[derive(Debug, QueryableByName)]
struct IntVal {
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

const NODE_SELECT_COLS: &str = "id, rel_path, title, kind, status, trust_tier, salience, confidence, \
    access_count, pinned, authoritative, scope, tags_json, entities_json, routes_json, \
    pointer_uri, superseded_by, archive_reason, archived_at, body, content_hash, embedder_id, \
    embedding_dim, embedding_blob, local_embedding_blob, token_estimate, last_accessed_at, \
    last_decayed_at, created_at, updated_at";

impl MemoryStore {
    /// Opens or creates the SQLite WAL index at `db_path` and initializes all schema tables.
    pub fn open(db_path: &Path, max_pool_size: u32) -> MemoryBankResult<Self> {
        if db_path != Path::new(":memory:")
            && let Some(parent) = db_path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
        let url = db_path.to_string_lossy().to_string();
        let pool_size = if db_path == Path::new(":memory:") {
            1
        } else {
            max_pool_size.max(1)
        };
        let manager = ConnectionManager::<SqliteConnection>::new(url);
        let pool = Pool::builder()
            .max_size(pool_size)
            .min_idle(Some(1))
            .connection_timeout(Duration::from_secs(10))
            .connection_customizer(Box::new(SqliteCustomizer {
                busy_timeout_ms: 5000,
            }))
            .build(manager)
            .map_err(|e| MemoryBankError::Database(e.to_string()))?;

        let store = Self {
            pool,
            blocking_permits: Arc::new(Semaphore::new(pool_size as usize)),
            db_path: db_path.to_path_buf(),
        };
        store.ensure_schema_sync()?;
        Ok(store)
    }

    /// Returns the underlying SQLite file path.
    #[must_use]
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Executes a synchronous Diesel closure on Tokio's blocking pool under a bounded semaphore.
    pub async fn run<F, T>(&self, f: F) -> MemoryBankResult<T>
    where
        F: FnOnce(&mut SqliteConnection) -> MemoryBankResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let _permit = self
            .blocking_permits
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| MemoryBankError::Database(e.to_string()))?;
        let pool = self.pool.clone();
        tokio::task::spawn_blocking(move || {
            let mut conn = pool
                .get()
                .map_err(|e| MemoryBankError::Database(e.to_string()))?;
            f(&mut conn)
        })
        .await
        .map_err(|e| MemoryBankError::Join(e.to_string()))?
    }

    fn ensure_schema_sync(&self) -> MemoryBankResult<()> {
        let mut conn = self
            .pool
            .get()
            .map_err(|e| MemoryBankError::Database(e.to_string()))?;
        conn.batch_execute(
            "CREATE TABLE IF NOT EXISTS schema_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS memory_nodes (
                id TEXT PRIMARY KEY,
                rel_path TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                trust_tier TEXT NOT NULL,
                salience REAL NOT NULL DEFAULT 0.65,
                confidence REAL NOT NULL DEFAULT 0.80,
                access_count INTEGER NOT NULL DEFAULT 0,
                pinned INTEGER NOT NULL DEFAULT 0,
                authoritative INTEGER NOT NULL DEFAULT 0,
                scope TEXT NOT NULL DEFAULT 'household',
                tags_json TEXT NOT NULL DEFAULT '[]',
                entities_json TEXT NOT NULL DEFAULT '[]',
                routes_json TEXT NOT NULL DEFAULT '[]',
                pointer_uri TEXT,
                superseded_by TEXT,
                archive_reason TEXT,
                archived_at TEXT,
                body TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                embedder_id TEXT NOT NULL,
                embedding_dim INTEGER NOT NULL,
                embedding_blob BLOB,
                local_embedding_blob BLOB NOT NULL,
                token_estimate INTEGER NOT NULL DEFAULT 0,
                last_accessed_at TEXT,
                last_decayed_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_memory_nodes_status ON memory_nodes(status);
            CREATE INDEX IF NOT EXISTS idx_memory_nodes_kind_status ON memory_nodes(kind, status);
            CREATE INDEX IF NOT EXISTS idx_memory_nodes_pointer ON memory_nodes(pointer_uri);

            CREATE TABLE IF NOT EXISTS memory_edges (
                id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
                target_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
                relation TEXT NOT NULL,
                weight REAL NOT NULL DEFAULT 1.0,
                evidence_count INTEGER NOT NULL DEFAULT 1,
                provenance TEXT NOT NULL DEFAULT 'explicit',
                updated_at TEXT NOT NULL,
                UNIQUE(source_id, target_id, relation)
            );

            CREATE INDEX IF NOT EXISTS idx_memory_edges_src ON memory_edges(source_id);
            CREATE INDEX IF NOT EXISTS idx_memory_edges_tgt ON memory_edges(target_id);

            CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
                node_id UNINDEXED,
                title,
                tags,
                entities,
                body,
                tokenize='porter unicode61'
            );

            CREATE TABLE IF NOT EXISTS memory_recall_log (
                id TEXT PRIMARY KEY,
                query TEXT NOT NULL,
                route TEXT,
                entity_id TEXT,
                recalled_ids_json TEXT NOT NULL,
                pointer_uris_json TEXT NOT NULL,
                token_budget INTEGER NOT NULL,
                tokens_used INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS maintenance_runs (
                id TEXT PRIMARY KEY,
                run_date TEXT NOT NULL,
                trigger_source TEXT NOT NULL,
                reviewed_count INTEGER NOT NULL,
                strengthened_count INTEGER NOT NULL,
                decayed_count INTEGER NOT NULL,
                archived_count INTEGER NOT NULL,
                edges_reinforced INTEGER NOT NULL,
                digest_rel_path TEXT NOT NULL,
                summary_markdown TEXT NOT NULL,
                archived_ids_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('version', '1');",
        )?;
        Ok(())
    }
}

/// Estimates token count using the canonical `chars / 4` approximation.
#[must_use]
pub fn estimate_tokens(text: &str) -> usize {
    (text.chars().count() / 4).max(1)
}

/// Builds a safe FTS5 prefix MATCH expression from arbitrary query text.
#[must_use]
pub fn build_fts5_match_query(raw: &str) -> Option<String> {
    let mut terms = Vec::new();
    for token in raw.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let cleaned = token.trim().replace('"', "");
        if cleaned.len() < 2 {
            continue;
        }
        terms.push(format!("\"{cleaned}\"*"));
        if terms.len() >= 8 {
            break;
        }
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

/// Synchronously upserts a node row and updates its `memory_fts` entry cleanly.
pub fn upsert_node_sync(
    conn: &mut SqliteConnection,
    note: &MemoryNote,
    content_hash: &str,
    embed: &EmbeddingBundle,
) -> MemoryBankResult<()> {
    let tags_json = serde_json::to_string(&note.tags)?;
    let entities_json = serde_json::to_string(&note.entities)?;
    let routes_json = serde_json::to_string(&note.routes)?;
    let remote_blob = embed.remote_vec.as_deref().map(encode_f32_le);
    let local_blob = encode_f32_le(&embed.local_vec);
    let token_est = estimate_tokens(&format!("{} {}", note.title, note.body)) as i32;
    let pinned_int = i32::from(note.pinned);
    let auth_int = i32::from(note.authoritative);

    // If another row previously occupied `rel_path` with a different `id`, remove that stale row
    // so `rel_path UNIQUE` constraint never blocks external renames.
    diesel::sql_query("DELETE FROM memory_nodes WHERE rel_path = ?1 AND id != ?2")
        .bind::<Text, _>(&note.rel_path)
        .bind::<Text, _>(&note.id)
        .execute(conn)?;

    diesel::sql_query(
        "INSERT INTO memory_nodes (
            id, rel_path, title, kind, status, trust_tier, salience, confidence,
            access_count, pinned, authoritative, scope, tags_json, entities_json, routes_json,
            pointer_uri, superseded_by, archive_reason, archived_at, body, content_hash,
            embedder_id, embedding_dim, embedding_blob, local_embedding_blob, token_estimate,
            last_accessed_at, last_decayed_at, created_at, updated_at
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18, ?19, ?20, ?21,
            ?22, ?23, ?24, ?25, ?26,
            ?27, ?28, ?29, ?30
        )
        ON CONFLICT(id) DO UPDATE SET
            rel_path = excluded.rel_path,
            title = excluded.title,
            kind = excluded.kind,
            status = excluded.status,
            trust_tier = excluded.trust_tier,
            salience = excluded.salience,
            confidence = excluded.confidence,
            access_count = excluded.access_count,
            pinned = excluded.pinned,
            authoritative = excluded.authoritative,
            scope = excluded.scope,
            tags_json = excluded.tags_json,
            entities_json = excluded.entities_json,
            routes_json = excluded.routes_json,
            pointer_uri = excluded.pointer_uri,
            superseded_by = excluded.superseded_by,
            archive_reason = excluded.archive_reason,
            archived_at = excluded.archived_at,
            body = excluded.body,
            content_hash = excluded.content_hash,
            embedder_id = excluded.embedder_id,
            embedding_dim = excluded.embedding_dim,
            embedding_blob = excluded.embedding_blob,
            local_embedding_blob = excluded.local_embedding_blob,
            token_estimate = excluded.token_estimate,
            last_accessed_at = excluded.last_accessed_at,
            last_decayed_at = excluded.last_decayed_at,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at",
    )
    .bind::<Text, _>(&note.id)
    .bind::<Text, _>(&note.rel_path)
    .bind::<Text, _>(&note.title)
    .bind::<Text, _>(note.kind.as_str())
    .bind::<Text, _>(note.status.as_str())
    .bind::<Text, _>(note.trust_tier.as_str())
    .bind::<Double, _>(note.salience)
    .bind::<Double, _>(note.confidence)
    .bind::<BigInt, _>(note.access_count)
    .bind::<Integer, _>(pinned_int)
    .bind::<Integer, _>(auth_int)
    .bind::<Text, _>(&note.scope)
    .bind::<Text, _>(&tags_json)
    .bind::<Text, _>(&entities_json)
    .bind::<Text, _>(&routes_json)
    .bind::<Nullable<Text>, _>(&note.pointer_uri)
    .bind::<Nullable<Text>, _>(&note.superseded_by)
    .bind::<Nullable<Text>, _>(&note.archive_reason)
    .bind::<Nullable<Text>, _>(&note.archived_at)
    .bind::<Text, _>(&note.body)
    .bind::<Text, _>(content_hash)
    .bind::<Text, _>(&embed.embedder_id)
    .bind::<Integer, _>(embed.embedding_dim as i32)
    .bind::<Nullable<Binary>, _>(&remote_blob)
    .bind::<Binary, _>(&local_blob)
    .bind::<Integer, _>(token_est)
    .bind::<Nullable<Text>, _>(&note.last_accessed_at)
    .bind::<Nullable<Text>, _>(&note.last_decayed_at)
    .bind::<Text, _>(&note.created_at)
    .bind::<Text, _>(&note.updated_at)
    .execute(conn)?;

    sync_fts_for_node_sync(conn, note)?;
    Ok(())
}

/// Explicitly synchronizes `memory_fts` for `note`: deletes any existing FTS row and
/// re-inserts ONLY when `status IN ('active', 'pinned')`.
pub fn sync_fts_for_node_sync(
    conn: &mut SqliteConnection,
    note: &MemoryNote,
) -> MemoryBankResult<()> {
    diesel::sql_query("DELETE FROM memory_fts WHERE node_id = ?1")
        .bind::<Text, _>(&note.id)
        .execute(conn)?;

    if note.status.is_active_for_recall() {
        let tags_str = note.tags.join(" ");
        let entities_str = note.entities.join(" ");
        diesel::sql_query(
            "INSERT INTO memory_fts (node_id, title, tags, entities, body) VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .bind::<Text, _>(&note.id)
        .bind::<Text, _>(&note.title)
        .bind::<Text, _>(&tags_str)
        .bind::<Text, _>(&entities_str)
        .bind::<Text, _>(&note.body)
        .execute(conn)?;
    }
    Ok(())
}

/// Removes a node from `memory_fts` and `memory_nodes` (cascading `memory_edges`).
pub fn delete_node_sync(conn: &mut SqliteConnection, node_id: &str) -> MemoryBankResult<()> {
    diesel::sql_query("DELETE FROM memory_fts WHERE node_id = ?1")
        .bind::<Text, _>(node_id)
        .execute(conn)?;
    diesel::sql_query("DELETE FROM memory_nodes WHERE id = ?1")
        .bind::<Text, _>(node_id)
        .execute(conn)?;
    Ok(())
}

/// Replaces `provenance = 'explicit'` outgoing edges for `source_id` (only for existing targets).
pub fn replace_explicit_edges_sync(
    conn: &mut SqliteConnection,
    source_id: &str,
    links: &[NoteLink],
    updated_at: &str,
) -> MemoryBankResult<usize> {
    diesel::sql_query("DELETE FROM memory_edges WHERE source_id = ?1 AND provenance = 'explicit'")
        .bind::<Text, _>(source_id)
        .execute(conn)?;

    let mut added = 0usize;
    for link in links {
        if link.target.trim().is_empty() || link.target == source_id {
            continue;
        }
        let target_exists =
            diesel::sql_query("SELECT COUNT(*) AS cnt FROM memory_nodes WHERE id = ?1")
                .bind::<Text, _>(&link.target)
                .get_result::<IntVal>(conn)
                .map(|r| r.cnt > 0)
                .unwrap_or(false);
        if !target_exists {
            continue;
        }
        upsert_edge_sync(
            conn,
            source_id,
            &link.target,
            link.rel,
            link.weight.clamp(0.1, 5.0),
            "explicit",
            updated_at,
        )?;
        added += 1;
    }
    Ok(added)
}

/// Inserts or reinforces a directed weighted edge between two existing nodes.
pub fn upsert_edge_sync(
    conn: &mut SqliteConnection,
    source_id: &str,
    target_id: &str,
    relation: EdgeRelation,
    weight: f64,
    provenance: &str,
    updated_at: &str,
) -> MemoryBankResult<()> {
    if source_id == target_id {
        return Ok(());
    }
    let edge_id = uuid::Uuid::new_v4().to_string();
    diesel::sql_query(
        "INSERT INTO memory_edges (id, source_id, target_id, relation, weight, evidence_count, provenance, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)
         ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
             weight = excluded.weight,
             evidence_count = memory_edges.evidence_count + 1,
             provenance = excluded.provenance,
             updated_at = excluded.updated_at",
    )
    .bind::<Text, _>(&edge_id)
    .bind::<Text, _>(source_id)
    .bind::<Text, _>(target_id)
    .bind::<Text, _>(relation.as_str())
    .bind::<Double, _>(weight.clamp(0.1, 5.0))
    .bind::<Text, _>(provenance)
    .bind::<Text, _>(updated_at)
    .execute(conn)?;
    Ok(())
}

/// Loads all existing node IDs and their scopes from `memory_nodes`.
pub fn load_all_node_scopes_sync(
    conn: &mut SqliteConnection,
) -> MemoryBankResult<HashMap<String, String>> {
    #[derive(Debug, QueryableByName)]
    struct IdScopeRow {
        #[diesel(sql_type = Text)]
        id: String,
        #[diesel(sql_type = Text)]
        scope: String,
    }
    let rows: Vec<IdScopeRow> =
        diesel::sql_query("SELECT id, scope FROM memory_nodes").load(conn)?;
    Ok(rows.into_iter().map(|r| (r.id, r.scope)).collect())
}

/// Loads all nodes from `memory_nodes`.
pub fn load_all_nodes_sync(conn: &mut SqliteConnection) -> MemoryBankResult<Vec<StoredNodeRow>> {
    let sql =
        format!("SELECT {NODE_SELECT_COLS} FROM memory_nodes ORDER BY updated_at DESC, id ASC");
    let raw: Vec<RawNodeRow> = diesel::sql_query(sql).load(conn)?;
    raw.into_iter().map(RawNodeRow::into_stored).collect()
}

/// Loads only `active` and `pinned` nodes from `memory_nodes`.
pub fn load_active_nodes_sync(conn: &mut SqliteConnection) -> MemoryBankResult<Vec<StoredNodeRow>> {
    let sql = format!(
        "SELECT {NODE_SELECT_COLS} FROM memory_nodes WHERE status IN ('active', 'pinned') ORDER BY salience DESC, id ASC"
    );
    let raw: Vec<RawNodeRow> = diesel::sql_query(sql).load(conn)?;
    raw.into_iter().map(RawNodeRow::into_stored).collect()
}

/// Loads a single node by `id`.
pub fn get_node_sync(
    conn: &mut SqliteConnection,
    id: &str,
) -> MemoryBankResult<Option<StoredNodeRow>> {
    let sql = format!("SELECT {NODE_SELECT_COLS} FROM memory_nodes WHERE id = ?1 LIMIT 1");
    let row = diesel::sql_query(sql)
        .bind::<Text, _>(id)
        .get_result::<RawNodeRow>(conn)
        .optional()?;
    row.map(RawNodeRow::into_stored).transpose()
}

/// Loads all edges from `memory_edges`.
pub fn load_all_edges_sync(conn: &mut SqliteConnection) -> MemoryBankResult<Vec<MemoryEdge>> {
    let raw: Vec<RawEdgeRow> = diesel::sql_query(
        "SELECT id, source_id, target_id, relation, weight, evidence_count, provenance, updated_at
         FROM memory_edges
         ORDER BY weight DESC, updated_at DESC",
    )
    .load(conn)?;
    raw.into_iter().map(RawEdgeRow::into_edge).collect()
}

/// Loads outgoing edges for `source_id` as [`NoteLink`]s.
pub fn load_outgoing_links_sync(
    conn: &mut SqliteConnection,
    source_id: &str,
) -> MemoryBankResult<Vec<NoteLink>> {
    let raw: Vec<RawEdgeRow> = diesel::sql_query(
        "SELECT id, source_id, target_id, relation, weight, evidence_count, provenance, updated_at
         FROM memory_edges
         WHERE source_id = ?1 AND provenance = 'explicit'
         ORDER BY target_id ASC",
    )
    .bind::<Text, _>(source_id)
    .load(conn)?;
    let mut links = Vec::with_capacity(raw.len());
    for row in raw {
        let rel: EdgeRelation = row.relation.parse()?;
        links.push(NoteLink {
            target: row.target_id,
            rel,
            weight: row.weight,
        });
    }
    Ok(links)
}

/// Runs FTS5 BM25 query against `memory_fts` and returns normalized scores in `[0.0, 1.0]` keyed by `node_id`.
pub fn query_fts_scores_sync(
    conn: &mut SqliteConnection,
    query: &str,
    limit: usize,
) -> MemoryBankResult<HashMap<String, f64>> {
    let Some(match_expr) = build_fts5_match_query(query) else {
        return Ok(HashMap::new());
    };
    let rows: Vec<RawFtsScore> = diesel::sql_query(
        "SELECT node_id, bm25(memory_fts, 0.0, 4.0, 2.0, 2.0, 1.0) AS rank
         FROM memory_fts
         WHERE memory_fts MATCH ?1
         ORDER BY rank ASC
         LIMIT ?2",
    )
    .bind::<Text, _>(&match_expr)
    .bind::<BigInt, _>(limit.clamp(1, 200) as i64)
    .load(conn)?;

    let mut scores = HashMap::with_capacity(rows.len());
    for r in rows {
        let normalized = 1.0 / (1.0 + (-r.rank).max(0.0));
        scores.insert(r.node_id, normalized);
    }
    Ok(scores)
}

/// Inserts a row into `memory_recall_log`.
#[allow(clippy::too_many_arguments)]
pub fn insert_recall_log_sync(
    conn: &mut SqliteConnection,
    id: &str,
    query: &str,
    route: Option<&str>,
    entity_id: Option<&str>,
    recalled_ids: &[String],
    pointer_uris: &[String],
    token_budget: usize,
    tokens_used: usize,
    created_at: &str,
) -> MemoryBankResult<()> {
    let recalled_json = serde_json::to_string(recalled_ids)?;
    let pointers_json = serde_json::to_string(pointer_uris)?;
    diesel::sql_query(
        "INSERT INTO memory_recall_log (
            id, query, route, entity_id, recalled_ids_json, pointer_uris_json,
            token_budget, tokens_used, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )
    .bind::<Text, _>(id)
    .bind::<Text, _>(query)
    .bind::<Nullable<Text>, _>(route)
    .bind::<Nullable<Text>, _>(entity_id)
    .bind::<Text, _>(&recalled_json)
    .bind::<Text, _>(&pointers_json)
    .bind::<Integer, _>(token_budget as i32)
    .bind::<Integer, _>(tokens_used as i32)
    .bind::<Text, _>(created_at)
    .execute(conn)?;
    Ok(())
}

/// Loads recent recall log rows created at or after `since_iso`.
pub fn load_recall_logs_since_sync(
    conn: &mut SqliteConnection,
    since_iso: &str,
) -> MemoryBankResult<Vec<RecallLogRow>> {
    let rows: Vec<RawRecallRow> = diesel::sql_query(
        "SELECT id, recalled_ids_json, created_at
         FROM memory_recall_log
         WHERE created_at >= ?1
         ORDER BY created_at ASC",
    )
    .bind::<Text, _>(since_iso)
    .load(conn)?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let recalled_ids: Vec<String> =
            serde_json::from_str(&r.recalled_ids_json).unwrap_or_default();
        out.push(RecallLogRow {
            id: r.id,
            recalled_ids,
            created_at: r.created_at,
        });
    }
    Ok(out)
}

/// Inserts a row into `maintenance_runs`.
pub fn insert_maintenance_run_sync(
    conn: &mut SqliteConnection,
    run: &MaintenanceRunRecord,
) -> MemoryBankResult<()> {
    let archived_json = serde_json::to_string(&run.archived_ids)?;
    diesel::sql_query(
        "INSERT INTO maintenance_runs (
            id, run_date, trigger_source, reviewed_count, strengthened_count,
            decayed_count, archived_count, edges_reinforced, digest_rel_path,
            summary_markdown, archived_ids_json, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )
    .bind::<Text, _>(&run.id)
    .bind::<Text, _>(&run.run_date)
    .bind::<Text, _>(&run.trigger_source)
    .bind::<Integer, _>(run.reviewed_count as i32)
    .bind::<Integer, _>(run.strengthened_count as i32)
    .bind::<Integer, _>(run.decayed_count as i32)
    .bind::<Integer, _>(run.archived_count as i32)
    .bind::<Integer, _>(run.edges_reinforced as i32)
    .bind::<Text, _>(&run.digest_rel_path)
    .bind::<Text, _>(&run.summary_markdown)
    .bind::<Text, _>(&archived_json)
    .bind::<Text, _>(&run.created_at)
    .execute(conn)?;
    Ok(())
}

/// Lists recent maintenance runs ordered newest-first.
pub fn list_maintenance_runs_sync(
    conn: &mut SqliteConnection,
    limit: usize,
) -> MemoryBankResult<Vec<MaintenanceRunRecord>> {
    let rows: Vec<RawMaintenanceRow> = diesel::sql_query(
        "SELECT id, run_date, trigger_source, reviewed_count, strengthened_count,
                decayed_count, archived_count, edges_reinforced, digest_rel_path,
                summary_markdown, archived_ids_json, created_at
         FROM maintenance_runs
         ORDER BY created_at DESC
         LIMIT ?1",
    )
    .bind::<BigInt, _>(limit.clamp(1, 100) as i64)
    .load(conn)?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let archived_ids: Vec<String> =
            serde_json::from_str(&r.archived_ids_json).unwrap_or_default();
        out.push(MaintenanceRunRecord {
            id: r.id,
            run_date: r.run_date,
            trigger_source: r.trigger_source,
            reviewed_count: r.reviewed_count.max(0) as usize,
            strengthened_count: r.strengthened_count.max(0) as usize,
            decayed_count: r.decayed_count.max(0) as usize,
            archived_count: r.archived_count.max(0) as usize,
            edges_reinforced: r.edges_reinforced.max(0) as usize,
            digest_rel_path: r.digest_rel_path,
            summary_markdown: r.summary_markdown,
            archived_ids,
            created_at: r.created_at,
        });
    }
    Ok(out)
}

/// Checks if a maintenance run already exists for `run_date` (`YYYY-MM-DD`).
pub fn has_maintenance_run_for_date_sync(
    conn: &mut SqliteConnection,
    run_date: &str,
) -> MemoryBankResult<bool> {
    let row = diesel::sql_query("SELECT COUNT(*) AS cnt FROM maintenance_runs WHERE run_date = ?1")
        .bind::<Text, _>(run_date)
        .get_result::<IntVal>(conn)?;
    Ok(row.cnt > 0)
}

/// Returns status counts, edge count, and latest sleep-cycle timestamp for `/v1/health`.
pub struct HealthCounts {
    pub active_count: usize,
    pub pinned_count: usize,
    pub archived_count: usize,
    pub superseded_count: usize,
    pub edge_count: usize,
    pub last_sleep_cycle_at: Option<String>,
}

pub fn query_health_counts_sync(conn: &mut SqliteConnection) -> MemoryBankResult<HealthCounts> {
    let count_status = |conn: &mut SqliteConnection, st: &str| -> MemoryBankResult<usize> {
        let r = diesel::sql_query("SELECT COUNT(*) AS cnt FROM memory_nodes WHERE status = ?1")
            .bind::<Text, _>(st)
            .get_result::<IntVal>(conn)?;
        Ok(r.cnt.max(0) as usize)
    };
    let active_count = count_status(conn, "active")?;
    let pinned_count = count_status(conn, "pinned")?;
    let archived_count = count_status(conn, "archived")?;
    let superseded_count = count_status(conn, "superseded")?;
    let edge_count = diesel::sql_query("SELECT COUNT(*) AS cnt FROM memory_edges")
        .get_result::<IntVal>(conn)?
        .cnt
        .max(0) as usize;
    let last_sleep_cycle_at = diesel::sql_query(
        "SELECT created_at AS val FROM maintenance_runs ORDER BY created_at DESC LIMIT 1",
    )
    .get_result::<TextVal>(conn)
    .optional()?
    .map(|r| r.val);

    Ok(HealthCounts {
        active_count,
        pinned_count,
        archived_count,
        superseded_count,
        edge_count,
        last_sleep_cycle_at,
    })
}

/// Filters visible graph nodes and edges according to `include_archived`, `scope`, and `limit`.
pub fn build_filtered_graph(
    nodes: Vec<StoredNodeRow>,
    edges: Vec<MemoryEdge>,
    include_archived: bool,
    caller_scope: Option<&str>,
    limit: usize,
) -> (Vec<GraphNode>, Vec<MemoryEdge>) {
    let mut visible_nodes: Vec<GraphNode> = nodes
        .into_iter()
        .filter(|n| {
            scope_allows(&n.scope, caller_scope)
                && (include_archived || n.status.is_active_for_recall())
        })
        .map(|n| n.to_graph_node())
        .collect();
    visible_nodes.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| {
                b.salience
                    .partial_cmp(&a.salience)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.id.cmp(&b.id))
    });
    visible_nodes.truncate(limit.clamp(1, 500));

    let visible_ids: HashSet<&str> = visible_nodes.iter().map(|n| n.id.as_str()).collect();
    let visible_edges: Vec<MemoryEdge> = edges
        .into_iter()
        .filter(|e| {
            visible_ids.contains(e.source_id.as_str()) && visible_ids.contains(e.target_id.as_str())
        })
        .collect();

    (visible_nodes, visible_edges)
}
