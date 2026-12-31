CREATE TABLE IF NOT EXISTS ai_routines (
    id TEXT PRIMARY KEY NOT NULL,
    actor_id TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    steps_json TEXT NOT NULL DEFAULT '[]',
    last_run_at TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_routines_actor_updated
    ON ai_routines (actor_id, updated_at DESC);

ALTER TABLE ai_chat_messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session_pinned
    ON ai_chat_messages (session_id, pinned, created_at DESC);
