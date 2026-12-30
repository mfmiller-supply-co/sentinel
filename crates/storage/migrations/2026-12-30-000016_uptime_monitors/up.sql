-- Native Sentinel Uptime Monitor & Household Status Board tables.

CREATE TABLE uptime_monitors (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT 'General',
    kind TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    sni_host TEXT,
    interval_secs INTEGER NOT NULL DEFAULT 60,
    retries INTEGER NOT NULL DEFAULT 2,
    timeout_ms INTEGER NOT NULL DEFAULT 5000,
    ignore_tls INTEGER NOT NULL DEFAULT 0,
    check_tls_expiry_days INTEGER,
    push_token_hash TEXT,
    heartbeat_ttl_secs INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE uptime_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    monitor_id TEXT NOT NULL REFERENCES uptime_monitors(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    latency_ms INTEGER,
    status_code INTEGER,
    tls_days_remaining INTEGER,
    message TEXT,
    checked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_uptime_monitors_group_sort ON uptime_monitors(group_name, sort_order, name);
CREATE INDEX IF NOT EXISTS idx_uptime_monitors_push_hash ON uptime_monitors(push_token_hash);
CREATE INDEX IF NOT EXISTS idx_uptime_checks_monitor_checked ON uptime_checks(monitor_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_uptime_checks_checked_at ON uptime_checks(checked_at);
