-- Persistent adaptive household memory (explicit + learned habits) and upgradeable AI model profiles.

CREATE TABLE ai_memories (
    id TEXT PRIMARY KEY NOT NULL,
    actor_id TEXT,
    category TEXT NOT NULL DEFAULT 'preference',
    memory_key TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.85,
    source TEXT NOT NULL DEFAULT 'explicit',
    evidence_count INTEGER NOT NULL DEFAULT 1,
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_memories_scope_key ON ai_memories(COALESCE(actor_id, ''), memory_key);
CREATE INDEX IF NOT EXISTS idx_ai_memories_category ON ai_memories(category, confidence DESC);

CREATE TABLE ai_model_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '',
    chat_model TEXT NOT NULL DEFAULT '',
    vision_model TEXT NOT NULL DEFAULT '',
    api_key_encrypted TEXT,
    system_prompt TEXT NOT NULL DEFAULT '',
    temperature REAL NOT NULL DEFAULT 0.2,
    max_tool_rounds INTEGER NOT NULL DEFAULT 8,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_model_profiles_default ON ai_model_profiles(is_default DESC, updated_at DESC);
