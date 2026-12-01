-- Sentinel House: Equipment Registry, System Relationships, Electrical Directory,
-- Manuals & Searchable PDF Pages, Maintenance History, Verification Questions,
-- Storage Roots, and Read-Only Telemetry Observations.

CREATE TABLE house_systems (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE house_locations (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    parent_id TEXT REFERENCES house_locations(id) ON DELETE SET NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE house_storage_roots (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    read_only INTEGER NOT NULL DEFAULT 1,
    configured_path TEXT,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE house_import_runs (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT NOT NULL,
    schema_version TEXT NOT NULL,
    revision INTEGER NOT NULL,
    reviewed_on TEXT,
    title TEXT NOT NULL,
    scope TEXT,
    bundle_filename TEXT,
    status TEXT NOT NULL,
    raw_snapshot_json TEXT NOT NULL,
    property_context_json TEXT NOT NULL DEFAULT '{}',
    evidence_rules_json TEXT NOT NULL DEFAULT '{}',
    calculations_json TEXT NOT NULL DEFAULT '[]',
    integration_plan_json TEXT NOT NULL DEFAULT '{}',
    summary_json TEXT NOT NULL DEFAULT '{}',
    conflicts_json TEXT NOT NULL DEFAULT '[]',
    unresolved_refs_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    committed_at TEXT
);

CREATE INDEX idx_house_import_runs_record ON house_import_runs(source_record_id, revision DESC, created_at DESC);

CREATE TABLE house_assets (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT,
    source_id TEXT,
    system_id TEXT NOT NULL REFERENCES house_systems(id) ON DELETE RESTRICT,
    category TEXT NOT NULL,
    location_id TEXT REFERENCES house_locations(id) ON DELETE SET NULL,
    location_text TEXT,
    name TEXT NOT NULL,
    purpose TEXT,
    manufacturer TEXT,
    model TEXT,
    candidate_model TEXT,
    serial TEXT,
    identification_status TEXT NOT NULL DEFAULT 'unknown',
    equipment_status TEXT NOT NULL DEFAULT 'needs_verification',
    connectivity_status TEXT NOT NULL DEFAULT 'not_connected',
    linked_resource_id TEXT REFERENCES resources(id) ON DELETE SET NULL,
    install_date TEXT,
    sentinel_notes_json TEXT NOT NULL DEFAULT '[]',
    configuration_notes_json TEXT NOT NULL DEFAULT '[]',
    extra_fields_json TEXT NOT NULL DEFAULT '{}',
    field_provenance_json TEXT NOT NULL DEFAULT '{}',
    import_conflicts_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(source_record_id, source_id)
);

CREATE INDEX idx_house_assets_system ON house_assets(system_id, name);
CREATE INDEX idx_house_assets_location ON house_assets(location_id);
CREATE INDEX idx_house_assets_resource ON house_assets(linked_resource_id);

CREATE TABLE house_asset_specifications (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    spec_key TEXT NOT NULL,
    value_json TEXT NOT NULL DEFAULT 'null',
    unit TEXT,
    evidence_status TEXT NOT NULL DEFAULT 'unknown',
    source_ref TEXT,
    provenance_kind TEXT NOT NULL DEFAULT 'import',
    user_modified INTEGER NOT NULL DEFAULT 0,
    import_conflict_json TEXT,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(asset_id, spec_key)
);

CREATE INDEX idx_house_specs_asset ON house_asset_specifications(asset_id, display_order);

CREATE TABLE house_circuits (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT,
    stable_key TEXT NOT NULL UNIQUE,
    panel_asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    positions_json TEXT NOT NULL,
    pole_count INTEGER NOT NULL DEFAULT 1,
    label_verbatim TEXT NOT NULL,
    amperes INTEGER,
    evidence_file TEXT,
    verification_status TEXT NOT NULL DEFAULT 'label_reported_untraced',
    note TEXT,
    load_notes TEXT,
    user_modified INTEGER NOT NULL DEFAULT 0,
    import_conflict_json TEXT,
    extra_fields_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_house_circuits_panel ON house_circuits(panel_asset_id);

CREATE TABLE house_relationships (
    id TEXT PRIMARY KEY NOT NULL,
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    relationship_type TEXT NOT NULL,
    verification_status TEXT NOT NULL DEFAULT 'tentative',
    provenance TEXT NOT NULL DEFAULT 'import',
    evidence_ref TEXT,
    notes TEXT,
    user_modified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_house_rels_source ON house_relationships(source_kind, source_id);
CREATE INDEX idx_house_rels_target ON house_relationships(target_kind, target_id);
CREATE INDEX idx_house_rels_type ON house_relationships(relationship_type);

CREATE TABLE house_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT,
    source_id TEXT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    storage_root_id TEXT REFERENCES house_storage_roots(id) ON DELETE SET NULL,
    root_relative_path TEXT,
    fallback_root_id TEXT REFERENCES house_storage_roots(id) ON DELETE SET NULL,
    fallback_relative_path TEXT,
    mime_type TEXT NOT NULL,
    byte_size INTEGER,
    source_sha256 TEXT,
    discovered_sha256 TEXT,
    resolution_status TEXT NOT NULL DEFAULT 'missing',
    candidate_matches_json TEXT NOT NULL DEFAULT '[]',
    description TEXT,
    captured_at TEXT,
    reviewed_on TEXT,
    source_type TEXT,
    thumbnail_cache_path TEXT,
    extra_fields_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(source_record_id, source_id)
);

CREATE INDEX idx_house_attachments_kind ON house_attachments(kind, filename);
CREATE INDEX idx_house_attachments_root ON house_attachments(storage_root_id);

CREATE TABLE house_asset_attachments (
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL REFERENCES house_attachments(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'general',
    page_ref INTEGER,
    note TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (asset_id, attachment_id, role)
);

CREATE INDEX idx_house_asset_att_attachment ON house_asset_attachments(attachment_id);

CREATE TABLE house_documents (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT,
    source_id TEXT,
    title TEXT NOT NULL,
    document_number TEXT,
    publication_month TEXT,
    url TEXT,
    archive_status TEXT NOT NULL DEFAULT 'reference_link_only',
    match_scope TEXT NOT NULL DEFAULT 'general_reference',
    applicability TEXT,
    archived_revision TEXT,
    owner_paperwork_revision TEXT,
    revision_match_to_owner_paperwork INTEGER,
    covered_models_json TEXT NOT NULL DEFAULT '[]',
    host_type TEXT,
    checked_on TEXT,
    attachment_id TEXT REFERENCES house_attachments(id) ON DELETE SET NULL,
    photo_evidence_ids_json TEXT NOT NULL DEFAULT '[]',
    page_count INTEGER,
    extracted_text_status TEXT NOT NULL DEFAULT 'not_extracted',
    extra_fields_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(source_record_id, source_id)
);

CREATE INDEX idx_house_documents_archive ON house_documents(archive_status, match_scope);

CREATE TABLE house_asset_documents (
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES house_documents(id) ON DELETE CASCADE,
    applicability_note TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (asset_id, document_id)
);

CREATE INDEX idx_house_asset_docs_doc ON house_asset_documents(document_id);

CREATE TABLE house_document_pages (
    id TEXT PRIMARY KEY NOT NULL,
    document_id TEXT NOT NULL REFERENCES house_documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    text_content TEXT NOT NULL,
    extracted_at TEXT NOT NULL,
    UNIQUE(document_id, page_number)
);

CREATE INDEX idx_house_doc_pages_doc ON house_document_pages(document_id, page_number);

CREATE TABLE house_maintenance_entries (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    service_date TEXT,
    work_performed TEXT NOT NULL,
    provider TEXT,
    cost_cents INTEGER,
    notes TEXT,
    attachment_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_house_maint_asset_date ON house_maintenance_entries(asset_id, service_date DESC, created_at DESC);

CREATE TABLE house_maintenance_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    recurrence_days INTEGER,
    recurrence_rule TEXT,
    last_completed_at TEXT,
    next_due_at TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_house_maint_tasks_due ON house_maintenance_tasks(status, next_due_at);

CREATE TABLE house_verification_questions (
    id TEXT PRIMARY KEY NOT NULL,
    source_record_id TEXT,
    source_key TEXT UNIQUE,
    asset_id TEXT REFERENCES house_assets(id) ON DELETE CASCADE,
    system_id TEXT REFERENCES house_systems(id) ON DELETE SET NULL,
    question TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    resolution_answer TEXT,
    resolution_evidence_ref TEXT,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_house_questions_status ON house_verification_questions(status, system_id, asset_id);

CREATE TABLE house_observations (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES house_assets(id) ON DELETE CASCADE,
    metric TEXT NOT NULL,
    value_json TEXT NOT NULL,
    unit TEXT,
    source TEXT NOT NULL,
    quality TEXT NOT NULL DEFAULT 'good',
    observed_at TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX idx_house_obs_asset_time ON house_observations(asset_id, metric, observed_at DESC);
