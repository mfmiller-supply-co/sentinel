use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

/// Logical house system view (Electrical, HVAC, Water, Septic, Network).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseSystem {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub display_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseLocation {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseStorageRoot {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub read_only: bool,
    pub configured_path: Option<String>,
    pub description: Option<String>,
    /// Live availability evaluated server-side without leaking host credentials.
    pub availability: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseFieldConflict {
    pub field: String,
    pub current_value: Value,
    pub incoming_value: Value,
    pub source_record_id: String,
    pub revision: i32,
    pub detected_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAsset {
    pub id: String,
    pub source_record_id: Option<String>,
    pub source_id: Option<String>,
    pub system_id: String,
    pub category: String,
    pub location_id: Option<String>,
    pub location_text: Option<String>,
    pub name: String,
    pub purpose: Option<String>,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub candidate_model: Option<String>,
    pub serial: Option<String>,
    /// Evidence status of model/equipment identification (e.g. observed, label_reported, user_reported, tentative, unknown).
    pub identification_status: String,
    /// Factual documentation/operational status (documented, needs_verification, in_service, out_of_service).
    pub equipment_status: String,
    /// Connectivity state kept separate from documentation and health (not_connected, connected, degraded, unknown).
    pub connectivity_status: String,
    pub linked_resource_id: Option<String>,
    /// Unknown installation dates stay null; manufacture dates must never populate this field.
    pub install_date: Option<String>,
    pub sentinel_notes: Vec<String>,
    pub configuration_notes: Vec<Value>,
    pub extra_fields: Value,
    pub field_provenance: BTreeMap<String, Value>,
    pub import_conflicts: Vec<HouseFieldConflict>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAssetSpecification {
    pub id: String,
    pub asset_id: String,
    pub spec_key: String,
    pub value: Value,
    pub unit: Option<String>,
    pub evidence_status: String,
    pub source_ref: Option<String>,
    pub provenance_kind: String,
    pub user_modified: bool,
    pub import_conflict: Option<Value>,
    pub display_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseCircuit {
    pub id: String,
    pub source_record_id: Option<String>,
    /// Deterministic key: `<source_record_id>:<panel_id>:<sorted-positions>`
    pub stable_key: String,
    pub panel_asset_id: String,
    pub positions: Vec<i32>,
    pub pole_count: i32,
    pub label_verbatim: String,
    /// Breaker overcurrent protection rating in amperes (distinct from measured load or nameplate demand).
    pub amperes: Option<i32>,
    pub evidence_file: Option<String>,
    pub verification_status: String,
    pub note: Option<String>,
    pub load_notes: Option<String>,
    pub user_modified: bool,
    pub import_conflict: Option<Value>,
    pub extra_fields: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseRelationship {
    pub id: String,
    /// `asset`, `circuit`, or `location`
    pub source_kind: String,
    pub source_id: String,
    /// `asset`, `circuit`, or `location`
    pub target_kind: String,
    pub target_id: String,
    /// `feeds`, `controls`, `serves`, `located_in`, `backs_up`, `monitors`, `part_of`
    pub relationship_type: String,
    /// `verified`, `likely_unverified`, `label_reported_untraced`, `tentative`, `unknown`
    pub verification_status: String,
    pub provenance: String,
    pub evidence_ref: Option<String>,
    pub notes: Option<String>,
    pub user_modified: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAttachmentCandidate {
    pub storage_root_id: String,
    pub root_relative_path: String,
    pub byte_size: u64,
    pub sha256: String,
    pub matches_source_sha256: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAttachment {
    /// Opaque attachment identifier used for authenticated content/thumbnail/download endpoints.
    pub id: String,
    pub source_record_id: Option<String>,
    pub source_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub filename: String,
    pub storage_root_id: Option<String>,
    pub root_relative_path: Option<String>,
    pub fallback_root_id: Option<String>,
    pub fallback_relative_path: Option<String>,
    pub mime_type: String,
    pub byte_size: Option<i64>,
    pub source_sha256: Option<String>,
    pub discovered_sha256: Option<String>,
    pub resolution_status: String,
    /// Computed live file availability (`available`, `fallback_available`, `ambiguous`, `root_unconfigured`, `root_unavailable`, `missing`, `reference_only`).
    pub availability: String,
    pub candidate_matches: Vec<HouseAttachmentCandidate>,
    pub description: Option<String>,
    pub captured_at: Option<String>,
    pub reviewed_on: Option<String>,
    pub source_type: Option<String>,
    pub extra_fields: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAssetAttachmentLink {
    pub asset_id: String,
    pub attachment_id: String,
    pub role: String,
    pub page_ref: Option<i32>,
    pub note: Option<String>,
    pub attachment: HouseAttachment,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseDocument {
    pub id: String,
    pub source_record_id: Option<String>,
    pub source_id: Option<String>,
    pub title: String,
    pub document_number: Option<String>,
    pub publication_month: Option<String>,
    pub url: Option<String>,
    /// `downloaded_original_pdf`, `reference_link_only`, `user_uploaded`
    pub archive_status: String,
    /// `exact_model`, `family_manual`, `candidate_reference`, `manufacturer_index`, `general_reference`
    pub match_scope: String,
    pub applicability: Option<String>,
    pub archived_revision: Option<String>,
    pub owner_paperwork_revision: Option<String>,
    pub revision_match_to_owner_paperwork: Option<bool>,
    pub covered_models: Vec<String>,
    pub host_type: Option<String>,
    pub checked_on: Option<String>,
    pub attachment_id: Option<String>,
    pub attachment_availability: String,
    pub photo_evidence_ids: Vec<String>,
    pub page_count: Option<i32>,
    pub extracted_text_status: String,
    pub linked_asset_ids: Vec<String>,
    pub extra_fields: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseDocumentPageHit {
    pub document_id: String,
    pub document_title: String,
    pub attachment_id: Option<String>,
    pub match_scope: String,
    pub revision_match_to_owner_paperwork: Option<bool>,
    pub archived_revision: Option<String>,
    pub owner_paperwork_revision: Option<String>,
    pub page_number: i32,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseMaintenanceEntry {
    pub id: String,
    pub asset_id: String,
    pub asset_name: Option<String>,
    pub service_date: Option<String>,
    pub work_performed: String,
    pub provider: Option<String>,
    pub cost_cents: Option<i64>,
    pub notes: Option<String>,
    pub attachment_ids: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseMaintenanceTask {
    pub id: String,
    pub asset_id: String,
    pub asset_name: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub recurrence_days: Option<i32>,
    pub recurrence_rule: Option<String>,
    pub last_completed_at: Option<DateTime<Utc>>,
    pub next_due_at: Option<DateTime<Utc>>,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseVerificationQuestion {
    pub id: String,
    pub source_record_id: Option<String>,
    pub source_key: Option<String>,
    pub asset_id: Option<String>,
    pub asset_name: Option<String>,
    pub system_id: Option<String>,
    pub question: String,
    pub status: String,
    pub resolution_answer: Option<String>,
    pub resolution_evidence_ref: Option<String>,
    pub resolved_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseObservation {
    pub id: String,
    pub asset_id: String,
    pub metric: String,
    pub value: Value,
    pub unit: Option<String>,
    pub source: String,
    pub quality: String,
    pub observed_at: DateTime<Utc>,
    pub stale: bool,
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseImportRunSummary {
    pub id: String,
    pub source_record_id: String,
    pub schema_version: String,
    pub revision: i32,
    pub reviewed_on: Option<String>,
    pub title: String,
    pub scope: Option<String>,
    pub bundle_filename: Option<String>,
    pub status: String,
    pub summary: Value,
    pub conflicts: Vec<Value>,
    pub unresolved_refs: Vec<Value>,
    pub property_context: Value,
    pub calculations: Vec<Value>,
    pub integration_plan: Value,
    pub created_at: DateTime<Utc>,
    pub committed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseSystemSummary {
    pub system: HouseSystem,
    pub asset_count: usize,
    pub documented_count: usize,
    pub needs_verification_count: usize,
    pub connected_count: usize,
    pub not_connected_count: usize,
    pub open_questions_count: usize,
    pub circuit_count: usize,
    pub document_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseOverview {
    pub systems: Vec<HouseSystemSummary>,
    pub total_assets: usize,
    pub total_circuits: usize,
    pub total_documents: usize,
    pub archived_pdf_count: usize,
    pub reference_link_count: usize,
    pub total_photos: usize,
    pub open_questions_count: usize,
    pub unresolved_attachment_count: usize,
    pub storage_roots: Vec<HouseStorageRoot>,
    pub latest_import: Option<HouseImportRunSummary>,
    pub recent_maintenance: Vec<HouseMaintenanceEntry>,
    pub upcoming_tasks: Vec<HouseMaintenanceTask>,
    pub calculations: Vec<Value>,
    pub property_context: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseAssetDetail {
    pub asset: HouseAsset,
    pub system: HouseSystem,
    pub specifications: Vec<HouseAssetSpecification>,
    pub attachments: Vec<HouseAssetAttachmentLink>,
    pub documents: Vec<HouseDocument>,
    pub circuits_in_panel: Vec<HouseCircuit>,
    pub relationships: Vec<HouseRelationship>,
    pub maintenance_entries: Vec<HouseMaintenanceEntry>,
    pub maintenance_tasks: Vec<HouseMaintenanceTask>,
    pub questions: Vec<HouseVerificationQuestion>,
    pub observations: Vec<HouseObservation>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct HouseSearchResult {
    pub assets: Vec<HouseAsset>,
    pub circuits: Vec<HouseCircuit>,
    pub documents: Vec<HouseDocument>,
    pub document_pages: Vec<HouseDocumentPageHit>,
    pub questions: Vec<HouseVerificationQuestion>,
}
