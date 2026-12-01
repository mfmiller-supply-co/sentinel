CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'accent',
    scopes_json TEXT NOT NULL,
    allowed_sections_json TEXT NOT NULL,
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO roles (
    id, name, description, color, scopes_json, allowed_sections_json, is_system, created_at, updated_at
) VALUES
(
    'admin',
    'Admin',
    'Full household control, integrations, user and role management, backups, and security.',
    'accent',
    '["observe","control","security","admin"]',
    '["home","cameras","doorbell_messages","climate","lights","appliances","automations","house","network","homekit","system","themes"]',
    1,
    '2026-12-01T00:00:00Z',
    '2026-12-01T00:00:00Z'
),
(
    'resident',
    'Resident',
    'Everyday family access: lights, climate, appliances, cameras, doorbells, and house manuals — no system or network administration.',
    'ok',
    '["observe","control","security"]',
    '["home","cameras","doorbell_messages","climate","lights","appliances","house","themes"]',
    1,
    '2026-12-01T00:00:00Z',
    '2026-12-01T00:00:00Z'
),
(
    'guest',
    'Guest',
    'Visitor access: adjust lights and climate without live cameras, doorbells, or household settings.',
    'info',
    '["observe","control"]',
    '["home","lights","climate","themes"]',
    1,
    '2026-12-01T00:00:00Z',
    '2026-12-01T00:00:00Z'
),
(
    'viewer',
    'Viewer',
    'Read-only household overview and house manuals — cannot control devices or view cameras.',
    'neutral',
    '["observe"]',
    '["home","house","themes"]',
    1,
    '2026-12-01T00:00:00Z',
    '2026-12-01T00:00:00Z'
);

ALTER TABLE admin_users ADD COLUMN role_id TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE admin_users ADD COLUMN display_name TEXT;
ALTER TABLE admin_users ADD COLUMN avatar_data_url TEXT;
ALTER TABLE sessions ADD COLUMN impersonating_role_id TEXT;
