CREATE TABLE IF NOT EXISTS ai_runbook_patch_revisions (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL,
    filename TEXT NOT NULL,
    rationale TEXT NOT NULL,
    pre_patch_markdown TEXT NOT NULL,
    post_patch_markdown TEXT NOT NULL,
    unified_diff TEXT NOT NULL,
    trust_tier TEXT NOT NULL DEFAULT 'agent_draft',
    status TEXT NOT NULL DEFAULT 'applied_unpromoted',
    triage_brief_id TEXT,
    expires_at TEXT,
    created_by TEXT NOT NULL,
    promoted_by TEXT,
    promoted_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_runbook_revisions_slug_status
    ON ai_runbook_patch_revisions (slug, status);

CREATE INDEX IF NOT EXISTS idx_ai_runbook_revisions_status_created
    ON ai_runbook_patch_revisions (status, created_at DESC);
