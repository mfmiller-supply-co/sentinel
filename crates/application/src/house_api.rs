//! Canonical application service layer for Sentinel House:
//! - Lossless repeatable staging/commit importer (JSON & ZIP bundles)
//! - Field-level provenance, user-edit preservation, and import conflict surfacing
//! - NAS photo resolution, ambiguity review, and Sentinel-managed writable uploads
//! - Per-page PDF text extraction & unified House search
//! - Electrical directory, typed relationships, maintenance logs/tasks, verification questions,
//!   and read-only telemetry observations.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, DomainError, DomainEvent, DomainResult, HouseAsset, HouseAssetDetail,
    HouseAssetSpecification, HouseAttachment, HouseCircuit, HouseDocument, HouseDocumentPageHit,
    HouseFieldConflict, HouseImportRunSummary, HouseMaintenanceEntry, HouseMaintenanceTask,
    HouseObservation, HouseOverview, HouseRelationship, HouseSearchResult, HouseStorageRoot,
    HouseSystemSummary, HouseVerificationQuestion, PermissionScope,
};
use sentinel_storage::house_repo::NewHouseImportRun;

use crate::house_files::{
    HouseStorageConfig, ensure_image_thumbnail, evaluate_root_availability, extract_pdf_pages_text,
    extract_zip_safely, index_root_files_safely, resolve_contained_existing_file,
    resolve_photo_from_index, sha256_file, validate_relative_path,
};
use crate::service::AppService;

fn map_storage(err: sentinel_storage::StorageError) -> DomainError {
    match err {
        sentinel_storage::StorageError::NotFound(m) => DomainError::NotFound(m),
        other => DomainError::Internal(other.to_string()),
    }
}

fn require_scope(actor: &ActorContext, scope: PermissionScope) -> DomainResult<()> {
    if actor.has_scope(scope) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(format!(
            "actor '{}' lacks required scope '{scope:?}'",
            actor.label
        )))
    }
}

/// Maps inventory category strings into one of the five canonical House system IDs.
#[must_use]
pub fn category_to_system_id(category: &str) -> &'static str {
    match category.trim().to_ascii_lowercase().as_str() {
        "electrical" => "sys-electrical",
        "hvac" => "sys-hvac",
        "domestic_hot_water" | "water_supply" | "water_treatment" | "water" | "plumbing" => {
            "sys-water"
        }
        "wastewater" | "septic" => "sys-septic",
        "networking" | "network" | "it" => "sys-network",
        _ => "sys-electrical",
    }
}

/// Builds a deterministic stable key for a circuit lacking an explicit ID:
/// `<source_record_id>:<panel_id>:<sorted-normalized-positions>`
#[must_use]
pub fn circuit_stable_key(source_record_id: &str, panel_id: &str, positions: &[i32]) -> String {
    let mut sorted = positions.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let pos_str = sorted
        .iter()
        .map(i32::to_string)
        .collect::<Vec<_>>()
        .join("-");
    format!("{source_record_id}:{panel_id}:{pos_str}")
}

/// Classifies a manual/document's applicability scope honestly so family manuals
/// are never presented as exact installed-model matches.
#[must_use]
pub fn classify_document_match_scope(doc: &Value) -> String {
    let id = doc
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let app = doc
        .get("applicability")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let archive_status = doc
        .get("archive_status")
        .and_then(Value::as_str)
        .unwrap_or("");

    if id.contains("index") || app.contains("manufacturer index only") {
        return "manufacturer_index".into();
    }
    if id.contains("candidate") || app.contains("candidate") {
        return "candidate_reference".into();
    }
    if app.contains("family")
        || app.contains("covers six")
        || app.contains("installed full model remains unknown")
        || app.contains("not an exact installed-panel manual")
        || doc
            .get("covered_models")
            .and_then(Value::as_array)
            .is_some_and(|a| a.len() > 1)
    {
        return "family_manual".into();
    }
    if app.contains("exact model")
        || app.contains("model match")
        || app.contains("matches photographed")
        || app.contains("exact proe50")
    {
        return "exact_model".into();
    }
    if archive_status == "reference_link_only" {
        return "general_reference".into();
    }
    "family_manual".into()
}

/// Infers archived document revision from title/document_number when not explicitly provided.
#[must_use]
fn infer_archived_revision(doc: &Value) -> Option<String> {
    if let Some(dn) = doc.get("document_number").and_then(Value::as_str)
        && !dn.trim().is_empty()
    {
        return Some(dn.trim().to_string());
    }
    let title = doc.get("title").and_then(Value::as_str)?;
    // Match patterns like "69-2198-09", "AP17547-1", "Rev. 16", "1011978J"
    for token in title.split([',', ' ', '(', ')']) {
        let t = token.trim();
        if t.len() >= 5
            && t.chars().any(|c| c.is_ascii_digit())
            && t.contains('-')
            && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Some(t.to_string());
        }
    }
    None
}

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

impl AppService {
    pub async fn ensure_house_initialized(&self) -> DomainResult<()> {
        let _ = self
            .store()
            .ensure_default_house_systems()
            .await
            .map_err(map_storage)?;

        let cfg = self.house_storage_config();
        let nas_path = cfg
            .nas_photo_root
            .as_ref()
            .map(|p| p.to_string_lossy().to_string());
        let _ = self
            .store()
            .upsert_house_storage_root(
                "nas_photos".into(),
                "NAS Equipment Photos (Read-Only)".into(),
                "nas_readonly".into(),
                true,
                nas_path,
                Some("Explicitly configured read-only NAS photo directory; originals are never modified.".into()),
            )
            .await
            .map_err(map_storage)?;

        let managed_str = cfg.managed_files_dir.to_string_lossy().to_string();
        let _ = fs::create_dir_all(&cfg.managed_files_dir);
        let _ = fs::create_dir_all(&cfg.cache_dir);
        let _ = self
            .store()
            .upsert_house_storage_root(
                "sentinel_managed".into(),
                "Sentinel Managed Files (Writable)".into(),
                "managed_writable".into(),
                false,
                Some(managed_str.clone()),
                Some(
                    "Sentinel-managed storage for user-uploaded photos, service records, and PDFs."
                        .into(),
                ),
            )
            .await
            .map_err(map_storage)?;

        let bundle_dir = cfg.managed_files_dir.join("bundles");
        let _ = fs::create_dir_all(&bundle_dir);
        let _ = self
            .store()
            .upsert_house_storage_root(
                "bundle_archive".into(),
                "Imported Bundle Archive".into(),
                "bundle_archive".into(),
                false,
                Some(bundle_dir.to_string_lossy().to_string()),
                Some("Archived manufacturer PDFs and fallback bundle photos extracted during import.".into()),
            )
            .await
            .map_err(map_storage)?;

        Ok(())
    }

    async fn emit_house_event(&self, event_type: &str, payload: Value) {
        let ev = DomainEvent::new(event_type, "house", None, payload);
        self.events().publish(ev).await;
    }

    async fn root_map(&self) -> DomainResult<HashMap<String, HouseStorageRoot>> {
        let roots = self
            .store()
            .list_house_storage_roots()
            .await
            .map_err(map_storage)?;
        let mut map = HashMap::new();
        for mut r in roots {
            r.availability = evaluate_root_availability(r.configured_path.as_deref());
            map.insert(r.id.clone(), r);
        }
        Ok(map)
    }

    fn compute_attachment_availability(
        att: &HouseAttachment,
        roots: &HashMap<String, HouseStorageRoot>,
    ) -> String {
        if att.resolution_status == "reference_only" {
            return "reference_only".into();
        }
        if att.resolution_status == "ambiguous" {
            if let (Some(fb_root), Some(fb_rel)) = (
                att.fallback_root_id.as_deref(),
                att.fallback_relative_path.as_deref(),
            ) && let Some(root) = roots.get(fb_root)
                && let Some(path) = root.configured_path.as_deref()
                && resolve_contained_existing_file(Path::new(path), fb_rel).is_ok()
            {
                return "ambiguous".into();
            }
            return "ambiguous".into();
        }
        if let (Some(rid), Some(rel)) = (
            att.storage_root_id.as_deref(),
            att.root_relative_path.as_deref(),
        ) && let Some(root) = roots.get(rid)
        {
            match root.availability.as_str() {
                "available" => {
                    if let Some(p) = root.configured_path.as_deref()
                        && resolve_contained_existing_file(Path::new(p), rel).is_ok()
                    {
                        return "available".into();
                    }
                }
                "unconfigured" => {
                    if Self::has_fallback_file(att, roots) {
                        return "fallback_available".into();
                    }
                    return "root_unconfigured".into();
                }
                _ => {
                    if Self::has_fallback_file(att, roots) {
                        return "fallback_available".into();
                    }
                    return "root_unavailable".into();
                }
            }
        }
        if Self::has_fallback_file(att, roots) {
            return "fallback_available".into();
        }
        if att.storage_root_id.as_deref() == Some("nas_photos")
            && let Some(nas) = roots.get("nas_photos")
        {
            if nas.availability == "unconfigured" {
                return "root_unconfigured".into();
            }
            if nas.availability == "unavailable" {
                return "root_unavailable".into();
            }
        }
        "missing".into()
    }

    fn has_fallback_file(att: &HouseAttachment, roots: &HashMap<String, HouseStorageRoot>) -> bool {
        if let (Some(fb_root), Some(fb_rel)) = (
            att.fallback_root_id.as_deref(),
            att.fallback_relative_path.as_deref(),
        ) && let Some(root) = roots.get(fb_root)
            && root.availability == "available"
            && let Some(p) = root.configured_path.as_deref()
            && resolve_contained_existing_file(Path::new(p), fb_rel).is_ok()
        {
            return true;
        }
        false
    }

    /// Resolves an opaque attachment ID to a strictly contained on-disk file path.
    /// Never exposes raw filesystem paths to callers outside the API streaming handler.
    pub async fn resolve_house_attachment_file(
        &self,
        actor: &ActorContext,
        attachment_id: &str,
    ) -> DomainResult<(HouseAttachment, PathBuf)> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let mut att = self
            .store()
            .get_house_attachment(attachment_id)
            .await
            .map_err(map_storage)?;
        let roots = self.root_map().await?;
        att.availability = Self::compute_attachment_availability(&att, &roots);

        if att.resolution_status == "ambiguous" {
            // Fall back to bundle copy if present while keeping ambiguity flagged, otherwise require resolution
            if let (Some(fb_root), Some(fb_rel)) = (
                att.fallback_root_id.as_deref(),
                att.fallback_relative_path.as_deref(),
            ) && let Some(root) = roots.get(fb_root)
                && let Some(p) = root.configured_path.as_deref()
                && let Ok(resolved) = resolve_contained_existing_file(Path::new(p), fb_rel)
            {
                return Ok((att, resolved));
            }
            return Err(DomainError::Conflict(
                "attachment matches multiple NAS files; choose the intended file before viewing"
                    .into(),
            ));
        }

        if let (Some(rid), Some(rel)) = (
            att.storage_root_id.as_deref(),
            att.root_relative_path.as_deref(),
        ) && let Some(root) = roots.get(rid)
            && let Some(p) = root.configured_path.as_deref()
            && let Ok(resolved) = resolve_contained_existing_file(Path::new(p), rel)
        {
            return Ok((att, resolved));
        }

        if let (Some(fb_root), Some(fb_rel)) = (
            att.fallback_root_id.as_deref(),
            att.fallback_relative_path.as_deref(),
        ) && let Some(root) = roots.get(fb_root)
            && let Some(p) = root.configured_path.as_deref()
            && let Ok(resolved) = resolve_contained_existing_file(Path::new(p), fb_rel)
        {
            return Ok((att, resolved));
        }

        Err(DomainError::NotFound(format!(
            "attachment '{}' file is currently unavailable ({})",
            att.filename, att.availability
        )))
    }

    pub async fn resolve_house_attachment_thumbnail(
        &self,
        actor: &ActorContext,
        attachment_id: &str,
    ) -> DomainResult<PathBuf> {
        let (att, file_path) = self
            .resolve_house_attachment_file(actor, attachment_id)
            .await?;
        if !att.mime_type.starts_with("image/") {
            return Err(DomainError::Validation(
                "thumbnails are only available for image attachments".into(),
            ));
        }
        let cache_dir = self.house_storage_config().cache_dir.clone();
        let aid = att.id.clone();
        tokio::task::spawn_blocking(move || ensure_image_thumbnail(&file_path, &cache_dir, &aid))
            .await
            .map_err(|e| DomainError::Internal(format!("thumbnail worker failed: {e}")))?
    }

    pub async fn get_house_overview(&self, actor: &ActorContext) -> DomainResult<HouseOverview> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let systems = self
            .store()
            .ensure_default_house_systems()
            .await
            .map_err(map_storage)?;
        let assets = self
            .store()
            .list_house_assets(None)
            .await
            .map_err(map_storage)?;
        let circuits = self
            .store()
            .list_house_circuits(None)
            .await
            .map_err(map_storage)?;
        let documents = self
            .store()
            .list_house_documents()
            .await
            .map_err(map_storage)?;
        let attachments = self
            .store()
            .list_house_attachments(None)
            .await
            .map_err(map_storage)?;
        let questions = self
            .store()
            .list_house_questions(None, None, Some("open".into()))
            .await
            .map_err(map_storage)?;
        let recent_maintenance = self
            .store()
            .list_house_maintenance_entries(None, 12)
            .await
            .map_err(map_storage)?;
        let upcoming_tasks = self
            .store()
            .list_house_maintenance_tasks(None)
            .await
            .map_err(map_storage)?;
        let latest_import = self
            .store()
            .latest_committed_house_import_run()
            .await
            .map_err(map_storage)?;
        let roots = self.root_map().await?;

        let mut asset_system: HashMap<String, String> = HashMap::new();
        for a in &assets {
            asset_system.insert(a.id.clone(), a.system_id.clone());
        }

        let mut system_summaries = Vec::with_capacity(systems.len());
        for sys in systems {
            let sys_assets: Vec<&HouseAsset> =
                assets.iter().filter(|a| a.system_id == sys.id).collect();
            let documented_count = sys_assets
                .iter()
                .filter(|a| {
                    a.equipment_status == "documented" || a.equipment_status == "in_service"
                })
                .count();
            let needs_verification_count = sys_assets
                .iter()
                .filter(|a| a.equipment_status == "needs_verification")
                .count();
            let connected_count = sys_assets
                .iter()
                .filter(|a| a.connectivity_status == "connected")
                .count();
            let not_connected_count = sys_assets
                .iter()
                .filter(|a| a.connectivity_status != "connected")
                .count();
            let open_questions_count = questions
                .iter()
                .filter(|q| {
                    q.system_id.as_deref() == Some(sys.id.as_str())
                        || q.asset_id
                            .as_deref()
                            .and_then(|aid| asset_system.get(aid))
                            .is_some_and(|sid| sid == &sys.id)
                })
                .count();
            let circuit_count = circuits
                .iter()
                .filter(|c| {
                    asset_system
                        .get(&c.panel_asset_id)
                        .is_some_and(|sid| sid == &sys.id)
                })
                .count();
            let document_count = documents
                .iter()
                .filter(|d| {
                    d.linked_asset_ids
                        .iter()
                        .any(|aid| asset_system.get(aid).is_some_and(|sid| sid == &sys.id))
                })
                .count();

            system_summaries.push(HouseSystemSummary {
                system: sys,
                asset_count: sys_assets.len(),
                documented_count,
                needs_verification_count,
                connected_count,
                not_connected_count,
                open_questions_count,
                circuit_count,
                document_count,
            });
        }

        let archived_pdf_count = documents
            .iter()
            .filter(|d| {
                d.archive_status == "downloaded_original_pdf" || d.archive_status == "user_uploaded"
            })
            .count();
        let reference_link_count = documents
            .iter()
            .filter(|d| d.archive_status == "reference_link_only")
            .count();
        let total_photos = attachments.iter().filter(|a| a.kind == "photo").count();
        let unresolved_attachment_count = attachments
            .iter()
            .filter(|a| {
                let avail = Self::compute_attachment_availability(a, &roots);
                avail != "available" && avail != "reference_only"
            })
            .count();

        let mut storage_roots: Vec<HouseStorageRoot> = roots.into_values().collect();
        storage_roots.sort_by(|a, b| a.id.cmp(&b.id));

        let calculations = latest_import
            .as_ref()
            .map(|r| r.calculations.clone())
            .unwrap_or_default();
        let property_context = latest_import
            .as_ref()
            .map(|r| r.property_context.clone())
            .unwrap_or_else(|| json!({}));

        Ok(HouseOverview {
            systems: system_summaries,
            total_assets: assets.len(),
            total_circuits: circuits.len(),
            total_documents: documents.len(),
            archived_pdf_count,
            reference_link_count,
            total_photos,
            open_questions_count: questions.len(),
            unresolved_attachment_count,
            storage_roots,
            latest_import,
            recent_maintenance,
            upcoming_tasks,
            calculations,
            property_context,
        })
    }

    pub async fn list_house_assets(
        &self,
        actor: &ActorContext,
        system_id_or_slug: Option<String>,
        query: Option<String>,
    ) -> DomainResult<Vec<HouseAsset>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let systems = self
            .store()
            .ensure_default_house_systems()
            .await
            .map_err(map_storage)?;
        let resolved_sys = system_id_or_slug.and_then(|s| {
            systems
                .iter()
                .find(|sys| sys.id == s || sys.slug.eq_ignore_ascii_case(&s))
                .map(|sys| sys.id.clone())
        });
        let mut assets = self
            .store()
            .list_house_assets(resolved_sys)
            .await
            .map_err(map_storage)?;
        if let Some(q) = query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let ql = q.to_ascii_lowercase();
            assets.retain(|a| {
                a.name.to_ascii_lowercase().contains(&ql)
                    || a.manufacturer
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&ql)
                    || a.model
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&ql)
                    || a.candidate_model
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&ql)
                    || a.location_text
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&ql)
                    || a.category.to_ascii_lowercase().contains(&ql)
            });
        }
        Ok(assets)
    }

    pub async fn get_house_asset_detail(
        &self,
        actor: &ActorContext,
        asset_id: &str,
    ) -> DomainResult<HouseAssetDetail> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let asset = self
            .store()
            .get_house_asset(asset_id)
            .await
            .map_err(map_storage)?;
        let systems = self
            .store()
            .ensure_default_house_systems()
            .await
            .map_err(map_storage)?;
        let system = systems
            .into_iter()
            .find(|s| s.id == asset.system_id)
            .ok_or_else(|| DomainError::NotFound(format!("system {}", asset.system_id)))?;
        let roots = self.root_map().await?;
        let specifications = self
            .store()
            .list_house_asset_specs(asset_id)
            .await
            .map_err(map_storage)?;
        let mut attachments = self
            .store()
            .list_house_asset_attachments(asset_id)
            .await
            .map_err(map_storage)?;
        for link in &mut attachments {
            link.attachment.availability =
                Self::compute_attachment_availability(&link.attachment, &roots);
        }
        let mut documents = self
            .store()
            .list_house_asset_documents(asset_id)
            .await
            .map_err(map_storage)?;
        let all_atts: HashMap<String, HouseAttachment> = self
            .store()
            .list_house_attachments(None)
            .await
            .map_err(map_storage)?
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect();
        for doc in &mut documents {
            doc.attachment_availability = doc
                .attachment_id
                .as_deref()
                .and_then(|id| all_atts.get(id))
                .map(|a| Self::compute_attachment_availability(a, &roots))
                .unwrap_or_else(|| "reference_only".into());
        }
        let circuits_in_panel = self
            .store()
            .list_house_circuits(Some(asset_id.to_string()))
            .await
            .map_err(map_storage)?;
        let relationships = self
            .store()
            .list_house_relationships(Some(asset_id.to_string()), None)
            .await
            .map_err(map_storage)?;
        let maintenance_entries = self
            .store()
            .list_house_maintenance_entries(Some(asset_id.to_string()), 50)
            .await
            .map_err(map_storage)?;
        let maintenance_tasks = self
            .store()
            .list_house_maintenance_tasks(Some(asset_id.to_string()))
            .await
            .map_err(map_storage)?;
        let questions = self
            .store()
            .list_house_questions(Some(asset_id.to_string()), None, None)
            .await
            .map_err(map_storage)?;
        let mut observations = self
            .store()
            .list_house_observations(asset_id, 25)
            .await
            .map_err(map_storage)?;

        // Surface read-only live Sentinel resource health if explicitly linked
        if let Some(res_id_str) = asset.linked_resource_id.as_deref()
            && let Ok(rid) = res_id_str.parse()
            && let Ok(res) = self.store().get_resource(rid).await
        {
            observations.insert(
                0,
                HouseObservation {
                    id: format!("live-res-{}", res.id),
                    asset_id: asset.id.clone(),
                    metric: "sentinel_resource_health".into(),
                    value: json!(res.health),
                    unit: None,
                    source: format!("sentinel:resource:{}", res.name),
                    quality: "good".into(),
                    observed_at: res.last_seen_at.unwrap_or(res.updated_at),
                    stale: res
                        .last_seen_at
                        .is_some_and(|t| (Utc::now() - t).num_minutes() > 60),
                    metadata: json!({"resource_id": res.id, "kind": res.kind}),
                },
            );
        }

        Ok(HouseAssetDetail {
            asset,
            system,
            specifications,
            attachments,
            documents,
            circuits_in_panel,
            relationships,
            maintenance_entries,
            maintenance_tasks,
            questions,
            observations,
        })
    }

    pub async fn update_house_asset(
        &self,
        actor: &ActorContext,
        asset_id: &str,
        patch: UpdateHouseAssetInput,
    ) -> DomainResult<HouseAsset> {
        require_scope(actor, PermissionScope::Control)?;
        let mut asset = self
            .store()
            .get_house_asset(asset_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        let mark_edit = |prov: &mut BTreeMap<String, Value>, field: &str| {
            prov.insert(
                field.to_string(),
                json!({
                    "source": "user_edit",
                    "user_modified": true,
                    "updated_by": actor.label,
                    "updated_at": now.to_rfc3339(),
                }),
            );
        };

        if let Some(name) = patch.name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                asset.name = trimmed.to_string();
                mark_edit(&mut asset.field_provenance, "name");
            }
        }
        if let Some(purpose) = patch.purpose {
            asset.purpose = non_empty(purpose);
            mark_edit(&mut asset.field_provenance, "purpose");
        }
        if let Some(loc) = patch.location_text {
            let cleaned = non_empty(loc);
            asset.location_id = if let Some(ref l) = cleaned {
                Some(
                    self.store()
                        .ensure_house_location(l)
                        .await
                        .map_err(map_storage)?
                        .id,
                )
            } else {
                None
            };
            asset.location_text = cleaned;
            mark_edit(&mut asset.field_provenance, "location_text");
        }
        if let Some(mfg) = patch.manufacturer {
            asset.manufacturer = non_empty(mfg);
            mark_edit(&mut asset.field_provenance, "manufacturer");
        }
        if let Some(model) = patch.model {
            asset.model = non_empty(model);
            mark_edit(&mut asset.field_provenance, "model");
        }
        if let Some(cm) = patch.candidate_model {
            asset.candidate_model = non_empty(cm);
            mark_edit(&mut asset.field_provenance, "candidate_model");
        }
        if let Some(serial) = patch.serial {
            asset.serial = non_empty(serial);
            mark_edit(&mut asset.field_provenance, "serial");
        }
        if let Some(st) = patch.identification_status {
            asset.identification_status = st;
            mark_edit(&mut asset.field_provenance, "identification_status");
        }
        if let Some(st) = patch.equipment_status {
            asset.equipment_status = st;
            mark_edit(&mut asset.field_provenance, "equipment_status");
        }
        if let Some(st) = patch.connectivity_status {
            asset.connectivity_status = st;
            mark_edit(&mut asset.field_provenance, "connectivity_status");
        }
        if let Some(rid) = patch.linked_resource_id {
            asset.linked_resource_id = non_empty(rid);
            if asset.linked_resource_id.is_some() && asset.connectivity_status == "not_connected" {
                asset.connectivity_status = "connected".into();
            }
            mark_edit(&mut asset.field_provenance, "linked_resource_id");
        }
        if let Some(inst) = patch.install_date {
            asset.install_date = non_empty(inst);
            mark_edit(&mut asset.field_provenance, "install_date");
        }
        if let Some(notes) = patch.sentinel_notes {
            asset.sentinel_notes = notes;
            mark_edit(&mut asset.field_provenance, "sentinel_notes");
        }
        if patch.clear_conflicts {
            asset.import_conflicts.clear();
        }
        asset.updated_at = now;

        let saved = self
            .store()
            .upsert_house_asset(&asset)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.asset_updated", json!({"asset_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn upsert_house_asset_spec(
        &self,
        actor: &ActorContext,
        asset_id: &str,
        input: UpsertHouseSpecInput,
    ) -> DomainResult<HouseAssetSpecification> {
        require_scope(actor, PermissionScope::Control)?;
        let _ = self
            .store()
            .get_house_asset(asset_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        let existing = self
            .store()
            .list_house_asset_specs(asset_id)
            .await
            .map_err(map_storage)?;
        let found = existing.iter().find(|s| s.spec_key == input.spec_key);
        let spec = HouseAssetSpecification {
            id: found
                .map(|s| s.id.clone())
                .unwrap_or_else(|| format!("spec-{}", uuid::Uuid::now_v7())),
            asset_id: asset_id.to_string(),
            spec_key: input.spec_key.trim().to_string(),
            value: input.value,
            unit: input.unit.and_then(non_empty),
            evidence_status: input.evidence_status,
            source_ref: input.source_ref.and_then(non_empty),
            provenance_kind: "user_edit".into(),
            user_modified: true,
            import_conflict: None,
            display_order: found
                .map(|s| s.display_order)
                .unwrap_or(existing.len() as i32),
            created_at: found.map(|s| s.created_at).unwrap_or(now),
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_asset_spec(&spec)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.asset_updated", json!({"asset_id": asset_id}))
            .await;
        Ok(saved)
    }

    pub async fn list_house_circuits(
        &self,
        actor: &ActorContext,
        panel_asset_id: Option<String>,
    ) -> DomainResult<Vec<HouseCircuit>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        self.store()
            .list_house_circuits(panel_asset_id)
            .await
            .map_err(map_storage)
    }

    pub async fn create_house_circuit(
        &self,
        actor: &ActorContext,
        input: CreateHouseCircuitInput,
    ) -> DomainResult<HouseCircuit> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let panel_id = input.panel_asset_id.trim().to_string();
        if panel_id.is_empty() {
            return Err(DomainError::Validation("panel_asset_id is required".into()));
        }
        let label = input.label_verbatim.trim().to_string();
        if label.is_empty() {
            return Err(DomainError::Validation("circuit label is required".into()));
        }
        let mut positions: Vec<i32> = input
            .positions
            .into_iter()
            .filter(|&p| p > 0 && p <= 84)
            .collect();
        positions.sort_unstable();
        positions.dedup();
        if positions.is_empty() {
            return Err(DomainError::Validation(
                "at least one valid breaker slot position (1–84) is required".into(),
            ));
        }
        let pole_count = input
            .pole_count
            .unwrap_or(positions.len() as i32)
            .clamp(1, 3);
        let id = format!("hcir-{}", uuid::Uuid::now_v7());
        let stable_key = format!(
            "manual:{panel_id}:{}",
            positions
                .iter()
                .map(i32::to_string)
                .collect::<Vec<_>>()
                .join("-")
        );
        let now = Utc::now();
        let circuit = HouseCircuit {
            id,
            source_record_id: None,
            stable_key,
            panel_asset_id: panel_id,
            positions,
            pole_count,
            label_verbatim: label,
            amperes: input.amperes.filter(|&a| a > 0),
            evidence_file: None,
            verification_status: input
                .verification_status
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "verified".into()),
            note: input.note.and_then(non_empty),
            load_notes: input.load_notes.and_then(non_empty),
            user_modified: true,
            import_conflict: None,
            extra_fields: json!({}),
            created_at: now,
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_circuit(&circuit)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.circuit_created", json!({"circuit_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn delete_house_circuit(
        &self,
        actor: &ActorContext,
        circuit_id: &str,
    ) -> DomainResult<bool> {
        require_scope(actor, PermissionScope::Control)?;
        let deleted = self
            .store()
            .delete_house_circuit(circuit_id)
            .await
            .map_err(map_storage)?;
        if deleted {
            self.emit_house_event("house.circuit_deleted", json!({"circuit_id": circuit_id}))
                .await;
        }
        Ok(deleted)
    }

    pub async fn update_house_circuit(
        &self,
        actor: &ActorContext,
        circuit_id: &str,
        patch: UpdateHouseCircuitInput,
    ) -> DomainResult<HouseCircuit> {
        require_scope(actor, PermissionScope::Control)?;
        let mut circuit = self
            .store()
            .get_house_circuit(circuit_id)
            .await
            .map_err(map_storage)?;
        if let Some(pos) = patch.positions {
            let mut clean: Vec<i32> = pos.into_iter().filter(|&p| p > 0 && p <= 84).collect();
            clean.sort_unstable();
            clean.dedup();
            if !clean.is_empty() {
                circuit.positions = clean;
            }
        }
        if let Some(poles) = patch.pole_count {
            circuit.pole_count = poles.clamp(1, 3);
        }
        if let Some(lbl) = patch.label_verbatim {
            circuit.label_verbatim = lbl;
        }
        if let Some(amps) = patch.amperes {
            circuit.amperes = if amps > 0 { Some(amps) } else { None };
        }
        if let Some(st) = patch.verification_status {
            circuit.verification_status = st;
        }
        if let Some(note) = patch.note {
            circuit.note = non_empty(note);
        }
        if let Some(load_notes) = patch.load_notes {
            circuit.load_notes = non_empty(load_notes);
        }
        circuit.user_modified = true;
        circuit.import_conflict = None;
        circuit.updated_at = Utc::now();
        let saved = self
            .store()
            .upsert_house_circuit(&circuit)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.circuit_updated", json!({"circuit_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn list_house_relationships(
        &self,
        actor: &ActorContext,
        entity_id: Option<String>,
        relationship_type: Option<String>,
    ) -> DomainResult<Vec<HouseRelationship>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        self.store()
            .list_house_relationships(entity_id, relationship_type)
            .await
            .map_err(map_storage)
    }

    pub async fn upsert_house_relationship(
        &self,
        actor: &ActorContext,
        input: UpsertHouseRelationshipInput,
    ) -> DomainResult<HouseRelationship> {
        require_scope(actor, PermissionScope::Control)?;
        let now = Utc::now();
        let rel = HouseRelationship {
            id: input
                .id
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("hrel-{}", uuid::Uuid::now_v7())),
            source_kind: input.source_kind,
            source_id: input.source_id,
            target_kind: input.target_kind,
            target_id: input.target_id,
            relationship_type: input.relationship_type,
            verification_status: input.verification_status,
            provenance: format!("user:{}", actor.label),
            evidence_ref: input.evidence_ref.and_then(non_empty),
            notes: input.notes.and_then(non_empty),
            user_modified: true,
            created_at: now,
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_relationship(&rel)
            .await
            .map_err(map_storage)?;
        self.emit_house_event(
            "house.relationship_updated",
            json!({"relationship_id": saved.id}),
        )
        .await;
        Ok(saved)
    }

    pub async fn delete_house_relationship(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .delete_house_relationship(id)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.relationship_deleted", json!({"relationship_id": id}))
            .await;
        Ok(())
    }

    pub async fn list_house_documents(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HouseDocument>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let roots = self.root_map().await?;
        let all_atts: HashMap<String, HouseAttachment> = self
            .store()
            .list_house_attachments(None)
            .await
            .map_err(map_storage)?
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect();
        let mut docs = self
            .store()
            .list_house_documents()
            .await
            .map_err(map_storage)?;
        for doc in &mut docs {
            doc.attachment_availability = doc
                .attachment_id
                .as_deref()
                .and_then(|id| all_atts.get(id))
                .map(|a| Self::compute_attachment_availability(a, &roots))
                .unwrap_or_else(|| "reference_only".into());
        }
        Ok(docs)
    }

    pub async fn list_house_attachments(
        &self,
        actor: &ActorContext,
        kind: Option<String>,
    ) -> DomainResult<Vec<HouseAttachment>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let roots = self.root_map().await?;
        let mut list = self
            .store()
            .list_house_attachments(kind)
            .await
            .map_err(map_storage)?;
        for att in &mut list {
            att.availability = Self::compute_attachment_availability(att, &roots);
        }
        Ok(list)
    }

    pub async fn list_house_maintenance_entries(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
    ) -> DomainResult<Vec<HouseMaintenanceEntry>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_maintenance_entries(asset_id, 100)
            .await
            .map_err(map_storage)
    }

    pub async fn create_house_maintenance_entry(
        &self,
        actor: &ActorContext,
        input: CreateMaintenanceEntryInput,
    ) -> DomainResult<HouseMaintenanceEntry> {
        require_scope(actor, PermissionScope::Control)?;
        let _ = self
            .store()
            .get_house_asset(&input.asset_id)
            .await
            .map_err(map_storage)?;
        if input.work_performed.trim().is_empty() {
            return Err(DomainError::Validation(
                "work_performed description is required".into(),
            ));
        }
        let now = Utc::now();
        let entry = HouseMaintenanceEntry {
            id: format!("hmaint-{}", uuid::Uuid::now_v7()),
            asset_id: input.asset_id,
            asset_name: None,
            service_date: input.service_date.and_then(non_empty),
            work_performed: input.work_performed.trim().to_string(),
            provider: input.provider.and_then(non_empty),
            cost_cents: input.cost_cents,
            notes: input.notes.and_then(non_empty),
            attachment_ids: input.attachment_ids,
            created_at: now,
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_maintenance_entry(&entry)
            .await
            .map_err(map_storage)?;
        self.emit_house_event(
            "house.maintenance_recorded",
            json!({"entry_id": saved.id, "asset_id": saved.asset_id}),
        )
        .await;
        Ok(saved)
    }

    pub async fn list_house_maintenance_tasks(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
    ) -> DomainResult<Vec<HouseMaintenanceTask>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_maintenance_tasks(asset_id)
            .await
            .map_err(map_storage)
    }

    pub async fn upsert_house_maintenance_task(
        &self,
        actor: &ActorContext,
        input: UpsertMaintenanceTaskInput,
    ) -> DomainResult<HouseMaintenanceTask> {
        require_scope(actor, PermissionScope::Control)?;
        let _ = self
            .store()
            .get_house_asset(&input.asset_id)
            .await
            .map_err(map_storage)?;
        if input.title.trim().is_empty() {
            return Err(DomainError::Validation("task title is required".into()));
        }
        let existing_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let existing = match existing_id.as_deref() {
            Some(id) => self
                .store()
                .get_house_maintenance_task(id)
                .await
                .map_err(map_storage)?,
            None => None,
        };

        let status = match input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some("active") | None => existing
                .as_ref()
                .map(|t| t.status.clone())
                .filter(|_| input.status.is_none())
                .unwrap_or_else(|| "active".into()),
            Some("paused") => "paused".into(),
            Some("completed") => "completed".into(),
            Some(other) => {
                return Err(DomainError::Validation(format!(
                    "invalid maintenance task status: {other}"
                )));
            }
        };

        let now = Utc::now();
        let parse_due = |raw: &str| -> Option<chrono::DateTime<Utc>> {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                return Some(dt.with_timezone(&Utc));
            }
            if let Ok(date) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                return date
                    .and_hms_opt(12, 0, 0)
                    .map(|ndt| chrono::DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc));
            }
            None
        };

        let next_due_at = match input.next_due_at.as_deref() {
            Some(raw) if raw.trim().is_empty() => None,
            Some(raw) => Some(parse_due(raw).ok_or_else(|| {
                DomainError::Validation(
                    "next_due_at must be YYYY-MM-DD or RFC3339 timestamp".into(),
                )
            })?),
            None => existing.as_ref().and_then(|t| t.next_due_at).or_else(|| {
                input
                    .recurrence_days
                    .filter(|&d| d > 0)
                    .map(|d| now + chrono::Duration::days(i64::from(d)))
            }),
        };

        let task = HouseMaintenanceTask {
            id: existing_id.unwrap_or_else(|| format!("htask-{}", uuid::Uuid::now_v7())),
            asset_id: input.asset_id,
            asset_name: None,
            title: input.title.trim().to_string(),
            description: input.description.and_then(non_empty),
            recurrence_days: input.recurrence_days.filter(|&d| d > 0),
            recurrence_rule: input.recurrence_rule.and_then(non_empty),
            last_completed_at: existing.as_ref().and_then(|t| t.last_completed_at),
            next_due_at,
            status,
            created_at: existing.as_ref().map(|t| t.created_at).unwrap_or(now),
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_maintenance_task(&task)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.task_updated", json!({"task_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn delete_house_maintenance_task(
        &self,
        actor: &ActorContext,
        task_id: &str,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        let deleted = self
            .store()
            .delete_house_maintenance_task(task_id)
            .await
            .map_err(map_storage)?;
        if !deleted {
            return Err(DomainError::NotFound(format!(
                "maintenance task {task_id} not found"
            )));
        }
        self.emit_house_event("house.task_deleted", json!({"task_id": task_id}))
            .await;
        Ok(())
    }

    /// One-tap completion for a recurring (or one-off) maintenance task:
    /// logs a service history entry and automatically advances `next_due_at` by `recurrence_days`.
    pub async fn complete_house_maintenance_task(
        &self,
        actor: &ActorContext,
        task_id: &str,
        input: CompleteMaintenanceTaskInput,
    ) -> DomainResult<CompleteMaintenanceTaskResult> {
        require_scope(actor, PermissionScope::Control)?;
        let mut task = self
            .store()
            .get_house_maintenance_task(task_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| {
                DomainError::NotFound(format!("maintenance task {task_id} not found"))
            })?;

        let now = Utc::now();
        let completion_dt = input
            .service_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .and_then(|d| d.and_hms_opt(12, 0, 0))
            .map(|ndt| chrono::DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc))
            .unwrap_or(now);
        let service_date = input
            .service_date
            .and_then(non_empty)
            .unwrap_or_else(|| completion_dt.format("%Y-%m-%d").to_string());

        let entry = HouseMaintenanceEntry {
            id: format!("hmaint-{}", uuid::Uuid::now_v7()),
            asset_id: task.asset_id.clone(),
            asset_name: task.asset_name.clone(),
            service_date: Some(service_date),
            work_performed: task.title.clone(),
            provider: input.provider.and_then(non_empty),
            cost_cents: input.cost_cents,
            notes: input.notes.and_then(non_empty),
            attachment_ids: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        let saved_entry = self
            .store()
            .upsert_house_maintenance_entry(&entry)
            .await
            .map_err(map_storage)?;

        task.last_completed_at = Some(completion_dt);
        task.updated_at = now;
        if let Some(days) = task.recurrence_days.filter(|&d| d > 0) {
            task.next_due_at = Some(completion_dt + chrono::Duration::days(i64::from(days)));
            task.status = "active".into();
        } else {
            task.next_due_at = None;
            task.status = "completed".into();
        }

        let saved_task = self
            .store()
            .upsert_house_maintenance_task(&task)
            .await
            .map_err(map_storage)?;

        self.emit_house_event(
            "house.maintenance_completed",
            json!({
                "task_id": saved_task.id,
                "entry_id": saved_entry.id,
                "asset_id": saved_task.asset_id,
                "title": saved_task.title,
            }),
        )
        .await;

        Ok(CompleteMaintenanceTaskResult {
            task: saved_task,
            entry: saved_entry,
        })
    }

    /// Background check called by the supervisor maintenance tick:
    /// sends a single grouped Web Push reminder during daytime hours (9 AM–8 PM local)
    /// when any active house maintenance task is overdue or due within 3 days, throttled
    /// to at most once every 3 days per task so it never nags.
    pub async fn maybe_dispatch_maintenance_reminders(&self) {
        use chrono::Timelike;
        let local_hour = chrono::Local::now().hour();
        if !(9..20).contains(&local_hour) {
            return;
        }
        let Ok(tasks) = self.store().list_house_maintenance_tasks(None).await else {
            return;
        };
        let now = Utc::now();
        let horizon = now + chrono::Duration::days(3);
        let due_tasks: Vec<HouseMaintenanceTask> = tasks
            .into_iter()
            .filter(|t| t.status == "active")
            .filter(|t| t.next_due_at.is_some_and(|d| d <= horizon))
            .collect();
        if due_tasks.is_empty() {
            return;
        }

        let mut sent_map: serde_json::Map<String, Value> = self
            .store()
            .get_preference("maintenance_reminder_last_sent")
            .await
            .ok()
            .flatten()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();

        let cooldown_cutoff = now - chrono::Duration::days(3);
        let mut to_notify: Vec<&HouseMaintenanceTask> = Vec::new();
        for t in &due_tasks {
            let recently_sent = sent_map
                .get(&t.id)
                .and_then(Value::as_str)
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .is_some_and(|ts| ts.with_timezone(&Utc) > cooldown_cutoff);
            if !recently_sent {
                to_notify.push(t);
            }
        }
        if to_notify.is_empty() {
            return;
        }

        let overdue_count = to_notify
            .iter()
            .filter(|t| t.next_due_at.is_some_and(|d| d < now))
            .count();
        let title = if overdue_count > 0 {
            format!("House Maintenance Overdue ({})", to_notify.len())
        } else if to_notify.len() == 1 {
            "House Maintenance Due Soon".to_string()
        } else {
            format!("House Maintenance Due ({})", to_notify.len())
        };
        let first = to_notify[0];
        let body = if to_notify.len() == 1 {
            format!("{}. Tap to mark done or log service.", first.title)
        } else {
            format!(
                "{} (+{} more). Tap to review upcoming tasks.",
                first.title,
                to_notify.len() - 1
            )
        };

        let payload = crate::pwa_service::PushNotificationPayload {
            title,
            body,
            url: "/house".into(),
            tag: "sentinel-house-maintenance".into(),
            badge_increment: 1,
            image: None,
            event_type: Some("house.maintenance_due".into()),
            resource_id: None,
            actions: vec![crate::pwa_service::PushNotificationAction {
                action: "open_house".into(),
                title: "View Tasks".into(),
                url: Some("/house".into()),
            }],
        };

        let delivered = self.dispatch_household_push(&payload).await;
        if delivered > 0 {
            let stamp = now.to_rfc3339();
            for t in &to_notify {
                sent_map.insert(t.id.clone(), Value::String(stamp.clone()));
            }
            let _ = self
                .store()
                .set_preference(
                    "maintenance_reminder_last_sent".to_string(),
                    Value::Object(sent_map),
                )
                .await;
            tracing::info!(
                tasks = to_notify.len(),
                delivered,
                "Dispatched house maintenance reminder push notification"
            );
        }
    }

    pub async fn list_house_questions(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
        system_id: Option<String>,
        status: Option<String>,
    ) -> DomainResult<Vec<HouseVerificationQuestion>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_questions(asset_id, system_id, status)
            .await
            .map_err(map_storage)
    }

    pub async fn resolve_house_question(
        &self,
        actor: &ActorContext,
        question_id: &str,
        input: ResolveQuestionInput,
    ) -> DomainResult<HouseVerificationQuestion> {
        require_scope(actor, PermissionScope::Control)?;
        let mut q = self
            .store()
            .get_house_question(question_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        q.status = input.status;
        q.resolution_answer = input.resolution_answer.and_then(non_empty);
        q.resolution_evidence_ref = input.resolution_evidence_ref.and_then(non_empty);
        q.resolved_at = if q.status == "resolved" {
            Some(now)
        } else {
            None
        };
        q.updated_at = now;
        let saved = self
            .store()
            .upsert_house_question(&q)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.question_updated", json!({"question_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn record_house_observation(
        &self,
        actor: &ActorContext,
        asset_id: &str,
        input: RecordObservationInput,
    ) -> DomainResult<HouseObservation> {
        require_scope(actor, PermissionScope::Control)?;
        let mut asset = self
            .store()
            .get_house_asset(asset_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        let obs = HouseObservation {
            id: format!("hobs-{}", uuid::Uuid::now_v7()),
            asset_id: asset.id.clone(),
            metric: input.metric.trim().to_string(),
            value: input.value,
            unit: input.unit.and_then(non_empty),
            source: input.source.trim().to_string(),
            quality: input.quality.unwrap_or_else(|| "good".into()),
            observed_at: now,
            stale: false,
            metadata: input.metadata.unwrap_or_else(|| json!({})),
        };
        let saved = self
            .store()
            .insert_house_observation(&obs)
            .await
            .map_err(map_storage)?;
        if asset.connectivity_status == "not_connected" {
            asset.connectivity_status = "connected".into();
            asset.updated_at = now;
            let _ = self.store().upsert_house_asset(&asset).await;
        }
        Ok(saved)
    }

    pub async fn search_house(
        &self,
        actor: &ActorContext,
        query: &str,
    ) -> DomainResult<HouseSearchResult> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(HouseSearchResult {
                assets: Vec::new(),
                circuits: Vec::new(),
                documents: Vec::new(),
                document_pages: Vec::new(),
                questions: Vec::new(),
            });
        }
        let ql = trimmed.to_ascii_lowercase();
        let assets = self
            .list_house_assets(actor, None, Some(trimmed.to_string()))
            .await?;
        let mut circuits = self
            .store()
            .list_house_circuits(None)
            .await
            .map_err(map_storage)?;
        circuits.retain(|c| {
            c.label_verbatim.to_ascii_lowercase().contains(&ql)
                || c.note
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || c.positions.iter().any(|p| p.to_string() == ql)
        });
        let mut documents = self.list_house_documents(actor).await?;
        documents.retain(|d| {
            d.title.to_ascii_lowercase().contains(&ql)
                || d.document_number
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || d.applicability
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || d.covered_models
                    .iter()
                    .any(|m| m.to_ascii_lowercase().contains(&ql))
        });
        let document_pages = self
            .store()
            .search_house_document_pages(trimmed, None, 25)
            .await
            .map_err(map_storage)?;
        let mut questions = self
            .store()
            .list_house_questions(None, None, None)
            .await
            .map_err(map_storage)?;
        questions.retain(|q| {
            q.question.to_ascii_lowercase().contains(&ql)
                || q.resolution_answer
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
        });

        Ok(HouseSearchResult {
            assets,
            circuits,
            documents,
            document_pages,
            questions,
        })
    }

    pub async fn search_house_manual_pages(
        &self,
        actor: &ActorContext,
        query: &str,
        document_id: Option<String>,
    ) -> DomainResult<Vec<HouseDocumentPageHit>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .search_house_document_pages(query, document_id, 30)
            .await
            .map_err(map_storage)
    }

    /// Reads extracted full page text for a House manual (for AI retrieval, MCP, and Markdown export).
    pub async fn get_house_document_pages(
        &self,
        actor: &ActorContext,
        document_id: &str,
        start_page: Option<i32>,
        end_page: Option<i32>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        let doc = self
            .store()
            .get_house_document(document_id)
            .await
            .map_err(map_storage)?;
        let pages = self
            .store()
            .list_house_document_pages(document_id, start_page, end_page)
            .await
            .map_err(map_storage)?;

        let mut md = String::new();
        md.push_str(&format!("# {}\n\n", doc.title));
        if let Some(num) = doc.document_number.as_deref() {
            md.push_str(&format!("- **Document #:** {num}\n"));
        }
        if !doc.covered_models.is_empty() {
            md.push_str(&format!(
                "- **Covered Models:** {}\n",
                doc.covered_models.join(", ")
            ));
        }
        if let Some(url) = doc.url.as_deref() {
            md.push_str(&format!("- **Source URL:** {url}\n"));
        }
        md.push_str(&format!("- **Status:** {}\n\n", doc.extracted_text_status));
        for (pnum, text) in &pages {
            if !text.trim().is_empty() {
                md.push_str(&format!("## Page {pnum}\n\n{text}\n\n"));
            }
        }

        let page_objs: Vec<Value> = pages
            .into_iter()
            .map(|(page_number, text_content)| {
                json!({
                    "page_number": page_number,
                    "text_content": text_content,
                })
            })
            .collect();

        Ok(json!({
            "document": doc,
            "returned_pages": page_objs.len(),
            "pages": page_objs,
            "markdown": md,
        }))
    }

    /// Downloads a PDF manual from a URL into Sentinel-managed storage and extracts every page for search & AI,
    /// OR saves a reference link when `download_pdf` is `false`.
    pub async fn import_house_manual_url(
        &self,
        actor: &ActorContext,
        input: ImportManualUrlInput,
    ) -> DomainResult<HouseDocument> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let raw_url = input.url.trim();
        let parsed = reqwest::Url::parse(raw_url)
            .map_err(|_| DomainError::Validation("invalid manual URL".into()))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(DomainError::Validation(
                "manual URL must use http:// or https://".into(),
            ));
        }
        if let Some(host) = parsed.host_str() {
            let hl = host.to_ascii_lowercase();
            if hl == "localhost"
                || hl == "127.0.0.1"
                || hl == "::1"
                || hl.starts_with("127.")
                || hl.starts_with("169.254.")
            {
                return Err(DomainError::Validation(
                    "loopback and link-local URLs are not allowed".into(),
                ));
            }
        }

        let inferred_name = parsed
            .path_segments()
            .and_then(|mut s| s.next_back())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("manual.pdf")
            .to_string();
        let fallback_title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                inferred_name
                    .trim_end_matches(".pdf")
                    .trim_end_matches(".PDF")
                    .replace(['_', '-'], " ")
            });

        let now = Utc::now();
        let download_pdf = input.download_pdf.unwrap_or(true);

        if !download_pdf {
            let doc_id = input
                .document_id
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("hdoc-{}", uuid::Uuid::now_v7()));
            let doc = HouseDocument {
                id: doc_id.clone(),
                source_record_id: None,
                source_id: None,
                title: fallback_title,
                document_number: None,
                publication_month: None,
                url: Some(raw_url.to_string()),
                archive_status: "reference_link_only".into(),
                match_scope: "exact_model".into(),
                applicability: input
                    .description
                    .and_then(non_empty)
                    .or_else(|| Some("Saved manufacturer reference link.".into())),
                archived_revision: None,
                owner_paperwork_revision: None,
                revision_match_to_owner_paperwork: None,
                covered_models: Vec::new(),
                host_type: parsed.host_str().map(str::to_string),
                checked_on: Some(now.format("%Y-%m-%d").to_string()),
                attachment_id: None,
                attachment_availability: "reference_only".into(),
                photo_evidence_ids: Vec::new(),
                page_count: None,
                extracted_text_status: "not_extracted".into(),
                linked_asset_ids: input.asset_id.clone().into_iter().collect(),
                extra_fields: json!({}),
                created_at: now,
                updated_at: now,
            };
            let saved = self
                .store()
                .upsert_house_document(&doc)
                .await
                .map_err(map_storage)?;
            if let Some(aid) = input.asset_id.as_deref().filter(|s| !s.trim().is_empty()) {
                let _ = self
                    .store()
                    .link_house_asset_document(aid, &doc_id, None)
                    .await;
            }
            return Ok(saved);
        }

        // Download PDF (bounded at 50 MiB and 40s timeout)
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(40))
            .user_agent("SentinelHouseVault/1.0")
            .build()
            .map_err(|e| DomainError::Internal(format!("HTTP client init failed: {e}")))?;
        let resp = client
            .get(raw_url)
            .send()
            .await
            .map_err(|e| DomainError::Internal(format!("failed fetching URL: {e}")))?;
        if !resp.status().is_success() {
            return Err(DomainError::Validation(format!(
                "remote server returned HTTP {}",
                resp.status().as_u16()
            )));
        }
        let max_bytes: usize = 50 * 1024 * 1024;
        if let Some(len) = resp.content_length()
            && len > max_bytes as u64
        {
            return Err(DomainError::Validation(
                "PDF exceeds 50 MiB download limit".into(),
            ));
        }
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| DomainError::Internal(format!("failed reading PDF body: {e}")))?;
        if bytes.is_empty() || bytes.len() > max_bytes {
            return Err(DomainError::Validation(
                "downloaded file must be between 1 byte and 50 MiB".into(),
            ));
        }
        let is_pdf = bytes.starts_with(b"%PDF-") || ct.contains("application/pdf");
        if !is_pdf {
            return Err(DomainError::Validation(
                "URL did not return a PDF file (tip: switch to 'Reference Link' mode for web pages, or paste the direct .pdf link)".into(),
            ));
        }

        let cfg = self.house_storage_config();
        let mut safe_name: String = inferred_name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if !safe_name.to_ascii_lowercase().ends_with(".pdf") {
            safe_name.push_str(".pdf");
        }
        let att_id = format!("hatt-{}", uuid::Uuid::now_v7());
        let rel_path = format!("uploads/{att_id}_{safe_name}");
        let rel_clean = validate_relative_path(&rel_path)?;
        let dest = cfg.managed_files_dir.join(&rel_clean);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| DomainError::Internal(format!("mkdir failed: {e}")))?;
        }
        let sha = hex::encode(Sha256::digest(&bytes));
        fs::write(&dest, &bytes)
            .map_err(|e| DomainError::Internal(format!("write failed: {e}")))?;

        let att = HouseAttachment {
            id: att_id.clone(),
            source_record_id: None,
            source_id: None,
            kind: "manual_pdf".into(),
            title: fallback_title.clone(),
            filename: safe_name,
            storage_root_id: Some("sentinel_managed".into()),
            root_relative_path: Some(rel_path),
            fallback_root_id: None,
            fallback_relative_path: None,
            mime_type: "application/pdf".into(),
            byte_size: Some(bytes.len() as i64),
            source_sha256: Some(sha.clone()),
            discovered_sha256: Some(sha),
            resolution_status: "managed".into(),
            availability: "available".into(),
            candidate_matches: Vec::new(),
            description: input.description.clone().and_then(non_empty),
            captured_at: None,
            reviewed_on: Some(now.format("%Y-%m-%d").to_string()),
            source_type: Some("url_import".into()),
            extra_fields: json!({ "source_url": raw_url }),
            created_at: now,
            updated_at: now,
        };
        let _ = self
            .store()
            .upsert_house_attachment(&att)
            .await
            .map_err(map_storage)?;

        // Upgrade existing doc if document_id was provided, otherwise create new
        let doc_id = if let Some(existing_id) = input
            .document_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let mut existing = self
                .store()
                .get_house_document(existing_id)
                .await
                .map_err(map_storage)?;
            existing.archive_status = "downloaded_original_pdf".into();
            existing.attachment_id = Some(att_id.clone());
            existing.attachment_availability = "available".into();
            existing.extracted_text_status = "pending".into();
            existing.checked_on = Some(now.format("%Y-%m-%d").to_string());
            existing.updated_at = now;
            self.store()
                .upsert_house_document(&existing)
                .await
                .map_err(map_storage)?;
            existing.id
        } else {
            let new_id = format!("hdoc-{}", uuid::Uuid::now_v7());
            let doc = HouseDocument {
                id: new_id.clone(),
                source_record_id: None,
                source_id: None,
                title: fallback_title,
                document_number: None,
                publication_month: None,
                url: Some(raw_url.to_string()),
                archive_status: "downloaded_original_pdf".into(),
                match_scope: "exact_model".into(),
                applicability: input
                    .description
                    .and_then(non_empty)
                    .or_else(|| Some("Archived PDF manual imported from URL.".into())),
                archived_revision: None,
                owner_paperwork_revision: None,
                revision_match_to_owner_paperwork: None,
                covered_models: Vec::new(),
                host_type: Some("sentinel_managed".into()),
                checked_on: Some(now.format("%Y-%m-%d").to_string()),
                attachment_id: Some(att_id.clone()),
                attachment_availability: "available".into(),
                photo_evidence_ids: Vec::new(),
                page_count: None,
                extracted_text_status: "pending".into(),
                linked_asset_ids: input.asset_id.clone().into_iter().collect(),
                extra_fields: json!({}),
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_document(&doc)
                .await
                .map_err(map_storage)?;
            new_id
        };

        if let Some(aid) = input.asset_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let _ = self
                .store()
                .link_house_asset_document(aid, &doc_id, None)
                .await;
            let _ = self
                .store()
                .link_house_asset_attachment(aid, &att_id, "manual_pdf", None, None)
                .await;
        }

        let _ = self.index_single_pdf_document(&doc_id, &dest).await;
        self.emit_house_event("house.manual_imported", json!({ "document_id": doc_id }))
            .await;

        let mut final_doc = self
            .store()
            .get_house_document(&doc_id)
            .await
            .map_err(map_storage)?;
        final_doc.attachment_availability = "available".into();
        Ok(final_doc)
    }

    /// Re-runs local PDF text extraction & page indexing for an archived manual.
    pub async fn reindex_house_document(
        &self,
        actor: &ActorContext,
        document_id: &str,
    ) -> DomainResult<HouseDocument> {
        require_scope(actor, PermissionScope::Control)?;
        let doc = self
            .store()
            .get_house_document(document_id)
            .await
            .map_err(map_storage)?;
        let att_id = doc.attachment_id.as_deref().ok_or_else(|| {
            DomainError::Validation("this manual does not have a local PDF file to index".into())
        })?;
        let (_, path) = self.resolve_house_attachment_file(actor, att_id).await?;
        let _ = self.index_single_pdf_document(document_id, &path).await?;
        let mut updated = self
            .store()
            .get_house_document(document_id)
            .await
            .map_err(map_storage)?;
        updated.attachment_availability = "available".into();
        Ok(updated)
    }

    /// Deletes a House manual document and its indexed text pages.
    pub async fn delete_house_document(
        &self,
        actor: &ActorContext,
        document_id: &str,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        let deleted = self
            .store()
            .delete_house_document(document_id)
            .await
            .map_err(map_storage)?;
        if !deleted {
            return Err(DomainError::NotFound(format!(
                "house document '{document_id}' not found"
            )));
        }
        Ok(())
    }

    /// Builds an AI-ready Markdown & structured JSON index of one manual or the entire House Manuals Vault.
    pub async fn export_house_manuals_ai_bundle(
        &self,
        actor: &ActorContext,
        document_id: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let assets = self
            .store()
            .list_house_assets(None)
            .await
            .map_err(map_storage)?;
        let asset_map: HashMap<String, &HouseAsset> =
            assets.iter().map(|a| (a.id.clone(), a)).collect();

        let docs = if let Some(did) = document_id.as_deref().filter(|s| !s.trim().is_empty()) {
            vec![
                self.store()
                    .get_house_document(did)
                    .await
                    .map_err(map_storage)?,
            ]
        } else {
            self.list_house_documents(actor).await?
        };

        let mut md = String::new();
        md.push_str("# Sentinel House Manuals — AI Knowledge Index\n\n");
        md.push_str(&format!(
            "Generated: {} · Manuals: {}\n\n",
            Utc::now().format("%Y-%m-%d %H:%M UTC"),
            docs.len()
        ));

        let mut total_indexed_pages = 0usize;
        let mut indexed_docs = 0usize;
        let mut json_docs = Vec::with_capacity(docs.len());

        for doc in &docs {
            let pages = self
                .store()
                .list_house_document_pages(&doc.id, None, None)
                .await
                .unwrap_or_default();
            let non_empty_pages: Vec<(i32, String)> = pages
                .into_iter()
                .filter(|(_, t)| !t.trim().is_empty())
                .collect();
            if !non_empty_pages.is_empty() {
                indexed_docs += 1;
                total_indexed_pages += non_empty_pages.len();
            }

            let linked_names: Vec<String> = doc
                .linked_asset_ids
                .iter()
                .filter_map(|aid| {
                    asset_map.get(aid).map(|a| {
                        let model = a
                            .model
                            .as_deref()
                            .or(a.candidate_model.as_deref())
                            .unwrap_or("");
                        if model.is_empty() {
                            a.name.clone()
                        } else {
                            format!("{} ({})", a.name, model)
                        }
                    })
                })
                .collect();

            md.push_str(&format!("## {}\n", doc.title));
            md.push_str(&format!("- **Document ID:** `{}`\n", doc.id));
            if !linked_names.is_empty() {
                md.push_str(&format!("- **Equipment:** {}\n", linked_names.join("; ")));
            }
            if let Some(num) = doc.document_number.as_deref() {
                md.push_str(&format!("- **Document #:** {num}\n"));
            }
            if !doc.covered_models.is_empty() {
                md.push_str(&format!(
                    "- **Covered Models:** {}\n",
                    doc.covered_models.join(", ")
                ));
            }
            if let Some(url) = doc.url.as_deref() {
                md.push_str(&format!("- **Source URL:** {url}\n"));
            }
            md.push_str(&format!(
                "- **Status:** {} ({} indexed pages)\n\n",
                doc.extracted_text_status,
                non_empty_pages.len()
            ));

            for (pnum, text) in &non_empty_pages {
                md.push_str(&format!("### {} — Page {}\n{}\n\n", doc.title, pnum, text));
            }

            json_docs.push(json!({
                "id": doc.id,
                "title": doc.title,
                "archive_status": doc.archive_status,
                "extracted_text_status": doc.extracted_text_status,
                "page_count": doc.page_count,
                "indexed_page_count": non_empty_pages.len(),
                "linked_equipment": linked_names,
                "covered_models": doc.covered_models,
                "url": doc.url,
            }));
        }

        Ok(json!({
            "total_documents": docs.len(),
            "indexed_documents": indexed_docs,
            "total_indexed_pages": total_indexed_pages,
            "mcp_tools": ["house_list_manuals", "house_search_manuals", "house_read_manual_pages"],
            "documents": json_docs,
            "markdown": md,
        }))
    }

    /// Uploads a new photo or document into the Sentinel-managed writable directory,
    /// links it to an optional asset, and extracts searchable text if it is a PDF.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_house_attachment(
        &self,
        actor: &ActorContext,
        filename: &str,
        mime_type: &str,
        bytes: Vec<u8>,
        asset_id: Option<String>,
        role: Option<String>,
        title: Option<String>,
        description: Option<String>,
    ) -> DomainResult<HouseAttachment> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let cfg = self.house_storage_config();
        if bytes.is_empty() || bytes.len() > cfg.max_upload_bytes {
            return Err(DomainError::Validation(format!(
                "file must be between 1 byte and {} bytes",
                cfg.max_upload_bytes
            )));
        }

        let safe_name: String = Path::new(filename)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "upload.bin".into())
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let att_id = format!("hatt-{}", uuid::Uuid::now_v7());
        let rel_path = format!("uploads/{att_id}_{safe_name}");
        let rel_clean = validate_relative_path(&rel_path)?;
        let dest = cfg.managed_files_dir.join(&rel_clean);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| DomainError::Internal(format!("mkdir failed: {e}")))?;
        }
        let sha = hex::encode(Sha256::digest(&bytes));
        fs::write(&dest, &bytes)
            .map_err(|e| DomainError::Internal(format!("write failed: {e}")))?;

        let guessed_mime = if mime_type.trim().is_empty() || mime_type == "application/octet-stream"
        {
            mime_guess::from_path(&safe_name)
                .first_or_octet_stream()
                .essence_str()
                .to_string()
        } else {
            mime_type.to_string()
        };
        let kind = if guessed_mime.starts_with("image/") {
            "photo"
        } else if guessed_mime == "application/pdf" {
            "manual_pdf"
        } else {
            "document"
        };
        let now = Utc::now();
        let att = HouseAttachment {
            id: att_id.clone(),
            source_record_id: None,
            source_id: None,
            kind: kind.into(),
            title: title
                .and_then(non_empty)
                .unwrap_or_else(|| safe_name.clone()),
            filename: safe_name.clone(),
            storage_root_id: Some("sentinel_managed".into()),
            root_relative_path: Some(rel_path),
            fallback_root_id: None,
            fallback_relative_path: None,
            mime_type: guessed_mime.clone(),
            byte_size: Some(bytes.len() as i64),
            source_sha256: Some(sha.clone()),
            discovered_sha256: Some(sha),
            resolution_status: "managed".into(),
            availability: "available".into(),
            candidate_matches: Vec::new(),
            description: description.and_then(non_empty),
            captured_at: None,
            reviewed_on: Some(now.format("%Y-%m-%d").to_string()),
            source_type: Some("user_upload".into()),
            extra_fields: json!({}),
            created_at: now,
            updated_at: now,
        };
        let mut saved = self
            .store()
            .upsert_house_attachment(&att)
            .await
            .map_err(map_storage)?;
        saved.availability = "available".into();

        if let Some(aid) = asset_id.as_deref() {
            let _ = self
                .store()
                .link_house_asset_attachment(
                    aid,
                    &saved.id,
                    role.as_deref().unwrap_or(if kind == "photo" {
                        "photo_evidence"
                    } else {
                        "general"
                    }),
                    None,
                    None,
                )
                .await;
        }

        // If uploaded file is a PDF, also register as a searchable HouseDocument
        if guessed_mime == "application/pdf" {
            let doc_id = format!("hdoc-{}", uuid::Uuid::now_v7());
            let doc = HouseDocument {
                id: doc_id.clone(),
                source_record_id: None,
                source_id: None,
                title: saved.title.clone(),
                document_number: None,
                publication_month: None,
                url: None,
                archive_status: "user_uploaded".into(),
                match_scope: "exact_model".into(),
                applicability: Some("User-uploaded PDF document.".into()),
                archived_revision: None,
                owner_paperwork_revision: None,
                revision_match_to_owner_paperwork: None,
                covered_models: Vec::new(),
                host_type: Some("sentinel_managed".into()),
                checked_on: Some(now.format("%Y-%m-%d").to_string()),
                attachment_id: Some(saved.id.clone()),
                attachment_availability: "available".into(),
                photo_evidence_ids: Vec::new(),
                page_count: None,
                extracted_text_status: "pending".into(),
                linked_asset_ids: asset_id.clone().into_iter().collect(),
                extra_fields: json!({}),
                created_at: now,
                updated_at: now,
            };
            let _ = self.store().upsert_house_document(&doc).await;
            if let Some(aid) = asset_id.as_deref() {
                let _ = self
                    .store()
                    .link_house_asset_document(aid, &doc_id, None)
                    .await;
            }
            let _ = self.index_single_pdf_document(&doc_id, &dest).await;
        }

        self.emit_house_event("house.attachment_added", json!({"attachment_id": saved.id}))
            .await;
        Ok(saved)
    }

    /// Explicitly resolves an ambiguous or candidate-mismatched attachment to a user-selected file inside a storage root.
    pub async fn resolve_house_attachment_choice(
        &self,
        actor: &ActorContext,
        attachment_id: &str,
        input: ResolveAttachmentInput,
    ) -> DomainResult<HouseAttachment> {
        require_scope(actor, PermissionScope::Control)?;
        let mut att = self
            .store()
            .get_house_attachment(attachment_id)
            .await
            .map_err(map_storage)?;
        let root = self
            .store()
            .get_house_storage_root(&input.storage_root_id)
            .await
            .map_err(map_storage)?;
        let root_path = root.configured_path.as_deref().ok_or_else(|| {
            DomainError::Validation(format!("storage root '{}' is not configured", root.id))
        })?;
        let canon =
            resolve_contained_existing_file(Path::new(root_path), &input.root_relative_path)?;
        let (sha, sz) = sha256_file(&canon)?;
        let exact = att
            .source_sha256
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case(&sha));

        att.storage_root_id = Some(root.id);
        att.root_relative_path = Some(input.root_relative_path);
        att.discovered_sha256 = Some(sha);
        att.byte_size = Some(sz as i64);
        att.resolution_status = if exact {
            "matched_exact".into()
        } else {
            "user_confirmed_hash_differs".into()
        };
        att.updated_at = Utc::now();
        let mut saved = self
            .store()
            .upsert_house_attachment(&att)
            .await
            .map_err(map_storage)?;
        let roots = self.root_map().await?;
        saved.availability = Self::compute_attachment_availability(&saved, &roots);
        Ok(saved)
    }

    /// Scans ONLY the explicitly configured `nas_photos` root and updates photo resolution statuses
    /// without ever deleting assets or silently choosing among duplicate filenames.
    pub async fn rescan_house_nas_photos(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let nas_root = self
            .store()
            .get_house_storage_root("nas_photos")
            .await
            .map_err(map_storage)?;
        let Some(nas_path_str) = nas_root
            .configured_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(json!({
                "status": "root_unconfigured",
                "matched_exact": 0,
                "candidate_hash_differs": 0,
                "ambiguous": 0,
                "missing": 0,
            }));
        };
        let nas_path = PathBuf::from(nas_path_str);
        if !nas_path.is_dir() {
            return Ok(json!({
                "status": "root_unavailable",
                "configured_path": nas_path_str,
                "matched_exact": 0,
                "candidate_hash_differs": 0,
                "ambiguous": 0,
                "missing": 0,
            }));
        }

        let index = tokio::task::spawn_blocking(move || index_root_files_safely(&nas_path))
            .await
            .map_err(|e| DomainError::Internal(format!("NAS scan worker failed: {e}")))??;

        let photos = self
            .store()
            .list_house_attachments(Some("photo".into()))
            .await
            .map_err(map_storage)?;

        let mut matched_exact = 0usize;
        let mut candidate_hash_differs = 0usize;
        let mut ambiguous = 0usize;
        let mut missing = 0usize;

        for mut photo in photos {
            if photo.resolution_status == "managed"
                || photo.resolution_status == "user_confirmed_hash_differs"
            {
                continue;
            }
            let res = resolve_photo_from_index(
                &index,
                photo.root_relative_path.as_deref(),
                &photo.filename,
                photo.source_sha256.as_deref(),
            );
            match res.resolution_status.as_str() {
                "matched_exact" => {
                    matched_exact += 1;
                    photo.storage_root_id = Some("nas_photos".into());
                    photo.root_relative_path = res.matched_relative_path;
                    photo.discovered_sha256 = res.discovered_sha256;
                    if let Some(sz) = res.byte_size {
                        photo.byte_size = Some(sz);
                    }
                    photo.resolution_status = "matched_exact".into();
                    photo.candidate_matches = res.candidates;
                }
                "candidate_hash_differs" => {
                    candidate_hash_differs += 1;
                    photo.storage_root_id = Some("nas_photos".into());
                    photo.root_relative_path = res.matched_relative_path;
                    photo.discovered_sha256 = res.discovered_sha256;
                    if let Some(sz) = res.byte_size {
                        photo.byte_size = Some(sz);
                    }
                    photo.resolution_status = "candidate_hash_differs".into();
                    photo.candidate_matches = res.candidates;
                }
                "ambiguous" => {
                    ambiguous += 1;
                    photo.storage_root_id = Some("nas_photos".into());
                    photo.root_relative_path = None;
                    photo.discovered_sha256 = None;
                    photo.resolution_status = "ambiguous".into();
                    photo.candidate_matches = res.candidates;
                }
                _ => {
                    missing += 1;
                    photo.storage_root_id = Some("nas_photos".into());
                    photo.root_relative_path = None;
                    photo.discovered_sha256 = None;
                    photo.candidate_matches = Vec::new();
                    photo.resolution_status = if photo.fallback_relative_path.is_some() {
                        "bundle_fallback".into()
                    } else {
                        "missing".into()
                    };
                }
            }
            photo.updated_at = Utc::now();
            let _ = self.store().upsert_house_attachment(&photo).await;
        }

        self.emit_house_event(
            "house.nas_rescanned",
            json!({
                "matched_exact": matched_exact,
                "candidate_hash_differs": candidate_hash_differs,
                "ambiguous": ambiguous,
                "missing": missing,
            }),
        )
        .await;

        Ok(json!({
            "status": "ok",
            "matched_exact": matched_exact,
            "candidate_hash_differs": candidate_hash_differs,
            "ambiguous": ambiguous,
            "missing": missing,
        }))
    }

    async fn index_single_pdf_document(
        &self,
        document_id: &str,
        pdf_path: &Path,
    ) -> DomainResult<usize> {
        let path_owned = pdf_path.to_path_buf();
        let pages_res = tokio::task::spawn_blocking(move || extract_pdf_pages_text(&path_owned))
            .await
            .map_err(|e| DomainError::Internal(format!("PDF extraction worker failed: {e}")))?;

        match pages_res {
            Ok(pages) => {
                let non_empty = pages.iter().filter(|(_, t)| !t.is_empty()).count();
                let status = if non_empty > 0 {
                    "indexed"
                } else {
                    "no_embedded_text"
                };
                self.store()
                    .replace_house_document_pages(document_id, pages, status)
                    .await
                    .map_err(map_storage)
            }
            Err(err) => {
                tracing::warn!(document_id, error = %err, "PDF text extraction failed");
                let _ = self
                    .store()
                    .replace_house_document_pages(document_id, Vec::new(), "extraction_failed")
                    .await;
                Ok(0)
            }
        }
    }

    /// Stages and validates a House inventory JSON payload (without committing mutations yet)
    /// so conflicts, unresolved references, and counts can be reviewed before commit.
    pub async fn stage_house_inventory_json(
        &self,
        actor: &ActorContext,
        raw_json: &str,
        bundle_filename: Option<String>,
        bundle_extracted_dir: Option<&Path>,
    ) -> DomainResult<StageImportPreview> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let parsed: Value = serde_json::from_str(raw_json)
            .map_err(|e| DomainError::Validation(format!("invalid house inventory JSON: {e}")))?;

        let source_record_id = parsed
            .get("record_id")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| DomainError::Validation("inventory missing 'record_id'".into()))?
            .to_string();
        let schema_version = parsed
            .get("schema_version")
            .and_then(Value::as_str)
            .unwrap_or("0.1.0")
            .to_string();
        let revision = parsed.get("revision").and_then(Value::as_i64).unwrap_or(1) as i32;
        let title = parsed
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("House Equipment Inventory")
            .to_string();
        let reviewed_on = parsed
            .get("reviewed_on")
            .and_then(Value::as_str)
            .map(str::to_string);
        let scope = parsed
            .get("scope")
            .and_then(Value::as_str)
            .map(str::to_string);

        let assets_arr = parsed
            .get("assets")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let circuits_arr = parsed
            .get("circuits")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let photos_arr = parsed
            .get("photos")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let docs_arr = parsed
            .get("documents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let open_q_arr = parsed
            .get("open_questions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let known_photo_ids: HashSet<String> = photos_arr
            .iter()
            .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        let known_doc_ids: HashSet<String> = docs_arr
            .iter()
            .filter_map(|d| d.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        let known_asset_ids: HashSet<String> = assets_arr
            .iter()
            .filter_map(|a| a.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();

        let mut unresolved_refs: Vec<Value> = Vec::new();
        let mut conflicts: Vec<Value> = Vec::new();
        let mut assets_new = 0usize;
        let mut assets_existing = 0usize;

        for a in &assets_arr {
            let sid = a.get("id").and_then(Value::as_str).unwrap_or("");
            if sid.is_empty() {
                continue;
            }
            if let Some(existing) = self
                .store()
                .find_house_asset_by_source(&source_record_id, sid)
                .await
                .map_err(map_storage)?
            {
                assets_existing += 1;
                detect_asset_conflicts(&existing, a, &source_record_id, revision, &mut conflicts);
            } else {
                assets_new += 1;
            }
            if let Some(refs) = a.get("photo_evidence").and_then(Value::as_array) {
                for r in refs.iter().filter_map(Value::as_str) {
                    if !known_photo_ids.contains(r) {
                        unresolved_refs.push(json!({
                            "kind": "photo_evidence",
                            "asset_id": sid,
                            "reference": r,
                        }));
                    }
                }
            }
            if let Some(refs) = a.get("manual_refs").and_then(Value::as_array) {
                for r in refs.iter().filter_map(Value::as_str) {
                    if !known_doc_ids.contains(r) {
                        unresolved_refs.push(json!({
                            "kind": "manual_ref",
                            "asset_id": sid,
                            "reference": r,
                        }));
                    }
                }
            }
        }

        let mut circuits_new = 0usize;
        for c in &circuits_arr {
            let panel_id = c.get("panel_id").and_then(Value::as_str).unwrap_or("");
            if !known_asset_ids.contains(panel_id) {
                unresolved_refs.push(json!({
                    "kind": "circuit_panel",
                    "panel_id": panel_id,
                    "label": c.get("label_verbatim"),
                }));
            }
            let positions: Vec<i32> = c
                .get("positions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_i64().map(|n| n as i32))
                        .collect()
                })
                .unwrap_or_default();
            let sk = circuit_stable_key(&source_record_id, panel_id, &positions);
            if self
                .store()
                .find_house_circuit_by_stable_key(&sk)
                .await
                .map_err(map_storage)?
                .is_none()
            {
                circuits_new += 1;
            }
        }

        let mut bundle_pdfs_present = 0usize;
        let mut bundle_photos_present = 0usize;
        if let Some(dir) = bundle_extracted_dir {
            for d in &docs_arr {
                if let Some(rel) = d.get("relative_path").and_then(Value::as_str)
                    && resolve_contained_existing_file(dir, rel).is_ok()
                {
                    bundle_pdfs_present += 1;
                }
            }
            for p in &photos_arr {
                if let Some(rel) = p.get("relative_path").and_then(Value::as_str)
                    && resolve_contained_existing_file(dir, rel).is_ok()
                {
                    bundle_photos_present += 1;
                }
            }
        }

        let file_availability = json!({
            "bundle_pdfs_present": bundle_pdfs_present,
            "bundle_photos_present": bundle_photos_present,
            "nas_root_availability": self
                .root_map()
                .await?
                .get("nas_photos")
                .map(|r| r.availability.clone())
                .unwrap_or_else(|| "unconfigured".into()),
        });

        let summary = json!({
            "assets_total": assets_arr.len(),
            "assets_new": assets_new,
            "assets_existing": assets_existing,
            "circuits_total": circuits_arr.len(),
            "circuits_new": circuits_new,
            "photos_total": photos_arr.len(),
            "documents_total": docs_arr.len(),
            "open_questions_total": open_q_arr.len(),
            "file_availability": file_availability,
        });

        let run_id = format!("himp-{}", uuid::Uuid::now_v7());
        let now = Utc::now();
        let _ = self
            .store()
            .save_house_import_run(NewHouseImportRun {
                id: run_id.clone(),
                source_record_id: source_record_id.clone(),
                schema_version: schema_version.clone(),
                revision,
                reviewed_on,
                title: title.clone(),
                scope,
                bundle_filename,
                status: "staged".into(),
                raw_snapshot_json: raw_json.to_string(),
                property_context_json: serde_json::to_string(
                    parsed.get("property_context").unwrap_or(&json!({})),
                )
                .unwrap_or_else(|_| "{}".into()),
                evidence_rules_json: serde_json::to_string(
                    parsed.get("evidence_rules").unwrap_or(&json!({})),
                )
                .unwrap_or_else(|_| "{}".into()),
                calculations_json: serde_json::to_string(
                    parsed.get("calculations").unwrap_or(&json!([])),
                )
                .unwrap_or_else(|_| "[]".into()),
                integration_plan_json: serde_json::to_string(
                    parsed.get("integration_plan").unwrap_or(&json!({})),
                )
                .unwrap_or_else(|_| "{}".into()),
                summary_json: serde_json::to_string(&summary).unwrap_or_else(|_| "{}".into()),
                conflicts_json: serde_json::to_string(&conflicts).unwrap_or_else(|_| "[]".into()),
                unresolved_refs_json: serde_json::to_string(&unresolved_refs)
                    .unwrap_or_else(|_| "[]".into()),
                created_at: now,
                committed_at: None,
            })
            .await
            .map_err(map_storage)?;

        Ok(StageImportPreview {
            import_run_id: run_id,
            source_record_id,
            schema_version,
            revision,
            title,
            assets_total: assets_arr.len(),
            assets_new,
            assets_existing,
            circuits_total: circuits_arr.len(),
            circuits_new,
            photos_total: photos_arr.len(),
            documents_total: docs_arr.len(),
            questions_total: open_q_arr.len(),
            conflicts,
            unresolved_refs,
            file_availability,
        })
    }

    /// Commits a previously staged import run into relational House tables, preserving user edits,
    /// recording conflicts visibly, indexing archived PDFs, and resolving NAS photos if configured.
    pub async fn commit_house_import(
        &self,
        actor: &ActorContext,
        import_run_id: &str,
        bundle_record_subdir: Option<&str>,
    ) -> DomainResult<HouseImportRunSummary> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let (run_summary, raw_json) = self
            .store()
            .get_house_import_run_raw(import_run_id)
            .await
            .map_err(map_storage)?;
        let parsed: Value = serde_json::from_str(&raw_json)
            .map_err(|e| DomainError::Validation(format!("corrupt staged JSON: {e}")))?;

        let source_record_id = run_summary.source_record_id.clone();
        let revision = run_summary.revision;
        let now = Utc::now();
        let bundle_base_dir = self
            .house_storage_config()
            .managed_files_dir
            .join("bundles");
        let record_subdir = bundle_record_subdir.unwrap_or(source_record_id.as_str());

        let mut conflicts_recorded: Vec<Value> = Vec::new();
        let mut unresolved_refs: Vec<Value> = Vec::new();

        // 1. Photos -> house_attachments (preserving source_sha256 & optional bundle fallback)
        let mut photo_id_map: HashMap<String, String> = HashMap::new();
        if let Some(photos) = parsed.get("photos").and_then(Value::as_array) {
            for p in photos {
                let Some(src_id) = p.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let filename = p
                    .get("filename")
                    .and_then(Value::as_str)
                    .unwrap_or(src_id)
                    .to_string();
                let rel_in_bundle = p
                    .get("relative_path")
                    .and_then(Value::as_str)
                    .map(|r| format!("{record_subdir}/{r}"));
                let fallback_exists = rel_in_bundle
                    .as_deref()
                    .is_some_and(|r| resolve_contained_existing_file(&bundle_base_dir, r).is_ok());

                let existing = self
                    .store()
                    .find_house_attachment_by_source(&source_record_id, src_id)
                    .await
                    .map_err(map_storage)?;
                let att_id = existing
                    .as_ref()
                    .map(|a| a.id.clone())
                    .unwrap_or_else(|| format!("hatt-{}", uuid::Uuid::now_v7()));

                let source_sha = p.get("sha256").and_then(Value::as_str).map(str::to_string);
                let fallback_size = if fallback_exists {
                    rel_in_bundle
                        .as_deref()
                        .and_then(|r| resolve_contained_existing_file(&bundle_base_dir, r).ok())
                        .and_then(|fp| fs::metadata(fp).ok())
                        .map(|m| m.len() as i64)
                } else {
                    None
                };
                let att = HouseAttachment {
                    id: att_id.clone(),
                    source_record_id: Some(source_record_id.clone()),
                    source_id: Some(src_id.to_string()),
                    kind: "photo".into(),
                    title: p
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or(&filename)
                        .to_string(),
                    filename: filename.clone(),
                    storage_root_id: existing
                        .as_ref()
                        .and_then(|e| e.storage_root_id.clone())
                        .or_else(|| Some("nas_photos".into())),
                    root_relative_path: existing
                        .as_ref()
                        .and_then(|e| e.root_relative_path.clone()),
                    fallback_root_id: if fallback_exists {
                        Some("bundle_archive".into())
                    } else {
                        existing.as_ref().and_then(|e| e.fallback_root_id.clone())
                    },
                    fallback_relative_path: if fallback_exists {
                        rel_in_bundle
                    } else {
                        existing
                            .as_ref()
                            .and_then(|e| e.fallback_relative_path.clone())
                    },
                    mime_type: mime_guess::from_path(&filename)
                        .first_or_octet_stream()
                        .essence_str()
                        .to_string(),
                    byte_size: existing
                        .as_ref()
                        .and_then(|e| e.byte_size)
                        .or(fallback_size),
                    source_sha256: source_sha,
                    discovered_sha256: existing.as_ref().and_then(|e| e.discovered_sha256.clone()),
                    resolution_status: existing
                        .as_ref()
                        .map(|e| e.resolution_status.clone())
                        .unwrap_or_else(|| {
                            if fallback_exists {
                                "bundle_fallback".into()
                            } else {
                                "missing".into()
                            }
                        }),
                    availability: "unknown".into(),
                    candidate_matches: existing
                        .as_ref()
                        .map(|e| e.candidate_matches.clone())
                        .unwrap_or_default(),
                    description: p
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    captured_at: p
                        .get("captured_at")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    reviewed_on: p
                        .get("reviewed_on")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    source_type: p
                        .get("source_type")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    extra_fields: collect_extra_fields(
                        p,
                        &[
                            "id",
                            "filename",
                            "relative_path",
                            "description",
                            "sha256",
                            "captured_at",
                            "reviewed_on",
                            "source_type",
                        ],
                    ),
                    created_at: existing.as_ref().map(|e| e.created_at).unwrap_or(now),
                    updated_at: now,
                };
                let saved = self
                    .store()
                    .upsert_house_attachment(&att)
                    .await
                    .map_err(map_storage)?;
                photo_id_map.insert(src_id.to_string(), saved.id);
            }
        }

        // 2. Documents -> house_documents + archived PDF attachments + PDF page text extraction
        let mut doc_id_map: HashMap<String, String> = HashMap::new();
        let mut pdfs_to_index: Vec<(String, PathBuf)> = Vec::new();
        if let Some(docs) = parsed.get("documents").and_then(Value::as_array) {
            for d in docs {
                let Some(src_id) = d.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let existing = self
                    .store()
                    .find_house_document_by_source(&source_record_id, src_id)
                    .await
                    .map_err(map_storage)?;
                let doc_id = existing
                    .as_ref()
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| format!("hdoc-{}", uuid::Uuid::now_v7()));

                let archive_status = d
                    .get("archive_status")
                    .and_then(Value::as_str)
                    .unwrap_or("reference_link_only")
                    .to_string();
                let mut linked_att_id = existing.as_ref().and_then(|e| e.attachment_id.clone());

                if let Some(rel) = d.get("relative_path").and_then(Value::as_str) {
                    let bundle_rel = format!("{record_subdir}/{rel}");
                    let filename = d
                        .get("local_filename")
                        .and_then(Value::as_str)
                        .or_else(|| Path::new(rel).file_name().and_then(|n| n.to_str()))
                        .unwrap_or("manual.pdf")
                        .to_string();
                    let resolved_pdf =
                        resolve_contained_existing_file(&bundle_base_dir, &bundle_rel).ok();
                    let existing_att = self
                        .store()
                        .find_house_attachment_by_source(
                            &source_record_id,
                            &format!("doc:{src_id}"),
                        )
                        .await
                        .map_err(map_storage)?;
                    let att_id = existing_att
                        .as_ref()
                        .map(|a| a.id.clone())
                        .or_else(|| linked_att_id.clone())
                        .unwrap_or_else(|| format!("hatt-{}", uuid::Uuid::now_v7()));
                    let discovered_sha = resolved_pdf
                        .as_ref()
                        .and_then(|p| sha256_file(p).ok())
                        .map(|(s, _)| s);
                    let att = HouseAttachment {
                        id: att_id.clone(),
                        source_record_id: Some(source_record_id.clone()),
                        source_id: Some(format!("doc:{src_id}")),
                        kind: "manual_pdf".into(),
                        title: d
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or(&filename)
                            .to_string(),
                        filename,
                        storage_root_id: Some("bundle_archive".into()),
                        root_relative_path: Some(bundle_rel),
                        fallback_root_id: None,
                        fallback_relative_path: None,
                        mime_type: "application/pdf".into(),
                        byte_size: d.get("bytes").and_then(Value::as_i64),
                        source_sha256: d.get("sha256").and_then(Value::as_str).map(str::to_string),
                        discovered_sha256: discovered_sha,
                        resolution_status: if resolved_pdf.is_some() {
                            "matched_exact".into()
                        } else {
                            "missing".into()
                        },
                        availability: "unknown".into(),
                        candidate_matches: Vec::new(),
                        description: d
                            .get("applicability")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        captured_at: None,
                        reviewed_on: d
                            .get("checked_on")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        source_type: Some("bundle_manual".into()),
                        extra_fields: json!({}),
                        created_at: existing_att.as_ref().map(|e| e.created_at).unwrap_or(now),
                        updated_at: now,
                    };
                    let saved_att = self
                        .store()
                        .upsert_house_attachment(&att)
                        .await
                        .map_err(map_storage)?;
                    linked_att_id = Some(saved_att.id);
                    if let Some(pdf_path) = resolved_pdf {
                        pdfs_to_index.push((doc_id.clone(), pdf_path));
                    } else {
                        unresolved_refs.push(json!({
                            "kind": "manual_pdf_missing",
                            "document_id": src_id,
                            "relative_path": rel,
                        }));
                    }
                }

                let photo_ev_ids: Vec<String> = d
                    .get("photo_evidence")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|pid| {
                                photo_id_map
                                    .get(pid)
                                    .cloned()
                                    .unwrap_or_else(|| pid.to_string())
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let doc = HouseDocument {
                    id: doc_id.clone(),
                    source_record_id: Some(source_record_id.clone()),
                    source_id: Some(src_id.to_string()),
                    title: d
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or(src_id)
                        .to_string(),
                    document_number: d
                        .get("document_number")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    publication_month: d
                        .get("publication_month")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    url: d.get("url").and_then(Value::as_str).map(str::to_string),
                    archive_status,
                    match_scope: classify_document_match_scope(d),
                    applicability: d
                        .get("applicability")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    archived_revision: infer_archived_revision(d),
                    owner_paperwork_revision: d
                        .get("owner_paperwork_revision")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    revision_match_to_owner_paperwork: d
                        .get("revision_match_to_owner_paperwork")
                        .and_then(Value::as_bool),
                    covered_models: d
                        .get("covered_models")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    host_type: d
                        .get("host_type")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    checked_on: d
                        .get("checked_on")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    attachment_id: linked_att_id,
                    attachment_availability: "unknown".into(),
                    photo_evidence_ids: photo_ev_ids,
                    page_count: d
                        .get("page_count")
                        .and_then(Value::as_i64)
                        .map(|n| n as i32),
                    extracted_text_status: existing
                        .as_ref()
                        .map(|e| e.extracted_text_status.clone())
                        .unwrap_or_else(|| "not_extracted".into()),
                    linked_asset_ids: Vec::new(),
                    extra_fields: collect_extra_fields(
                        d,
                        &[
                            "id",
                            "title",
                            "document_number",
                            "publication_month",
                            "url",
                            "archive_status",
                            "applicability",
                            "owner_paperwork_revision",
                            "revision_match_to_owner_paperwork",
                            "covered_models",
                            "host_type",
                            "checked_on",
                            "photo_evidence",
                            "page_count",
                            "local_filename",
                            "relative_path",
                            "sha256",
                            "bytes",
                        ],
                    ),
                    created_at: existing.as_ref().map(|e| e.created_at).unwrap_or(now),
                    updated_at: now,
                };
                let saved_doc = self
                    .store()
                    .upsert_house_document(&doc)
                    .await
                    .map_err(map_storage)?;
                doc_id_map.insert(src_id.to_string(), saved_doc.id);
            }
        }

        // 3. Assets, Specifications, Asset Attachments, Asset Documents, and Asset Unknowns
        let mut asset_id_map: HashMap<String, String> = HashMap::new();
        if let Some(assets) = parsed.get("assets").and_then(Value::as_array) {
            for a in assets {
                let Some(src_id) = a.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let category = a
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("electrical")
                    .to_string();
                let system_id = category_to_system_id(&category).to_string();
                let incoming_loc = a
                    .get("location")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let loc_id = if let Some(ref l) = incoming_loc {
                    Some(
                        self.store()
                            .ensure_house_location(l)
                            .await
                            .map_err(map_storage)?
                            .id,
                    )
                } else {
                    None
                };

                let existing = self
                    .store()
                    .find_house_asset_by_source(&source_record_id, src_id)
                    .await
                    .map_err(map_storage)?;

                let incoming_name = a
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(src_id)
                    .to_string();
                let incoming_mfg = a
                    .get("manufacturer")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let incoming_model = a.get("model").and_then(Value::as_str).map(str::to_string);
                let incoming_cand = a
                    .get("candidate_model")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let incoming_serial = a.get("serial").and_then(Value::as_str).map(str::to_string);
                let incoming_ident = a
                    .get("identification_status")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                let unknowns_vec: Vec<String> = a
                    .get("unknowns")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let default_equip_status = if incoming_ident == "unknown"
                    || incoming_ident == "tentative"
                    || !unknowns_vec.is_empty()
                {
                    "needs_verification"
                } else {
                    "documented"
                };

                let sentinel_notes: Vec<String> = a
                    .get("sentinel_notes")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let config_notes: Vec<Value> = a
                    .get("configuration_notes")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                let mut asset = if let Some(mut ex) = existing {
                    // Preserve user-edited fields and surface conflicts instead of overwriting!
                    merge_string_field(
                        &mut ex.name,
                        incoming_name,
                        "name",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    merge_opt_field(
                        &mut ex.manufacturer,
                        incoming_mfg,
                        "manufacturer",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    merge_opt_field(
                        &mut ex.model,
                        incoming_model,
                        "model",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    merge_opt_field(
                        &mut ex.candidate_model,
                        incoming_cand,
                        "candidate_model",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    merge_opt_field(
                        &mut ex.serial,
                        incoming_serial,
                        "serial",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    merge_opt_field(
                        &mut ex.location_text,
                        incoming_loc,
                        "location_text",
                        &ex.field_provenance,
                        &mut ex.import_conflicts,
                        &source_record_id,
                        revision,
                        &mut conflicts_recorded,
                    );
                    if !is_field_user_modified(&ex.field_provenance, "location_text") {
                        ex.location_id = loc_id;
                    }
                    if !is_field_user_modified(&ex.field_provenance, "identification_status") {
                        ex.identification_status = incoming_ident;
                    }
                    if !is_field_user_modified(&ex.field_provenance, "sentinel_notes") {
                        ex.sentinel_notes = sentinel_notes;
                    }
                    ex.configuration_notes = config_notes;
                    ex.updated_at = now;
                    ex
                } else {
                    let mut prov = BTreeMap::new();
                    for f in [
                        "name",
                        "manufacturer",
                        "model",
                        "candidate_model",
                        "serial",
                        "location_text",
                        "identification_status",
                    ] {
                        prov.insert(
                            f.to_string(),
                            json!({
                                "source": "import",
                                "source_record_id": source_record_id,
                                "revision": revision,
                                "user_modified": false,
                            }),
                        );
                    }
                    HouseAsset {
                        id: src_id.to_string(),
                        source_record_id: Some(source_record_id.clone()),
                        source_id: Some(src_id.to_string()),
                        system_id: system_id.clone(),
                        category: category.clone(),
                        location_id: loc_id,
                        location_text: incoming_loc,
                        name: incoming_name,
                        purpose: None,
                        manufacturer: incoming_mfg,
                        model: incoming_model,
                        candidate_model: incoming_cand,
                        serial: incoming_serial,
                        identification_status: incoming_ident,
                        equipment_status: default_equip_status.into(),
                        connectivity_status: "not_connected".into(),
                        linked_resource_id: None,
                        // NEVER infer install_date from manufacture_date!
                        install_date: None,
                        sentinel_notes,
                        configuration_notes: config_notes,
                        extra_fields: collect_extra_fields(
                            a,
                            &[
                                "id",
                                "name",
                                "category",
                                "location",
                                "manufacturer",
                                "model",
                                "candidate_model",
                                "serial",
                                "identification_status",
                                "photo_evidence",
                                "specifications",
                                "unknowns",
                                "manual_refs",
                                "sentinel_notes",
                                "configuration_notes",
                            ],
                        ),
                        field_provenance: prov,
                        import_conflicts: Vec::new(),
                        created_at: now,
                        updated_at: now,
                    }
                };
                asset.system_id = system_id.clone();
                let saved_asset = self
                    .store()
                    .upsert_house_asset(&asset)
                    .await
                    .map_err(map_storage)?;
                asset_id_map.insert(src_id.to_string(), saved_asset.id.clone());

                // Specifications (preserving user edits!)
                let existing_specs: HashMap<String, HouseAssetSpecification> = self
                    .store()
                    .list_house_asset_specs(&saved_asset.id)
                    .await
                    .map_err(map_storage)?
                    .into_iter()
                    .map(|s| (s.spec_key.clone(), s))
                    .collect();

                if let Some(specs) = a.get("specifications").and_then(Value::as_array) {
                    for (idx, sp) in specs.iter().enumerate() {
                        let Some(key) = sp.get("name").and_then(Value::as_str) else {
                            continue;
                        };
                        let val = sp.get("value").cloned().unwrap_or(Value::Null);
                        let unit = sp.get("unit").and_then(Value::as_str).map(str::to_string);
                        let ev_st = sp
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("unknown")
                            .to_string();
                        let src_ref = sp.get("source").and_then(Value::as_str).map(str::to_string);

                        let spec = if let Some(mut ex_s) = existing_specs.get(key).cloned() {
                            if ex_s.user_modified {
                                if ex_s.value != val || ex_s.unit != unit {
                                    let conflict = json!({
                                        "incoming_value": val,
                                        "incoming_unit": unit,
                                        "incoming_status": ev_st,
                                        "source_record_id": source_record_id,
                                        "revision": revision,
                                    });
                                    ex_s.import_conflict = Some(conflict.clone());
                                    conflicts_recorded.push(json!({
                                        "entity": "specification",
                                        "asset_id": saved_asset.id,
                                        "spec_key": key,
                                        "detail": conflict,
                                    }));
                                }
                            } else {
                                ex_s.value = val;
                                ex_s.unit = unit;
                                ex_s.evidence_status = ev_st;
                                ex_s.source_ref = src_ref;
                                ex_s.display_order = idx as i32;
                            }
                            ex_s.updated_at = now;
                            ex_s
                        } else {
                            HouseAssetSpecification {
                                id: format!("spec-{}", uuid::Uuid::now_v7()),
                                asset_id: saved_asset.id.clone(),
                                spec_key: key.to_string(),
                                value: val,
                                unit,
                                evidence_status: ev_st,
                                source_ref: src_ref,
                                provenance_kind: "import".into(),
                                user_modified: false,
                                import_conflict: None,
                                display_order: idx as i32,
                                created_at: now,
                                updated_at: now,
                            }
                        };
                        let _ = self.store().upsert_house_asset_spec(&spec).await;
                    }
                }

                // Link photo_evidence
                if let Some(photo_refs) = a.get("photo_evidence").and_then(Value::as_array) {
                    for pref in photo_refs.iter().filter_map(Value::as_str) {
                        if let Some(att_id) = photo_id_map.get(pref) {
                            let _ = self
                                .store()
                                .link_house_asset_attachment(
                                    &saved_asset.id,
                                    att_id,
                                    "photo_evidence",
                                    None,
                                    None,
                                )
                                .await;
                        } else {
                            unresolved_refs.push(json!({
                                "kind": "photo_evidence",
                                "asset_id": saved_asset.id,
                                "reference": pref,
                            }));
                        }
                    }
                }

                // Link manual_refs
                if let Some(doc_refs) = a.get("manual_refs").and_then(Value::as_array) {
                    for dref in doc_refs.iter().filter_map(Value::as_str) {
                        if let Some(did) = doc_id_map.get(dref) {
                            let _ = self
                                .store()
                                .link_house_asset_document(&saved_asset.id, did, None)
                                .await;
                        } else {
                            unresolved_refs.push(json!({
                                "kind": "manual_ref",
                                "asset_id": saved_asset.id,
                                "reference": dref,
                            }));
                        }
                    }
                }

                // Asset-level unknowns -> house_verification_questions (preserving resolved status!)
                for unk in &unknowns_vec {
                    let sk = format!("{}:asset:{}:{}", source_record_id, src_id, short_hash(unk));
                    if self
                        .store()
                        .find_house_question_by_source_key(&sk)
                        .await
                        .map_err(map_storage)?
                        .is_none()
                    {
                        let q = HouseVerificationQuestion {
                            id: format!("hq-{}", uuid::Uuid::now_v7()),
                            source_record_id: Some(source_record_id.clone()),
                            source_key: Some(sk),
                            asset_id: Some(saved_asset.id.clone()),
                            asset_name: None,
                            system_id: Some(saved_asset.system_id.clone()),
                            question: unk.clone(),
                            status: "open".into(),
                            resolution_answer: None,
                            resolution_evidence_ref: None,
                            resolved_at: None,
                            created_at: now,
                            updated_at: now,
                        };
                        let _ = self.store().upsert_house_question(&q).await;
                    }
                }
            }
        }

        // 4. Circuits (deterministic stable_key from source_record_id + panel_id + sorted positions!)
        if let Some(circuits) = parsed.get("circuits").and_then(Value::as_array) {
            for c in circuits {
                let panel_src_id = c.get("panel_id").and_then(Value::as_str).unwrap_or("");
                let Some(panel_asset_id) = asset_id_map.get(panel_src_id) else {
                    unresolved_refs.push(json!({
                        "kind": "circuit_panel",
                        "panel_id": panel_src_id,
                        "label": c.get("label_verbatim"),
                    }));
                    continue;
                };
                let mut positions: Vec<i32> = c
                    .get("positions")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_i64().map(|n| n as i32))
                            .collect()
                    })
                    .unwrap_or_default();
                positions.sort_unstable();
                let pole_count = c
                    .get("poles")
                    .and_then(Value::as_i64)
                    .map(|n| n as i32)
                    .unwrap_or_else(|| positions.len().max(1) as i32);
                let sk = circuit_stable_key(&source_record_id, panel_src_id, &positions);
                let label = c
                    .get("label_verbatim")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let amps = c.get("amperes").and_then(Value::as_i64).map(|n| n as i32);
                let ev_file = c
                    .get("evidence_file")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let ver_status = c
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("label_reported_untraced")
                    .to_string();
                let note = c.get("note").and_then(Value::as_str).map(str::to_string);

                let existing = self
                    .store()
                    .find_house_circuit_by_stable_key(&sk)
                    .await
                    .map_err(map_storage)?;
                let circuit = if let Some(mut ex) = existing {
                    if ex.user_modified {
                        if ex.label_verbatim != label || ex.amperes != amps {
                            let conflict = json!({
                                "incoming_label": label,
                                "incoming_amperes": amps,
                                "source_record_id": source_record_id,
                                "revision": revision,
                            });
                            ex.import_conflict = Some(conflict.clone());
                            conflicts_recorded.push(json!({
                                "entity": "circuit",
                                "stable_key": sk,
                                "detail": conflict,
                            }));
                        }
                    } else {
                        ex.positions = positions;
                        ex.pole_count = pole_count;
                        ex.label_verbatim = label;
                        ex.amperes = amps;
                        ex.evidence_file = ev_file;
                        ex.verification_status = ver_status;
                        ex.note = note;
                    }
                    ex.updated_at = now;
                    ex
                } else {
                    HouseCircuit {
                        id: format!("hcir-{}", uuid::Uuid::now_v7()),
                        source_record_id: Some(source_record_id.clone()),
                        stable_key: sk,
                        panel_asset_id: panel_asset_id.clone(),
                        positions,
                        pole_count,
                        label_verbatim: label,
                        amperes: amps,
                        evidence_file: ev_file,
                        verification_status: ver_status,
                        note,
                        load_notes: None,
                        user_modified: false,
                        import_conflict: None,
                        extra_fields: collect_extra_fields(
                            c,
                            &[
                                "positions",
                                "poles",
                                "label_verbatim",
                                "amperes",
                                "panel_id",
                                "evidence_file",
                                "status",
                                "note",
                            ],
                        ),
                        created_at: now,
                        updated_at: now,
                    }
                };
                let _ = self.store().upsert_house_circuit(&circuit).await;
            }
        }

        // 5. House-wide open_questions
        if let Some(open_qs) = parsed.get("open_questions").and_then(Value::as_array) {
            for q_text in open_qs.iter().filter_map(Value::as_str) {
                let sk = format!("{}:open:{}", source_record_id, short_hash(q_text));
                if self
                    .store()
                    .find_house_question_by_source_key(&sk)
                    .await
                    .map_err(map_storage)?
                    .is_none()
                {
                    let q = HouseVerificationQuestion {
                        id: format!("hq-{}", uuid::Uuid::now_v7()),
                        source_record_id: Some(source_record_id.clone()),
                        source_key: Some(sk),
                        asset_id: None,
                        asset_name: None,
                        system_id: infer_question_system_id(q_text),
                        question: q_text.to_string(),
                        status: "open".into(),
                        resolution_answer: None,
                        resolution_evidence_ref: None,
                        resolved_at: None,
                        created_at: now,
                        updated_at: now,
                    };
                    let _ = self.store().upsert_house_question(&q).await;
                }
            }
        }

        // 6. Seed strictly non-verified baseline candidate relationships (NEVER silently verified!)
        self.seed_baseline_candidate_relationships(&source_record_id, &asset_id_map)
            .await;

        // 7. Extract searchable PDF text for every available archived manual
        let mut indexed_pdf_pages = 0usize;
        for (doc_id, pdf_path) in pdfs_to_index {
            if let Ok(cnt) = self.index_single_pdf_document(&doc_id, &pdf_path).await {
                indexed_pdf_pages += cnt;
            }
        }

        // 8. Resolve NAS photos if NAS root is configured
        let nas_summary = self
            .rescan_house_nas_photos(actor)
            .await
            .unwrap_or_else(|_| json!({}));

        // 9. Mark import run committed with final summary, conflicts, and unresolved references
        let mut final_summary = run_summary.summary.clone();
        if let Some(obj) = final_summary.as_object_mut() {
            obj.insert("indexed_pdf_pages".into(), json!(indexed_pdf_pages));
            obj.insert("nas_resolution".into(), nas_summary);
        }
        let committed = self
            .store()
            .save_house_import_run(NewHouseImportRun {
                id: run_summary.id,
                source_record_id: run_summary.source_record_id,
                schema_version: run_summary.schema_version,
                revision: run_summary.revision,
                reviewed_on: run_summary.reviewed_on,
                title: run_summary.title,
                scope: run_summary.scope,
                bundle_filename: run_summary.bundle_filename,
                status: "committed".into(),
                raw_snapshot_json: raw_json,
                property_context_json: serde_json::to_string(&run_summary.property_context)
                    .unwrap_or_else(|_| "{}".into()),
                evidence_rules_json: "{}".into(),
                calculations_json: serde_json::to_string(&run_summary.calculations)
                    .unwrap_or_else(|_| "[]".into()),
                integration_plan_json: serde_json::to_string(&run_summary.integration_plan)
                    .unwrap_or_else(|_| "{}".into()),
                summary_json: serde_json::to_string(&final_summary).unwrap_or_else(|_| "{}".into()),
                conflicts_json: serde_json::to_string(&conflicts_recorded)
                    .unwrap_or_else(|_| "[]".into()),
                unresolved_refs_json: serde_json::to_string(&unresolved_refs)
                    .unwrap_or_else(|_| "[]".into()),
                created_at: run_summary.created_at,
                committed_at: Some(now),
            })
            .await
            .map_err(map_storage)?;

        self.emit_house_event(
            "house.import_committed",
            json!({"import_run_id": committed.id, "revision": committed.revision}),
        )
        .await;

        Ok(committed)
    }

    /// Extracts a bounded ZIP bundle into `bundle_archive`, stages, and optionally commits immediately.
    pub async fn import_house_zip_bundle(
        &self,
        actor: &ActorContext,
        bundle_filename: String,
        zip_bytes: Vec<u8>,
        commit_immediately: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;
        self.ensure_house_initialized().await?;
        let cfg = self.house_storage_config().clone();
        if zip_bytes.len() > cfg.max_upload_bytes {
            return Err(DomainError::Validation(format!(
                "ZIP bundle exceeds maximum allowed upload size ({} bytes)",
                cfg.max_upload_bytes
            )));
        }

        // Extract to a staging subdirectory first, inspect record_id, then move/keep under bundles/<record_id>
        let staging_dir = cfg
            .cache_dir
            .join(format!("zip-stage-{}", uuid::Uuid::now_v7()));
        let stage_clone = staging_dir.clone();
        let extracted_files = tokio::task::spawn_blocking(move || {
            extract_zip_safely(
                &zip_bytes,
                &stage_clone,
                cfg.max_zip_entries,
                cfg.max_zip_uncompressed_bytes,
            )
        })
        .await
        .map_err(|e| DomainError::Internal(format!("ZIP extraction worker failed: {e}")))??;

        let inv_path = extracted_files
            .iter()
            .find(|f| f.ends_with("sentinel-home-inventory.json"))
            .ok_or_else(|| {
                let _ = fs::remove_dir_all(&staging_dir);
                DomainError::Validation(
                    "ZIP bundle does not contain sentinel-home-inventory.json".into(),
                )
            })?
            .clone();

        let inv_full = resolve_contained_existing_file(&staging_dir, &inv_path)?;
        let raw_json = fs::read_to_string(&inv_full)
            .map_err(|e| DomainError::Internal(format!("failed reading inventory JSON: {e}")))?;
        let parsed: Value = serde_json::from_str(&raw_json)
            .map_err(|e| DomainError::Validation(format!("invalid inventory JSON: {e}")))?;
        let record_id = parsed
            .get("record_id")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| DomainError::Validation("inventory missing 'record_id'".into()))?
            .to_string();

        // Persist extracted bundle files into bundles/<record_id> (preserving relative layout)
        let bundle_dest = cfg.managed_files_dir.join("bundles").join(&record_id);
        fs::create_dir_all(&bundle_dest)
            .map_err(|e| DomainError::Internal(format!("failed creating bundle dir: {e}")))?;
        let inv_prefix = Path::new(&inv_path)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf);

        for rel in &extracted_files {
            let src = resolve_contained_existing_file(&staging_dir, rel)?;
            let normalized_rel = if let Some(ref pref) = inv_prefix {
                Path::new(rel)
                    .strip_prefix(pref)
                    .unwrap_or(Path::new(rel))
                    .to_path_buf()
            } else {
                PathBuf::from(rel)
            };
            let dest = bundle_dest.join(&normalized_rel);
            if let Some(parent) = dest.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(&src, &dest);
        }
        let _ = fs::remove_dir_all(&staging_dir);

        let preview = self
            .stage_house_inventory_json(actor, &raw_json, Some(bundle_filename), Some(&bundle_dest))
            .await?;

        if commit_immediately {
            let committed = self
                .commit_house_import(actor, &preview.import_run_id, Some(&record_id))
                .await?;
            Ok(json!({
                "staged": preview,
                "committed": committed,
            }))
        } else {
            Ok(json!({
                "staged": preview,
                "committed": Value::Null,
            }))
        }
    }

    async fn seed_baseline_candidate_relationships(
        &self,
        source_record_id: &str,
        asset_id_map: &HashMap<String, String>,
    ) {
        let now = Utc::now();
        // Only express relationships explicitly evidenced or noted as candidate in the baseline;
        // NEVER silently upgrade tentative/untraced links to 'verified'.
        let seeds: &[(&str, &str, &str, &str, &str, &str, &str)] = &[
            (
                "seed-meter-located-socket",
                "elec-utility-meter",
                "elec-meter-socket",
                "located_in",
                "verified",
                "IMG_6652.jpeg",
                "Utility meter mounted directly in exterior Milbank meter socket.",
            ),
            (
                "seed-main-feeds-subpanel",
                "elec-main",
                "elec-well-septic",
                "feeds",
                "tentative",
                "IMG_6651.jpeg",
                "Candidate upstream feeder from main panel positions 2/4 (SUB PANEL); physical wiring not traced.",
            ),
            (
                "seed-hz432-controls-dampers",
                "hvac-zone-controller",
                "hvac-zone-dampers",
                "controls",
                "likely_unverified",
                "IMG_6657.jpeg, IMG_6658.jpeg",
                "HZ432 zone panel beside ductwork; individual damper-to-zone wiring assignments remain unverified.",
            ),
            (
                "seed-hz432-controls-air-handler",
                "hvac-zone-controller",
                "hvac-air-handler",
                "controls",
                "likely_unverified",
                "IMG_6656.jpeg, IMG_6657.jpeg",
                "Zone controller mounted beside indoor Trane air handler; staging and A2L mitigation wiring unverified.",
            ),
            (
                "seed-outdoor-serves-air-handler",
                "hvac-outdoor",
                "hvac-air-handler",
                "serves",
                "likely_unverified",
                "IMG_6665.jpeg, IMG_6656.jpeg",
                "Matched Trane outdoor heat pump and indoor air handler; exact tonnage match unverified.",
            ),
            (
                "seed-well-pump-feeds-pressure-tank",
                "water-well-pump",
                "water-pressure-tank",
                "feeds",
                "likely_unverified",
                "IMG_6661.jpeg, IMG_6662.jpeg",
                "Private well supply feeding pressure tank; exact plumbing and motor sticker confirmation pending.",
            ),
            (
                "seed-pressure-switch-controls-well-pump",
                "water-pressure-switch",
                "water-well-pump",
                "controls",
                "likely_unverified",
                "IMG_6661.jpeg",
                "Autonomous pressure switch beside well tank; cut-in/cut-out settings and circuit mapping unverified.",
            ),
            (
                "seed-subpanel-feeds-well-pump",
                "elec-well-septic",
                "water-well-pump",
                "feeds",
                "label_reported_untraced",
                "IMG_6648.jpeg",
                "Subpanel directory positions 2/4 labeled WELL PUMP (20A 2-pole); circuit untraced.",
            ),
            (
                "seed-subpanel-feeds-septic-treatment",
                "elec-well-septic",
                "wastewater-treatment",
                "feeds",
                "label_reported_untraced",
                "IMG_6648.jpeg",
                "Subpanel circuit 3 labeled SEPTIC (15A); exact treatment/aerator/alarm assignment untraced.",
            ),
        ];

        let existing_ids: HashSet<String> = self
            .store()
            .list_house_relationships(None, None)
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|r| r.id)
            .collect();

        for (seed_key, src, dst, rel_type, ver_status, ev_ref, notes) in seeds {
            let rel_id = format!("{source_record_id}:{seed_key}");
            if existing_ids.contains(&rel_id) {
                continue;
            }
            if let (Some(src_id), Some(dst_id)) = (asset_id_map.get(*src), asset_id_map.get(*dst)) {
                let rel = HouseRelationship {
                    id: rel_id,
                    source_kind: "asset".into(),
                    source_id: src_id.clone(),
                    target_kind: "asset".into(),
                    target_id: dst_id.clone(),
                    relationship_type: (*rel_type).into(),
                    verification_status: (*ver_status).into(),
                    provenance: format!("import:{source_record_id}"),
                    evidence_ref: Some((*ev_ref).into()),
                    notes: Some((*notes).into()),
                    user_modified: false,
                    created_at: now,
                    updated_at: now,
                };
                let _ = self.store().upsert_house_relationship(&rel).await;
            }
        }
    }
}

fn non_empty(s: String) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn is_field_user_modified(prov: &BTreeMap<String, Value>, field: &str) -> bool {
    prov.get(field)
        .and_then(|v| v.get("user_modified"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

#[allow(clippy::too_many_arguments)]
fn merge_string_field(
    current: &mut String,
    incoming: String,
    field: &str,
    prov: &BTreeMap<String, Value>,
    asset_conflicts: &mut Vec<HouseFieldConflict>,
    source_record_id: &str,
    revision: i32,
    run_conflicts: &mut Vec<Value>,
) {
    if is_field_user_modified(prov, field) {
        if *current != incoming {
            let c = HouseFieldConflict {
                field: field.into(),
                current_value: json!(*current),
                incoming_value: json!(incoming),
                source_record_id: source_record_id.into(),
                revision,
                detected_at: Utc::now(),
            };
            asset_conflicts.retain(|x| x.field != field);
            asset_conflicts.push(c.clone());
            run_conflicts.push(json!({"entity": "asset", "field": field, "conflict": c}));
        }
    } else {
        *current = incoming;
    }
}

#[allow(clippy::too_many_arguments)]
fn merge_opt_field(
    current: &mut Option<String>,
    incoming: Option<String>,
    field: &str,
    prov: &BTreeMap<String, Value>,
    asset_conflicts: &mut Vec<HouseFieldConflict>,
    source_record_id: &str,
    revision: i32,
    run_conflicts: &mut Vec<Value>,
) {
    if is_field_user_modified(prov, field) {
        if *current != incoming {
            let c = HouseFieldConflict {
                field: field.into(),
                current_value: json!(*current),
                incoming_value: json!(incoming),
                source_record_id: source_record_id.into(),
                revision,
                detected_at: Utc::now(),
            };
            asset_conflicts.retain(|x| x.field != field);
            asset_conflicts.push(c.clone());
            run_conflicts.push(json!({"entity": "asset", "field": field, "conflict": c}));
        }
    } else {
        *current = incoming;
    }
}

fn detect_asset_conflicts(
    existing: &HouseAsset,
    incoming: &Value,
    source_record_id: &str,
    revision: i32,
    out: &mut Vec<Value>,
) {
    let checks: [(&str, Option<&str>, Option<&str>); 5] = [
        (
            "name",
            Some(existing.name.as_str()),
            incoming.get("name").and_then(Value::as_str),
        ),
        (
            "manufacturer",
            existing.manufacturer.as_deref(),
            incoming.get("manufacturer").and_then(Value::as_str),
        ),
        (
            "model",
            existing.model.as_deref(),
            incoming.get("model").and_then(Value::as_str),
        ),
        (
            "serial",
            existing.serial.as_deref(),
            incoming.get("serial").and_then(Value::as_str),
        ),
        (
            "location_text",
            existing.location_text.as_deref(),
            incoming.get("location").and_then(Value::as_str),
        ),
    ];
    for (field, cur, inc) in checks {
        if is_field_user_modified(&existing.field_provenance, field) && cur != inc {
            out.push(json!({
                "entity": "asset",
                "asset_id": existing.id,
                "field": field,
                "current_value": cur,
                "incoming_value": inc,
                "source_record_id": source_record_id,
                "revision": revision,
            }));
        }
    }
}

fn collect_extra_fields(val: &Value, known_keys: &[&str]) -> Value {
    let Some(map) = val.as_object() else {
        return json!({});
    };
    let mut extra = serde_json::Map::new();
    for (k, v) in map {
        if !known_keys.contains(&k.as_str()) {
            extra.insert(k.clone(), v.clone());
        }
    }
    Value::Object(extra)
}

fn short_hash(s: &str) -> String {
    let digest = Sha256::digest(s.as_bytes());
    hex::encode(&digest[..8])
}

fn infer_question_system_id(q: &str) -> Option<String> {
    let ql = q.to_ascii_lowercase();
    if ql.contains("panel")
        || ql.contains("breaker")
        || ql.contains("ct ")
        || ql.contains("circuit")
        || ql.contains("feeder")
    {
        return Some("sys-electrical".into());
    }
    if ql.contains("trane")
        || ql.contains("hvac")
        || ql.contains("hz432")
        || ql.contains("thermostat")
        || ql.contains("damper")
        || ql.contains("bypass")
        || ql.contains("broan")
        || ql.contains("switch bank")
    {
        return Some("sys-hvac".into());
    }
    if ql.contains("water")
        || ql.contains("heater")
        || ql.contains("pressure tank")
        || ql.contains("centripro")
        || ql.contains("well")
        || ql.contains("softener")
        || ql.contains("cartridge")
        || ql.contains("expansion tank")
    {
        return Some("sys-water".into());
    }
    if ql.contains("septic")
        || ql.contains("wastewater")
        || ql.contains("singulair")
        || ql.contains("norweco")
        || ql.contains("tank alert")
    {
        return Some("sys-septic".into());
    }
    if ql.contains("ups")
        || ql.contains("unifi")
        || ql.contains("fiber")
        || ql.contains("network")
        || ql.contains("rack")
    {
        return Some("sys-network".into());
    }
    None
}

pub fn default_house_storage_from_data_dir(data_dir: &Path) -> HouseStorageConfig {
    HouseStorageConfig {
        nas_photo_root: std::env::var("SENTINEL_HOUSE_NAS_ROOT")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from),
        managed_files_dir: std::env::var("SENTINEL_HOUSE_MANAGED_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("house-files")),
        cache_dir: std::env::var("SENTINEL_HOUSE_CACHE_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("house-cache")),
        ..HouseStorageConfig::default()
    }
}
