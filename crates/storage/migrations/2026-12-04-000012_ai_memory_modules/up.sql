-- Sentinel Memory Modules ("Brain Cartridges"):
-- Composable, toggleable, token-budgeted knowledge & live-context modules
-- supporting always-on, topic auto-load, time-schedule, manual pinning, and Markdown vault sync.

CREATE TABLE IF NOT EXISTS ai_memory_modules (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'brain',
    kind TEXT NOT NULL DEFAULT 'custom',
    activation_mode TEXT NOT NULL DEFAULT 'auto',
    trigger_keywords TEXT NOT NULL DEFAULT '',
    schedule_window TEXT,
    source_path TEXT,
    content TEXT NOT NULL DEFAULT '',
    token_estimate INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 50,
    last_synced_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_memory_modules_enabled_priority
    ON ai_memory_modules (enabled, priority DESC);
