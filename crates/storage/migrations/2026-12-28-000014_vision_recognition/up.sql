-- Local visual recognition & self-improving memory for people, pets, wildlife, and regulars.

CREATE TABLE IF NOT EXISTS vision_subjects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'person',
    household_member_id TEXT,
    notify_mode TEXT NOT NULL DEFAULT 'normal',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vision_subjects_kind ON vision_subjects(kind);
CREATE INDEX IF NOT EXISTS idx_vision_subjects_member ON vision_subjects(household_member_id);

CREATE TABLE IF NOT EXISTS vision_samples (
    id TEXT PRIMARY KEY NOT NULL,
    subject_id TEXT NOT NULL REFERENCES vision_subjects(id) ON DELETE CASCADE,
    resource_id TEXT,
    event_id TEXT,
    detection_kind TEXT NOT NULL DEFAULT 'person',
    lighting TEXT NOT NULL DEFAULT 'day',
    embedder_id TEXT NOT NULL,
    embedding_blob BLOB NOT NULL,
    crop_b64 TEXT NOT NULL,
    is_negative INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'user_tag',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vision_samples_subject ON vision_samples(subject_id);
CREATE INDEX IF NOT EXISTS idx_vision_samples_embedder ON vision_samples(embedder_id, detection_kind);

CREATE TABLE IF NOT EXISTS vision_event_matches (
    event_id TEXT PRIMARY KEY NOT NULL,
    resource_id TEXT NOT NULL,
    camera_name TEXT NOT NULL,
    detection_kind TEXT NOT NULL,
    lighting TEXT NOT NULL DEFAULT 'day',
    subject_id TEXT REFERENCES vision_subjects(id) ON DELETE SET NULL,
    subject_name TEXT,
    subject_kind TEXT,
    confidence REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'unknown',
    crop_b64 TEXT,
    embedder_id TEXT NOT NULL,
    embedding_blob BLOB,
    event_ts_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vision_matches_ts ON vision_event_matches(event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_status ON vision_event_matches(status, event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_subject ON vision_event_matches(subject_id, event_ts_ms DESC);
