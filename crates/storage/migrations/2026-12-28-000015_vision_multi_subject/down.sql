-- Revert vision_event_matches back to 1:1 event_id primary key (keeping lowest box_index per event).

CREATE TABLE vision_event_matches_v1 (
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

INSERT OR IGNORE INTO vision_event_matches_v1 (
    event_id, resource_id, camera_name, detection_kind, lighting,
    subject_id, subject_name, subject_kind, confidence, status,
    crop_b64, embedder_id, embedding_blob, event_ts_ms, created_at, updated_at
)
SELECT
    event_id, resource_id, camera_name, detection_kind, lighting,
    subject_id, subject_name, subject_kind, confidence, status,
    crop_b64, embedder_id, embedding_blob, event_ts_ms, created_at, updated_at
FROM vision_event_matches
ORDER BY event_id ASC, box_index ASC;

DROP TABLE vision_event_matches;
ALTER TABLE vision_event_matches_v1 RENAME TO vision_event_matches;

CREATE INDEX IF NOT EXISTS idx_vision_matches_ts ON vision_event_matches(event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_status ON vision_event_matches(status, event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_subject ON vision_event_matches(subject_id, event_ts_ms DESC);
