CREATE TABLE IF NOT EXISTS ai_vector_chunks (
    id TEXT PRIMARY KEY NOT NULL,
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    section TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    embedder_id TEXT NOT NULL,
    embedding_dim INTEGER NOT NULL,
    embedding_blob BLOB NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_vector_chunks_source
    ON ai_vector_chunks (source_kind, source_id);

CREATE INDEX IF NOT EXISTS idx_ai_vector_chunks_kind
    ON ai_vector_chunks (source_kind);

CREATE TABLE IF NOT EXISTS ai_chat_summaries (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    summarized_message_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
