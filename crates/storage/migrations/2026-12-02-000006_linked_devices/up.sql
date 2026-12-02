CREATE TABLE IF NOT EXISTS linked_devices (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    device_name TEXT NOT NULL,
    device_kind TEXT NOT NULL DEFAULT 'desktop',
    platform TEXT,
    browser TEXT,
    is_pwa INTEGER NOT NULL DEFAULT 0,
    user_agent TEXT,
    last_ip TEXT,
    session_token_hash TEXT,
    push_muted INTEGER NOT NULL DEFAULT 0,
    default_route TEXT,
    revoked INTEGER NOT NULL DEFAULT 0,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_linked_devices_user_seen
    ON linked_devices(user_id, last_seen_at DESC);
