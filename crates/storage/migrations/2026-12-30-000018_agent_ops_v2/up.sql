CREATE TABLE IF NOT EXISTS ai_pending_actions (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT,
    message_id TEXT,
    trace_index INTEGER,
    actor_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    arguments_json TEXT NOT NULL DEFAULT '{}',
    preview_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    expires_at TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT,
    execution_result_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_status_exp
    ON ai_pending_actions (status, expires_at);

CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_session
    ON ai_pending_actions (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_triage_briefs (
    id TEXT PRIMARY KEY NOT NULL,
    trigger_key TEXT NOT NULL,
    trigger_kind TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warning',
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    findings_json TEXT NOT NULL DEFAULT '[]',
    recommended_actions_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'open',
    session_id TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_triage_briefs_status
    ON ai_triage_briefs (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_triage_briefs_trigger
    ON ai_triage_briefs (trigger_key, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_actor_preferences (
    actor_id TEXT PRIMARY KEY NOT NULL,
    persona TEXT NOT NULL DEFAULT 'operator',
    updated_at TEXT NOT NULL
);
