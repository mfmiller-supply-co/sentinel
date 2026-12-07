use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use sentinel_core::{HouseMaintenanceEntry, HouseMaintenanceTask};

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateHouseAssetInput {
    pub name: Option<String>,
    pub purpose: Option<String>,
    pub location_text: Option<String>,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub candidate_model: Option<String>,
    pub serial: Option<String>,
    pub identification_status: Option<String>,
    pub equipment_status: Option<String>,
    pub connectivity_status: Option<String>,
    pub linked_resource_id: Option<String>,
    pub install_date: Option<String>,
    pub sentinel_notes: Option<Vec<String>>,
    /// If true, clears unresolved import conflicts on this asset.
    #[serde(default)]
    pub clear_conflicts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertHouseSpecInput {
    pub spec_key: String,
    pub value: Value,
    pub unit: Option<String>,
    pub evidence_status: String,
    pub source_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateHouseCircuitInput {
    pub panel_asset_id: String,
    pub positions: Vec<i32>,
    #[serde(default)]
    pub pole_count: Option<i32>,
    pub label_verbatim: String,
    pub amperes: Option<i32>,
    #[serde(default)]
    pub verification_status: Option<String>,
    pub note: Option<String>,
    pub load_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateHouseCircuitInput {
    pub positions: Option<Vec<i32>>,
    pub pole_count: Option<i32>,
    pub label_verbatim: Option<String>,
    pub amperes: Option<i32>,
    pub verification_status: Option<String>,
    pub note: Option<String>,
    pub load_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertHouseRelationshipInput {
    pub id: Option<String>,
    pub source_kind: String,
    pub source_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub relationship_type: String,
    pub verification_status: String,
    pub evidence_ref: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateMaintenanceEntryInput {
    pub asset_id: String,
    pub service_date: Option<String>,
    pub work_performed: String,
    pub provider: Option<String>,
    pub cost_cents: Option<i64>,
    pub notes: Option<String>,
    #[serde(default)]
    pub attachment_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertMaintenanceTaskInput {
    pub id: Option<String>,
    pub asset_id: String,
    pub title: String,
    pub description: Option<String>,
    pub recurrence_days: Option<i32>,
    pub recurrence_rule: Option<String>,
    pub next_due_at: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct CompleteMaintenanceTaskInput {
    pub service_date: Option<String>,
    pub notes: Option<String>,
    pub provider: Option<String>,
    pub cost_cents: Option<i64>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CompleteMaintenanceTaskResult {
    pub task: HouseMaintenanceTask,
    pub entry: HouseMaintenanceEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ResolveQuestionInput {
    pub status: String,
    pub resolution_answer: Option<String>,
    pub resolution_evidence_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RecordObservationInput {
    pub metric: String,
    pub value: Value,
    pub unit: Option<String>,
    pub source: String,
    pub quality: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ResolveAttachmentInput {
    pub storage_root_id: String,
    pub root_relative_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImportManualUrlInput {
    pub url: String,
    pub title: Option<String>,
    pub asset_id: Option<String>,
    pub description: Option<String>,
    /// When upgrading an existing reference-link document into a locally archived PDF.
    pub document_id: Option<String>,
    /// True (default): download PDF into Sentinel storage and index pages. False: save reference link only.
    pub download_pdf: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct StageImportPreview {
    pub import_run_id: String,
    pub source_record_id: String,
    pub schema_version: String,
    pub revision: i32,
    pub title: String,
    pub assets_total: usize,
    pub assets_new: usize,
    pub assets_existing: usize,
    pub circuits_total: usize,
    pub circuits_new: usize,
    pub photos_total: usize,
    pub documents_total: usize,
    pub questions_total: usize,
    pub conflicts: Vec<Value>,
    pub unresolved_refs: Vec<Value>,
    pub file_availability: Value,
}
