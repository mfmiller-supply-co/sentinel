CREATE TABLE IF NOT EXISTS ai_scheduled_timers (
    id TEXT PRIMARY KEY NOT NULL,
    actor_id TEXT NOT NULL,
    label TEXT NOT NULL,
    action_tool TEXT NOT NULL,
    action_args_json TEXT NOT NULL,
    duration_secs INTEGER NOT NULL,
    fire_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled',
    result_summary TEXT,
    fired_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_scheduled_timers_status_fire_at
    ON ai_scheduled_timers (status, fire_at ASC);
