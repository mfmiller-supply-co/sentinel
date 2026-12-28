-- Upgrade vision_event_matches to support multiple detected/tagged subjects and bounding boxes per clip.

CREATE TABLE vision_event_matches_v2 (
    id TEXT PRIMARY KEY NOT NULL,
    event_id TEXT NOT NULL,
    box_index INTEGER NOT NULL DEFAULT 0,
    box_x REAL,
    box_y REAL,
    box_w REAL,
    box_h REAL,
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

INSERT INTO vision_event_matches_v2 (
    id, event_id, box_index, box_x, box_y, box_w, box_h,
    resource_id, camera_name, detection_kind, lighting,
    subject_id, subject_name, subject_kind, confidence, status,
    crop_b64, embedder_id, embedding_blob, event_ts_ms, created_at, updated_at
)
SELECT
    event_id || '#0', event_id, 0, NULL, NULL, NULL, NULL,
    resource_id, camera_name, detection_kind, lighting,
    subject_id, subject_name, subject_kind, confidence, status,
    crop_b64, embedder_id, embedding_blob, event_ts_ms, created_at, updated_at
FROM vision_event_matches;

DROP TABLE vision_event_matches;
ALTER TABLE vision_event_matches_v2 RENAME TO vision_event_matches;

CREATE INDEX IF NOT EXISTS idx_vision_matches_event_box ON vision_event_matches(event_id, box_index);
CREATE INDEX IF NOT EXISTS idx_vision_matches_ts ON vision_event_matches(event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_status ON vision_event_matches(status, event_ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_vision_matches_subject ON vision_event_matches(subject_id, event_ts_ms DESC);
