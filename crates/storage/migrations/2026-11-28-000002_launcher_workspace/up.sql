-- Sentinel Personal Workspace, Launcher, Theme Engine, Asset Cache, RSS Aggregator, and App Health

CREATE TABLE launcher_apps (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    url TEXT NOT NULL,
    local_url TEXT,
    external_url TEXT,
    icon_json TEXT NOT NULL,
    categories_json TEXT NOT NULL DEFAULT '[]',
    tags_json TEXT NOT NULL DEFAULT '[]',
    group_name TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    open_mode TEXT NOT NULL DEFAULT 'new_tab',
    shortcut TEXT,
    resource_id TEXT REFERENCES resources(id) ON DELETE SET NULL,
    health_check_json TEXT,
    health_status_json TEXT NOT NULL DEFAULT '{"state":"unknown","status_code":null,"latency_ms":null,"last_checked_at":null,"last_ok_at":null,"error":null}',
    launch_count INTEGER NOT NULL DEFAULT 0,
    last_launched_at TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    display_order INTEGER NOT NULL DEFAULT 0,
    display_prefs_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_launcher_apps_group_order ON launcher_apps(archived, group_name, display_order);
CREATE INDEX idx_launcher_apps_resource ON launcher_apps(resource_id);

CREATE TABLE launcher_workspaces (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    icon_json TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    theme_override TEXT,
    background_json TEXT NOT NULL DEFAULT '{}',
    density TEXT NOT NULL DEFAULT 'comfortable',
    schema_version INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 1,
    display_order INTEGER NOT NULL DEFAULT 0,
    sections_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE cached_assets (
    hash TEXT PRIMARY KEY NOT NULL,
    source_url TEXT,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    etag TEXT,
    last_modified TEXT,
    created_at TEXT NOT NULL,
    last_accessed_at TEXT NOT NULL
);

CREATE INDEX idx_cached_assets_source ON cached_assets(source_url);

CREATE TABLE custom_themes (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    base_mode TEXT NOT NULL DEFAULT 'dark',
    author TEXT,
    license TEXT,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    palette_json TEXT NOT NULL DEFAULT '{}',
    tokens_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE feed_subscriptions (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    feed_url TEXT NOT NULL UNIQUE,
    site_url TEXT,
    category TEXT,
    collection TEXT,
    refresh_interval_secs INTEGER NOT NULL DEFAULT 900,
    etag TEXT,
    last_modified TEXT,
    last_fetched_at TEXT,
    last_error TEXT,
    consecutive_errors INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE feed_articles (
    id TEXT PRIMARY KEY NOT NULL,
    feed_id TEXT NOT NULL REFERENCES feed_subscriptions(id) ON DELETE CASCADE,
    guid TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    author TEXT,
    summary TEXT,
    sanitized_html TEXT,
    published_at TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    is_saved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(feed_id, guid)
);

CREATE INDEX idx_feed_articles_feed_pub ON feed_articles(feed_id, published_at DESC);
CREATE INDEX idx_feed_articles_read_saved ON feed_articles(is_read, is_saved, published_at DESC);

CREATE TABLE app_health_history (
    id TEXT PRIMARY KEY NOT NULL,
    app_id TEXT NOT NULL REFERENCES launcher_apps(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    status_code INTEGER,
    latency_ms INTEGER,
    error TEXT,
    checked_at TEXT NOT NULL
);

CREATE INDEX idx_app_health_history_app_time ON app_health_history(app_id, checked_at DESC);
