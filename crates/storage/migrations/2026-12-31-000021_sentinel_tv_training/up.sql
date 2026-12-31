-- Sentinel TV Online Precision Training:
-- Persists per-room/house online logistic regression weights and user 👍/👎/MissedAd feedback.

CREATE TABLE IF NOT EXISTS tv_classifier_models (
    room_slug TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    weights_json TEXT NOT NULL,
    bias REAL NOT NULL,
    enter_threshold REAL NOT NULL DEFAULT 0.62,
    exit_threshold REAL NOT NULL DEFAULT 0.38,
    true_positives INTEGER NOT NULL DEFAULT 0,
    false_positives INTEGER NOT NULL DEFAULT 0,
    false_negatives INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tv_feedback_samples (
    id TEXT PRIMARY KEY NOT NULL,
    event_id TEXT,
    room_slug TEXT NOT NULL,
    verdict TEXT NOT NULL,
    features_json TEXT NOT NULL,
    program_title TEXT,
    duration_secs INTEGER,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tv_feedback_room_created
    ON tv_feedback_samples (room_slug, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tv_feedback_event_id
    ON tv_feedback_samples (event_id);
