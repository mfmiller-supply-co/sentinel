// Canonical TypeScript types for Sentinel House equipment registry, electrical directory,
// typed system relationships, manuals/PDF search, maintenance, verification questions,
// storage root health, and read-only telemetry observations.

export interface DetectedObjectBox {
    object_type: string;
    u: number;
    v_bottom: number;
    w: number;
    h: number;
    confidence?: number | null;
}

export interface CameraTimelineEvent {
    id: string;
    event_type: string;
    start_ms: number;
    end_ms?: number | null;
    score?: number | null;
    smart_detect_types: string[];
    has_thumbnail: boolean;
    detected_boxes?: DetectedObjectBox[];
}

export interface HouseSystem {
    id: string;
    slug: string;
    name: string;
    description: string;
    display_order: number;
    created_at: string;
    updated_at: string;
}

export interface HouseLocation {
    id: string;
    name: string;
    parent_id?: string | null;
    description?: string | null;
    created_at: string;
    updated_at: string;
}

export interface HouseStorageRoot {
    id: string;
    label: string;
    kind: string;
    read_only: boolean;
    configured_path?: string | null;
    description?: string | null;
    availability: "available" | "unconfigured" | "unavailable" | string;
    created_at: string;
    updated_at: string;
}

export interface HouseFieldConflict {
    field: string;
    current_value: unknown;
    incoming_value: unknown;
    source_record_id: string;
    revision: number;
    detected_at: string;
}

export interface HouseAsset {
    id: string;
    source_record_id?: string | null;
    source_id?: string | null;
    system_id: string;
    category: string;
    location_id?: string | null;
    location_text?: string | null;
    name: string;
    purpose?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    candidate_model?: string | null;
    serial?: string | null;
    identification_status: string;
    equipment_status: string;
    connectivity_status: string;
    linked_resource_id?: string | null;
    install_date?: string | null;
    sentinel_notes: string[];
    configuration_notes: Array<Record<string, unknown>>;
    extra_fields: Record<string, unknown>;
    field_provenance: Record<string, Record<string, unknown>>;
    import_conflicts: HouseFieldConflict[];
    created_at: string;
    updated_at: string;
}

export interface HouseAssetSpecification {
    id: string;
    asset_id: string;
    spec_key: string;
    value: unknown;
    unit?: string | null;
    evidence_status: string;
    source_ref?: string | null;
    provenance_kind: string;
    user_modified: boolean;
    import_conflict?: Record<string, unknown> | null;
    display_order: number;
    created_at: string;
    updated_at: string;
}

export interface HouseCircuit {
    id: string;
    source_record_id?: string | null;
    stable_key: string;
    panel_asset_id: string;
    positions: number[];
    pole_count: number;
    label_verbatim: string;
    amperes?: number | null;
    evidence_file?: string | null;
    verification_status: string;
    note?: string | null;
    load_notes?: string | null;
    user_modified: boolean;
    import_conflict?: Record<string, unknown> | null;
    extra_fields: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export interface HouseRelationship {
    id: string;
    source_kind: string;
    source_id: string;
    target_kind: string;
    target_id: string;
    relationship_type: string;
    verification_status: string;
    provenance: string;
    evidence_ref?: string | null;
    notes?: string | null;
    user_modified: boolean;
    created_at: string;
    updated_at: string;
}

export interface HouseAttachmentCandidate {
    storage_root_id: string;
    root_relative_path: string;
    byte_size: number;
    sha256: string;
    matches_source_sha256: boolean;
}

export interface HouseAttachment {
    id: string;
    source_record_id?: string | null;
    source_id?: string | null;
    kind: string;
    title: string;
    filename: string;
    storage_root_id?: string | null;
    root_relative_path?: string | null;
    fallback_root_id?: string | null;
    fallback_relative_path?: string | null;
    mime_type: string;
    byte_size?: number | null;
    source_sha256?: string | null;
    discovered_sha256?: string | null;
    resolution_status: string;
    availability: string;
    candidate_matches: HouseAttachmentCandidate[];
    description?: string | null;
    captured_at?: string | null;
    reviewed_on?: string | null;
    source_type?: string | null;
    extra_fields: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export interface HouseAssetAttachmentLink {
    asset_id: string;
    attachment_id: string;
    role: string;
    page_ref?: number | null;
    note?: string | null;
    attachment: HouseAttachment;
}

export interface HouseDocument {
    id: string;
    source_record_id?: string | null;
    source_id?: string | null;
    title: string;
    document_number?: string | null;
    publication_month?: string | null;
    url?: string | null;
    archive_status: string;
    match_scope: string;
    applicability?: string | null;
    archived_revision?: string | null;
    owner_paperwork_revision?: string | null;
    revision_match_to_owner_paperwork?: boolean | null;
    covered_models: string[];
    host_type?: string | null;
    checked_on?: string | null;
    attachment_id?: string | null;
    attachment_availability: string;
    photo_evidence_ids: string[];
    page_count?: number | null;
    extracted_text_status: string;
    linked_asset_ids: string[];
    extra_fields: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export interface HouseDocumentPageHit {
    document_id: string;
    document_title: string;
    attachment_id?: string | null;
    match_scope: string;
    revision_match_to_owner_paperwork?: boolean | null;
    archived_revision?: string | null;
    owner_paperwork_revision?: string | null;
    page_number: number;
    snippet: string;
}

export interface HouseMaintenanceEntry {
    id: string;
    asset_id: string;
    asset_name?: string | null;
    service_date?: string | null;
    work_performed: string;
    provider?: string | null;
    cost_cents?: number | null;
    notes?: string | null;
    attachment_ids: string[];
    created_at: string;
    updated_at: string;
}

export interface HouseMaintenanceTask {
    id: string;
    asset_id: string;
    asset_name?: string | null;
    title: string;
    description?: string | null;
    recurrence_days?: number | null;
    recurrence_rule?: string | null;
    last_completed_at?: string | null;
    next_due_at?: string | null;
    status: string;
    created_at: string;
    updated_at: string;
}

export interface HouseVerificationQuestion {
    id: string;
    source_record_id?: string | null;
    source_key?: string | null;
    asset_id?: string | null;
    asset_name?: string | null;
    system_id?: string | null;
    question: string;
    status: string;
    resolution_answer?: string | null;
    resolution_evidence_ref?: string | null;
    resolved_at?: string | null;
    created_at: string;
    updated_at: string;
}

export interface HouseObservation {
    id: string;
    asset_id: string;
    metric: string;
    value: unknown;
    unit?: string | null;
    source: string;
    quality: string;
    observed_at: string;
    stale: boolean;
    metadata: Record<string, unknown>;
}

export interface HouseImportRunSummary {
    id: string;
    source_record_id: string;
    schema_version: string;
    revision: number;
    reviewed_on?: string | null;
    title: string;
    scope?: string | null;
    bundle_filename?: string | null;
    status: string;
    summary: Record<string, unknown>;
    conflicts: Array<Record<string, unknown>>;
    unresolved_refs: Array<Record<string, unknown>>;
    property_context: Record<string, unknown>;
    calculations: Array<Record<string, unknown>>;
    integration_plan: Record<string, unknown>;
    created_at: string;
    committed_at?: string | null;
}

export interface HouseSystemSummary {
    system: HouseSystem;
    asset_count: number;
    documented_count: number;
    needs_verification_count: number;
    connected_count: number;
    not_connected_count: number;
    open_questions_count: number;
    circuit_count: number;
    document_count: number;
}

export interface HouseOverview {
    systems: HouseSystemSummary[];
    total_assets: number;
    total_circuits: number;
    total_documents: number;
    archived_pdf_count: number;
    reference_link_count: number;
    total_photos: number;
    open_questions_count: number;
    unresolved_attachment_count: number;
    storage_roots: HouseStorageRoot[];
    latest_import?: HouseImportRunSummary | null;
    recent_maintenance: HouseMaintenanceEntry[];
    upcoming_tasks: HouseMaintenanceTask[];
    calculations: Array<Record<string, unknown>>;
    property_context: Record<string, unknown>;
}

export interface HouseAssetDetail {
    asset: HouseAsset;
    system: HouseSystem;
    specifications: HouseAssetSpecification[];
    attachments: HouseAssetAttachmentLink[];
    documents: HouseDocument[];
    circuits_in_panel: HouseCircuit[];
    relationships: HouseRelationship[];
    maintenance_entries: HouseMaintenanceEntry[];
    maintenance_tasks: HouseMaintenanceTask[];
    questions: HouseVerificationQuestion[];
    observations: HouseObservation[];
}

export interface HouseSearchResult {
    assets: HouseAsset[];
    circuits: HouseCircuit[];
    documents: HouseDocument[];
    document_pages: HouseDocumentPageHit[];
    questions: HouseVerificationQuestion[];
}

export interface StageImportPreview {
    import_run_id: string;
    source_record_id: string;
    schema_version: string;
    revision: number;
    title: string;
    assets_total: number;
    assets_new: number;
    assets_existing: number;
    circuits_total: number;
    circuits_new: number;
    photos_total: number;
    documents_total: number;
    questions_total: number;
    conflicts: Array<Record<string, unknown>>;
    unresolved_refs: Array<Record<string, unknown>>;
    file_availability: Record<string, unknown>;
}

export interface UpdateHouseAssetInput {
    name?: string | null;
    purpose?: string | null;
    location_text?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    candidate_model?: string | null;
    serial?: string | null;
    identification_status?: string | null;
    equipment_status?: string | null;
    connectivity_status?: string | null;
    linked_resource_id?: string | null;
    install_date?: string | null;
    sentinel_notes?: string[] | null;
    clear_conflicts?: boolean;
}

export interface UpsertHouseSpecInput {
    spec_key: string;
    value: unknown;
    unit?: string | null;
    evidence_status: string;
    source_ref?: string | null;
}

export interface UpdateHouseCircuitInput {
    label_verbatim?: string | null;
    amperes?: number | null;
    verification_status?: string | null;
    note?: string | null;
    load_notes?: string | null;
}

export interface UpsertHouseRelationshipInput {
    id?: string | null;
    source_kind: string;
    source_id: string;
    target_kind: string;
    target_id: string;
    relationship_type: string;
    verification_status: string;
    evidence_ref?: string | null;
    notes?: string | null;
}

export interface CreateMaintenanceEntryInput {
    asset_id: string;
    service_date?: string | null;
    work_performed: string;
    provider?: string | null;
    cost_cents?: number | null;
    notes?: string | null;
    attachment_ids?: string[];
}

export interface UpsertMaintenanceTaskInput {
    id?: string | null;
    asset_id: string;
    title: string;
    description?: string | null;
    recurrence_days?: number | null;
    recurrence_rule?: string | null;
    next_due_at?: string | null;
    status?: string | null;
}

export interface ResolveQuestionInput {
    status: string;
    resolution_answer?: string | null;
    resolution_evidence_ref?: string | null;
}
