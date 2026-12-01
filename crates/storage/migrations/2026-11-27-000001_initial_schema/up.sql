PRAGMA foreign_keys = ON;

CREATE TABLE integrations (
    id TEXT PRIMARY KEY NOT NULL,
    provider_key TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'initializing',
    encrypted_config TEXT NOT NULL,
    last_sync_at TEXT,
    last_error TEXT,
    reconnect_attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_integrations_provider ON integrations (provider_key);

CREATE TABLE resources (
    id TEXT PRIMARY KEY NOT NULL,
    integration_instance_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    manufacturer TEXT,
    model TEXT,
    firmware_version TEXT,
    health TEXT NOT NULL DEFAULT 'unknown',
    trust_state TEXT NOT NULL DEFAULT 'enrolled',
    apple_home_mode TEXT NOT NULL DEFAULT 'not_applicable',
    capabilities_json TEXT NOT NULL,
    state_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (integration_instance_id, external_id)
);

CREATE INDEX idx_resources_integration ON resources (integration_instance_id);
CREATE INDEX idx_resources_kind ON resources (kind);

CREATE TABLE spaces (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    parent_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
    description TEXT,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE relationships (
    id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (source_id, target_id, kind)
);

CREATE INDEX idx_relationships_source ON relationships (source_id);
CREATE INDEX idx_relationships_target ON relationships (target_id);

CREATE TABLE command_executions (
    id TEXT PRIMARY KEY NOT NULL,
    command_name TEXT NOT NULL,
    resource_id TEXT,
    actor_id TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    transport TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    idempotency_key TEXT UNIQUE,
    status TEXT NOT NULL,
    input_redacted_json TEXT NOT NULL,
    output_json TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX idx_command_executions_created ON command_executions (created_at DESC);
CREATE INDEX idx_command_executions_correlation ON command_executions (correlation_id);

CREATE TABLE domain_events (
    id TEXT PRIMARY KEY NOT NULL,
    event_type TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL,
    resource_id TEXT,
    timestamp TEXT NOT NULL,
    correlation_id TEXT,
    causation_id TEXT,
    severity TEXT NOT NULL DEFAULT 'info',
    payload_json TEXT NOT NULL
);

CREATE INDEX idx_domain_events_ts ON domain_events (timestamp DESC);
CREATE INDEX idx_domain_events_resource ON domain_events (resource_id, timestamp DESC);
CREATE INDEX idx_domain_events_correlation ON domain_events (correlation_id);

CREATE TABLE audit_records (
    id TEXT PRIMARY KEY NOT NULL,
    actor_id TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    transport TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    outcome TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_records_created ON audit_records (created_at DESC);

CREATE TABLE automations (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    triggers_json TEXT NOT NULL,
    conditions_json TEXT NOT NULL,
    actions_json TEXT NOT NULL,
    policy_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE automation_runs (
    id TEXT PRIMARY KEY NOT NULL,
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    automation_name TEXT NOT NULL,
    trigger_event_id TEXT,
    correlation_id TEXT NOT NULL,
    status TEXT NOT NULL,
    invoked_commands_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX idx_automation_runs_started ON automation_runs (started_at DESC);

CREATE TABLE admin_users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE access_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    agent_type TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE homekit_bridge_state (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    bridge_name TEXT NOT NULL,
    device_id TEXT NOT NULL,
    setup_code TEXT NOT NULL,
    setup_id TEXT NOT NULL,
    config_number INTEGER NOT NULL DEFAULT 1,
    port INTEGER NOT NULL DEFAULT 51827,
    encrypted_ed25519_seed TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE homekit_pairings (
    controller_id TEXT PRIMARY KEY NOT NULL,
    public_key_hex TEXT NOT NULL,
    permissions INTEGER NOT NULL DEFAULT 1,
    paired_at TEXT NOT NULL
);

CREATE TABLE homekit_published_accessories (
    resource_id TEXT PRIMARY KEY NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    aid INTEGER NOT NULL UNIQUE,
    category INTEGER NOT NULL,
    published INTEGER NOT NULL DEFAULT 1,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE user_preferences (
    pref_key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
