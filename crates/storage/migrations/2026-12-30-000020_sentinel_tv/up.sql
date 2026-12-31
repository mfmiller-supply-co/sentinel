-- Sentinel TV: Multi-room commercial detection, per-show intermission profiles,
-- cross-TV shared ad fingerprints (bounded LRU), and 14-day bounded TV events.

CREATE TABLE IF NOT EXISTS tv_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    room_slug TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    hdmi_primary_phys_addr TEXT NOT NULL DEFAULT '1.0.0.0',
    hdmi_intermission_phys_addr TEXT NOT NULL DEFAULT '2.0.0.0',
    tv_driver TEXT NOT NULL DEFAULT 'composite',
    tv_ip TEXT,
    infer_url TEXT,
    status TEXT NOT NULL DEFAULT 'offline',
    active_state TEXT NOT NULL DEFAULT 'dormant',
    detected_program_json TEXT,
    active_profile_id TEXT,
    snoozed_until TEXT,
    last_seen_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tv_nodes_room_slug ON tv_nodes (room_slug);

CREATE TABLE IF NOT EXISTS tv_show_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 50,
    match_rules_json TEXT NOT NULL DEFAULT '{}',
    action_mode TEXT NOT NULL DEFAULT 'smart_swap',
    intermission_layout TEXT NOT NULL DEFAULT 'calm_ambient_house',
    lighting_scene_on_ad TEXT,
    auto_skip_max_jumps INTEGER NOT NULL DEFAULT 6,
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_tv_show_profiles_priority
    ON tv_show_profiles (enabled, priority DESC);

CREATE TABLE IF NOT EXISTS tv_ad_fingerprints (
    id TEXT PRIMARY KEY NOT NULL,
    hash_blob BLOB NOT NULL,
    label TEXT NOT NULL,
    source_room TEXT NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 1,
    last_matched_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tv_ad_fingerprints_lru
    ON tv_ad_fingerprints (COALESCE(last_matched_at, created_at) DESC);

CREATE TABLE IF NOT EXISTS tv_events (
    id TEXT PRIMARY KEY NOT NULL,
    node_id TEXT NOT NULL,
    room_slug TEXT NOT NULL,
    event_type TEXT NOT NULL,
    from_state TEXT,
    to_state TEXT,
    reason TEXT NOT NULL DEFAULT '',
    confidence REAL NOT NULL DEFAULT 0.0,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tv_events_room_created
    ON tv_events (room_slug, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tv_events_created
    ON tv_events (created_at);
