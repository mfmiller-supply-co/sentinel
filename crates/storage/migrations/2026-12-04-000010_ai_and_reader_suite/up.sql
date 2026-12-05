-- Reader article notes/highlights, AI camera event captions, and Agentic Home Chat sessions.

CREATE TABLE article_notes (
    article_id TEXT PRIMARY KEY NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    highlights_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
);

CREATE TABLE camera_event_captions (
    id TEXT PRIMARY KEY NOT NULL,
    resource_id TEXT NOT NULL,
    event_id TEXT,
    timestamp_ms INTEGER NOT NULL,
    detection_type TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    provider TEXT NOT NULL DEFAULT 'local',
    model TEXT NOT NULL DEFAULT 'heuristic',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_camera_captions_res_ts ON camera_event_captions(resource_id, timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_camera_captions_ts ON camera_event_captions(timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_camera_captions_event_id ON camera_event_captions(event_id);

CREATE TABLE ai_chat_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    actor_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_actor_updated ON ai_chat_sessions(actor_id, updated_at DESC);

CREATE TABLE ai_chat_messages (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tool_calls_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session_created ON ai_chat_messages(session_id, created_at ASC);
