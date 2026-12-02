CREATE TABLE IF NOT EXISTS camera_bookmarks (
    id TEXT PRIMARY KEY NOT NULL,
    resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    timestamp_ms BIGINT NOT NULL,
    clip_start_ms BIGINT NOT NULL,
    clip_end_ms BIGINT NOT NULL,
    tag TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    event_id TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_camera_bookmarks_resource_ts
    ON camera_bookmarks(resource_id, timestamp_ms DESC);

CREATE INDEX IF NOT EXISTS idx_camera_bookmarks_created
    ON camera_bookmarks(created_at DESC);

CREATE TABLE IF NOT EXISTS guest_passes (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL,
    pass_type TEXT NOT NULL DEFAULT 'guest',
    token TEXT UNIQUE NOT NULL,
    expires_at TEXT,
    include_wifi INTEGER NOT NULL DEFAULT 1,
    include_binder INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_guest_passes_token
    ON guest_passes(token);

ALTER TABLE linked_devices ADD COLUMN room_context TEXT;
ALTER TABLE linked_devices ADD COLUMN wall_config_json TEXT NOT NULL DEFAULT '{}';
