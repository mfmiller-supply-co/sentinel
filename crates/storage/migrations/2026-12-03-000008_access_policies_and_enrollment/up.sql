-- Access Policies (Layer-7 Household Firewall), 1-Tap Device Enrollment & Access Requests

ALTER TABLE linked_devices ADD COLUMN trust_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE linked_devices ADD COLUMN trust_expires_at TEXT;
ALTER TABLE linked_devices ADD COLUMN lan_only INTEGER NOT NULL DEFAULT 0;

CREATE TABLE access_policies (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    effect TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT,
    target_type TEXT NOT NULL,
    target_id TEXT,
    actions_json TEXT NOT NULL DEFAULT '["*"]',
    conditions_json TEXT NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_access_policies_priority ON access_policies(enabled, priority ASC, created_at ASC);

CREATE TABLE device_enrollments (
    id TEXT PRIMARY KEY NOT NULL,
    code TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    target_user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    auto_approve INTEGER NOT NULL DEFAULT 0,
    trust_expires_at TEXT,
    lan_only INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER NOT NULL DEFAULT 1,
    uses_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_device_enrollments_code ON device_enrollments(code);

CREATE TABLE access_requests (
    id TEXT PRIMARY KEY NOT NULL,
    request_type TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    device_id TEXT,
    device_name TEXT,
    target_type TEXT,
    target_id TEXT,
    target_label TEXT,
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_access_requests_status ON access_requests(status, created_at DESC);
