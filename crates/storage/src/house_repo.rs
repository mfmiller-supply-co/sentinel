//! Diesel persistence for Sentinel House: equipment registry, electrical circuits,
//! typed system relationships, attachments, manuals & extracted PDF pages,
//! maintenance logs & tasks, verification questions, import snapshots, and observations.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde_json::{Value, json};

use sentinel_core::{
    HouseAsset, HouseAssetAttachmentLink, HouseAssetSpecification, HouseAttachment,
    HouseAttachmentCandidate, HouseCircuit, HouseDocument, HouseDocumentPageHit,
    HouseFieldConflict, HouseImportRunSummary, HouseLocation, HouseMaintenanceEntry,
    HouseMaintenanceTask, HouseObservation, HouseRelationship, HouseStorageRoot, HouseSystem,
    HouseVerificationQuestion, MetricValue, TelemetrySample, canonicalize_metric_name,
};

use crate::pool::{StorageError, StorageResult};
use crate::repositories::Store;
use crate::schema::{
    house_asset_attachments, house_asset_documents, house_asset_specifications, house_assets,
    house_attachments, house_circuits, house_document_pages, house_documents, house_import_runs,
    house_locations, house_maintenance_entries, house_maintenance_tasks, house_observations,
    house_relationships, house_storage_roots, house_systems, house_verification_questions,
    resources,
};

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

fn json_string<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".into())
}

fn parse_json<T: serde::de::DeserializeOwned + Default>(s: &str) -> T {
    serde_json::from_str(s).unwrap_or_default()
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_systems)]
struct HouseSystemRow {
    id: String,
    slug: String,
    name: String,
    description: String,
    display_order: i32,
    created_at: String,
    updated_at: String,
}

impl From<HouseSystemRow> for HouseSystem {
    fn from(r: HouseSystemRow) -> Self {
        Self {
            id: r.id,
            slug: r.slug,
            name: r.name,
            description: r.description,
            display_order: r.display_order,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_locations)]
struct HouseLocationRow {
    id: String,
    name: String,
    parent_id: Option<String>,
    description: Option<String>,
    created_at: String,
    updated_at: String,
}

impl From<HouseLocationRow> for HouseLocation {
    fn from(r: HouseLocationRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            parent_id: r.parent_id,
            description: r.description,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_storage_roots)]
struct HouseStorageRootRow {
    id: String,
    label: String,
    kind: String,
    read_only: i32,
    configured_path: Option<String>,
    description: Option<String>,
    created_at: String,
    updated_at: String,
}

impl From<HouseStorageRootRow> for HouseStorageRoot {
    fn from(r: HouseStorageRootRow) -> Self {
        Self {
            id: r.id,
            label: r.label,
            kind: r.kind,
            read_only: r.read_only != 0,
            configured_path: r.configured_path,
            description: r.description,
            availability: "unknown".into(),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_import_runs)]
struct HouseImportRunRow {
    id: String,
    source_record_id: String,
    schema_version: String,
    revision: i32,
    reviewed_on: Option<String>,
    title: String,
    scope: Option<String>,
    bundle_filename: Option<String>,
    status: String,
    raw_snapshot_json: String,
    property_context_json: String,
    evidence_rules_json: String,
    calculations_json: String,
    integration_plan_json: String,
    summary_json: String,
    conflicts_json: String,
    unresolved_refs_json: String,
    created_at: String,
    committed_at: Option<String>,
}

impl HouseImportRunRow {
    fn into_summary(self) -> HouseImportRunSummary {
        let _ = (&self.raw_snapshot_json, &self.evidence_rules_json);
        HouseImportRunSummary {
            id: self.id,
            source_record_id: self.source_record_id,
            schema_version: self.schema_version,
            revision: self.revision,
            reviewed_on: self.reviewed_on,
            title: self.title,
            scope: self.scope,
            bundle_filename: self.bundle_filename,
            status: self.status,
            summary: parse_json(&self.summary_json),
            conflicts: parse_json(&self.conflicts_json),
            unresolved_refs: parse_json(&self.unresolved_refs_json),
            property_context: parse_json(&self.property_context_json),
            calculations: parse_json(&self.calculations_json),
            integration_plan: parse_json(&self.integration_plan_json),
            created_at: parse_dt(&self.created_at),
            committed_at: self.committed_at.as_deref().map(parse_dt),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_assets)]
struct HouseAssetRow {
    id: String,
    source_record_id: Option<String>,
    source_id: Option<String>,
    system_id: String,
    category: String,
    location_id: Option<String>,
    location_text: Option<String>,
    name: String,
    purpose: Option<String>,
    manufacturer: Option<String>,
    model: Option<String>,
    candidate_model: Option<String>,
    serial: Option<String>,
    identification_status: String,
    equipment_status: String,
    connectivity_status: String,
    linked_resource_id: Option<String>,
    install_date: Option<String>,
    sentinel_notes_json: String,
    configuration_notes_json: String,
    extra_fields_json: String,
    field_provenance_json: String,
    import_conflicts_json: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseAssetRow> for HouseAsset {
    fn from(r: HouseAssetRow) -> Self {
        Self {
            id: r.id,
            source_record_id: r.source_record_id,
            source_id: r.source_id,
            system_id: r.system_id,
            category: r.category,
            location_id: r.location_id,
            location_text: r.location_text,
            name: r.name,
            purpose: r.purpose,
            manufacturer: r.manufacturer,
            model: r.model,
            candidate_model: r.candidate_model,
            serial: r.serial,
            identification_status: r.identification_status,
            equipment_status: r.equipment_status,
            connectivity_status: r.connectivity_status,
            linked_resource_id: r.linked_resource_id,
            install_date: r.install_date,
            sentinel_notes: parse_json(&r.sentinel_notes_json),
            configuration_notes: parse_json(&r.configuration_notes_json),
            extra_fields: parse_json(&r.extra_fields_json),
            field_provenance: parse_json::<BTreeMap<String, Value>>(&r.field_provenance_json),
            import_conflicts: parse_json::<Vec<HouseFieldConflict>>(&r.import_conflicts_json),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_asset_specifications)]
struct HouseSpecRow {
    id: String,
    asset_id: String,
    spec_key: String,
    value_json: String,
    unit: Option<String>,
    evidence_status: String,
    source_ref: Option<String>,
    provenance_kind: String,
    user_modified: i32,
    import_conflict_json: Option<String>,
    display_order: i32,
    created_at: String,
    updated_at: String,
}

impl From<HouseSpecRow> for HouseAssetSpecification {
    fn from(r: HouseSpecRow) -> Self {
        Self {
            id: r.id,
            asset_id: r.asset_id,
            spec_key: r.spec_key,
            value: serde_json::from_str(&r.value_json).unwrap_or(Value::Null),
            unit: r.unit,
            evidence_status: r.evidence_status,
            source_ref: r.source_ref,
            provenance_kind: r.provenance_kind,
            user_modified: r.user_modified != 0,
            import_conflict: r
                .import_conflict_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok()),
            display_order: r.display_order,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_circuits)]
struct HouseCircuitRow {
    id: String,
    source_record_id: Option<String>,
    stable_key: String,
    panel_asset_id: String,
    positions_json: String,
    pole_count: i32,
    label_verbatim: String,
    amperes: Option<i32>,
    evidence_file: Option<String>,
    verification_status: String,
    note: Option<String>,
    load_notes: Option<String>,
    user_modified: i32,
    import_conflict_json: Option<String>,
    extra_fields_json: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseCircuitRow> for HouseCircuit {
    fn from(r: HouseCircuitRow) -> Self {
        Self {
            id: r.id,
            source_record_id: r.source_record_id,
            stable_key: r.stable_key,
            panel_asset_id: r.panel_asset_id,
            positions: parse_json(&r.positions_json),
            pole_count: r.pole_count,
            label_verbatim: r.label_verbatim,
            amperes: r.amperes,
            evidence_file: r.evidence_file,
            verification_status: r.verification_status,
            note: r.note,
            load_notes: r.load_notes,
            user_modified: r.user_modified != 0,
            import_conflict: r
                .import_conflict_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok()),
            extra_fields: parse_json(&r.extra_fields_json),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_relationships)]
struct HouseRelationshipRow {
    id: String,
    source_kind: String,
    source_id: String,
    target_kind: String,
    target_id: String,
    relationship_type: String,
    verification_status: String,
    provenance: String,
    evidence_ref: Option<String>,
    notes: Option<String>,
    user_modified: i32,
    created_at: String,
    updated_at: String,
}

impl From<HouseRelationshipRow> for HouseRelationship {
    fn from(r: HouseRelationshipRow) -> Self {
        Self {
            id: r.id,
            source_kind: r.source_kind,
            source_id: r.source_id,
            target_kind: r.target_kind,
            target_id: r.target_id,
            relationship_type: r.relationship_type,
            verification_status: r.verification_status,
            provenance: r.provenance,
            evidence_ref: r.evidence_ref,
            notes: r.notes,
            user_modified: r.user_modified != 0,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_attachments)]
struct HouseAttachmentRow {
    id: String,
    source_record_id: Option<String>,
    source_id: Option<String>,
    kind: String,
    title: String,
    filename: String,
    storage_root_id: Option<String>,
    root_relative_path: Option<String>,
    fallback_root_id: Option<String>,
    fallback_relative_path: Option<String>,
    mime_type: String,
    byte_size: Option<i64>,
    source_sha256: Option<String>,
    discovered_sha256: Option<String>,
    resolution_status: String,
    candidate_matches_json: String,
    description: Option<String>,
    captured_at: Option<String>,
    reviewed_on: Option<String>,
    source_type: Option<String>,
    thumbnail_cache_path: Option<String>,
    extra_fields_json: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseAttachmentRow> for HouseAttachment {
    fn from(r: HouseAttachmentRow) -> Self {
        let _ = &r.thumbnail_cache_path;
        Self {
            id: r.id,
            source_record_id: r.source_record_id,
            source_id: r.source_id,
            kind: r.kind,
            title: r.title,
            filename: r.filename,
            storage_root_id: r.storage_root_id,
            root_relative_path: r.root_relative_path,
            fallback_root_id: r.fallback_root_id,
            fallback_relative_path: r.fallback_relative_path,
            mime_type: r.mime_type,
            byte_size: r.byte_size,
            source_sha256: r.source_sha256,
            discovered_sha256: r.discovered_sha256,
            resolution_status: r.resolution_status,
            availability: "unknown".into(),
            candidate_matches: parse_json::<Vec<HouseAttachmentCandidate>>(
                &r.candidate_matches_json,
            ),
            description: r.description,
            captured_at: r.captured_at,
            reviewed_on: r.reviewed_on,
            source_type: r.source_type,
            extra_fields: parse_json(&r.extra_fields_json),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_asset_attachments)]
struct HouseAssetAttachmentRow {
    asset_id: String,
    attachment_id: String,
    role: String,
    page_ref: Option<i32>,
    note: Option<String>,
    created_at: String,
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_documents)]
struct HouseDocumentRow {
    id: String,
    source_record_id: Option<String>,
    source_id: Option<String>,
    title: String,
    document_number: Option<String>,
    publication_month: Option<String>,
    url: Option<String>,
    archive_status: String,
    match_scope: String,
    applicability: Option<String>,
    archived_revision: Option<String>,
    owner_paperwork_revision: Option<String>,
    revision_match_to_owner_paperwork: Option<i32>,
    covered_models_json: String,
    host_type: Option<String>,
    checked_on: Option<String>,
    attachment_id: Option<String>,
    photo_evidence_ids_json: String,
    page_count: Option<i32>,
    extracted_text_status: String,
    extra_fields_json: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseDocumentRow> for HouseDocument {
    fn from(r: HouseDocumentRow) -> Self {
        Self {
            id: r.id,
            source_record_id: r.source_record_id,
            source_id: r.source_id,
            title: r.title,
            document_number: r.document_number,
            publication_month: r.publication_month,
            url: r.url,
            archive_status: r.archive_status,
            match_scope: r.match_scope,
            applicability: r.applicability,
            archived_revision: r.archived_revision,
            owner_paperwork_revision: r.owner_paperwork_revision,
            revision_match_to_owner_paperwork: r.revision_match_to_owner_paperwork.map(|v| v != 0),
            covered_models: parse_json(&r.covered_models_json),
            host_type: r.host_type,
            checked_on: r.checked_on,
            attachment_id: r.attachment_id,
            attachment_availability: "reference_only".into(),
            photo_evidence_ids: parse_json(&r.photo_evidence_ids_json),
            page_count: r.page_count,
            extracted_text_status: r.extracted_text_status,
            linked_asset_ids: Vec::new(),
            extra_fields: parse_json(&r.extra_fields_json),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_maintenance_entries)]
struct HouseMaintenanceEntryRow {
    id: String,
    asset_id: String,
    service_date: Option<String>,
    work_performed: String,
    provider: Option<String>,
    cost_cents: Option<i64>,
    notes: Option<String>,
    attachment_ids_json: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseMaintenanceEntryRow> for HouseMaintenanceEntry {
    fn from(r: HouseMaintenanceEntryRow) -> Self {
        Self {
            id: r.id,
            asset_id: r.asset_id,
            asset_name: None,
            service_date: r.service_date,
            work_performed: r.work_performed,
            provider: r.provider,
            cost_cents: r.cost_cents,
            notes: r.notes,
            attachment_ids: parse_json(&r.attachment_ids_json),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_maintenance_tasks)]
struct HouseMaintenanceTaskRow {
    id: String,
    asset_id: String,
    title: String,
    description: Option<String>,
    recurrence_days: Option<i32>,
    recurrence_rule: Option<String>,
    last_completed_at: Option<String>,
    next_due_at: Option<String>,
    status: String,
    created_at: String,
    updated_at: String,
}

impl From<HouseMaintenanceTaskRow> for HouseMaintenanceTask {
    fn from(r: HouseMaintenanceTaskRow) -> Self {
        Self {
            id: r.id,
            asset_id: r.asset_id,
            asset_name: None,
            title: r.title,
            description: r.description,
            recurrence_days: r.recurrence_days,
            recurrence_rule: r.recurrence_rule,
            last_completed_at: r.last_completed_at.as_deref().map(parse_dt),
            next_due_at: r.next_due_at.as_deref().map(parse_dt),
            status: r.status,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_verification_questions)]
struct HouseQuestionRow {
    id: String,
    source_record_id: Option<String>,
    source_key: Option<String>,
    asset_id: Option<String>,
    system_id: Option<String>,
    question: String,
    status: String,
    resolution_answer: Option<String>,
    resolution_evidence_ref: Option<String>,
    resolved_at: Option<String>,
    created_at: String,
    updated_at: String,
}

impl From<HouseQuestionRow> for HouseVerificationQuestion {
    fn from(r: HouseQuestionRow) -> Self {
        Self {
            id: r.id,
            source_record_id: r.source_record_id,
            source_key: r.source_key,
            asset_id: r.asset_id,
            asset_name: None,
            system_id: r.system_id,
            question: r.question,
            status: r.status,
            resolution_answer: r.resolution_answer,
            resolution_evidence_ref: r.resolution_evidence_ref,
            resolved_at: r.resolved_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = house_observations)]
struct HouseObservationRow {
    id: String,
    asset_id: String,
    metric: String,
    value_json: String,
    unit: Option<String>,
    source: String,
    quality: String,
    observed_at: String,
    metadata_json: String,
}

impl From<HouseObservationRow> for HouseObservation {
    fn from(r: HouseObservationRow) -> Self {
        let observed_at = parse_dt(&r.observed_at);
        let stale = (Utc::now() - observed_at).num_minutes() > 60 || r.quality == "stale";
        Self {
            id: r.id,
            asset_id: r.asset_id,
            metric: r.metric,
            value: serde_json::from_str(&r.value_json).unwrap_or(Value::Null),
            unit: r.unit,
            source: r.source,
            quality: r.quality,
            observed_at,
            stale,
            metadata: parse_json(&r.metadata_json),
        }
    }
}

pub struct NewHouseImportRun {
    pub id: String,
    pub source_record_id: String,
    pub schema_version: String,
    pub revision: i32,
    pub reviewed_on: Option<String>,
    pub title: String,
    pub scope: Option<String>,
    pub bundle_filename: Option<String>,
    pub status: String,
    pub raw_snapshot_json: String,
    pub property_context_json: String,
    pub evidence_rules_json: String,
    pub calculations_json: String,
    pub integration_plan_json: String,
    pub summary_json: String,
    pub conflicts_json: String,
    pub unresolved_refs_json: String,
    pub created_at: DateTime<Utc>,
    pub committed_at: Option<DateTime<Utc>>,
}

impl Store {
    /// Seeds the five canonical House system views idempotently.
    pub async fn ensure_default_house_systems(&self) -> StorageResult<Vec<HouseSystem>> {
        self.database()
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                let defaults = [
                    (
                        "sys-electrical",
                        "electrical",
                        "Electrical",
                        "Main panel, subpanels, utility meter, branch circuits, and backup-power readiness.",
                        0,
                    ),
                    (
                        "sys-hvac",
                        "hvac",
                        "HVAC",
                        "Heat pump, indoor air handler, zoning controller, motorized dampers, bypass, and fresh-air ventilation.",
                        1,
                    ),
                    (
                        "sys-water",
                        "water",
                        "Water",
                        "Well supply, pressure tank, water heaters, thermal expansion, filtration, and softening.",
                        2,
                    ),
                    (
                        "sys-septic",
                        "septic",
                        "Septic",
                        "Onsite wastewater treatment system, controller, aerator, effluent pump, and liquid-level alarm.",
                        3,
                    ),
                    (
                        "sys-network",
                        "network",
                        "Network",
                        "Fiber terminal, rack gateway, switching, NAS, UPS, surge distribution, and structured cabling.",
                        4,
                    ),
                ];
                for (id, slug, name, description, display_order) in defaults {
                    diesel::insert_or_ignore_into(house_systems::table)
                        .values((
                            house_systems::id.eq(id),
                            house_systems::slug.eq(slug),
                            house_systems::name.eq(name),
                            house_systems::description.eq(description),
                            house_systems::display_order.eq(display_order),
                            house_systems::created_at.eq(&now),
                            house_systems::updated_at.eq(&now),
                        ))
                        .execute(conn)?;
                }
                let rows = house_systems::table
                    .order(house_systems::display_order.asc())
                    .select(HouseSystemRow::as_select())
                    .load::<HouseSystemRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn upsert_house_storage_root(
        &self,
        id: String,
        label: String,
        kind: String,
        read_only: bool,
        configured_path: Option<String>,
        description: Option<String>,
    ) -> StorageResult<HouseStorageRoot> {
        self.database()
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                diesel::insert_into(house_storage_roots::table)
                    .values((
                        house_storage_roots::id.eq(&id),
                        house_storage_roots::label.eq(&label),
                        house_storage_roots::kind.eq(&kind),
                        house_storage_roots::read_only.eq(i32::from(read_only)),
                        house_storage_roots::configured_path.eq(&configured_path),
                        house_storage_roots::description.eq(&description),
                        house_storage_roots::created_at.eq(&now),
                        house_storage_roots::updated_at.eq(&now),
                    ))
                    .on_conflict(house_storage_roots::id)
                    .do_update()
                    .set((
                        house_storage_roots::label.eq(&label),
                        house_storage_roots::kind.eq(&kind),
                        house_storage_roots::read_only.eq(i32::from(read_only)),
                        house_storage_roots::configured_path.eq(&configured_path),
                        house_storage_roots::description.eq(&description),
                        house_storage_roots::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                let row = house_storage_roots::table
                    .find(&id)
                    .select(HouseStorageRootRow::as_select())
                    .first::<HouseStorageRootRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_storage_roots(&self) -> StorageResult<Vec<HouseStorageRoot>> {
        self.database()
            .run(move |conn| {
                let rows = house_storage_roots::table
                    .order(house_storage_roots::id.asc())
                    .select(HouseStorageRootRow::as_select())
                    .load::<HouseStorageRootRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn get_house_storage_root(&self, id: &str) -> StorageResult<HouseStorageRoot> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_storage_roots::table
                    .find(&id)
                    .select(HouseStorageRootRow::as_select())
                    .first::<HouseStorageRootRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("storage root {id}")))?;
                Ok(row.into())
            })
            .await
    }

    pub async fn ensure_house_location(&self, name: &str) -> StorageResult<HouseLocation> {
        let trimmed = name.trim().to_string();
        self.database()
            .run(move |conn| {
                if let Some(existing) = house_locations::table
                    .filter(house_locations::name.eq(&trimmed))
                    .select(HouseLocationRow::as_select())
                    .first::<HouseLocationRow>(conn)
                    .optional()?
                {
                    return Ok(existing.into());
                }
                let id = format!("loc-{}", uuid::Uuid::now_v7());
                let now = fmt_dt(Utc::now());
                diesel::insert_into(house_locations::table)
                    .values((
                        house_locations::id.eq(&id),
                        house_locations::name.eq(&trimmed),
                        house_locations::parent_id.eq(Option::<String>::None),
                        house_locations::description.eq(Option::<String>::None),
                        house_locations::created_at.eq(&now),
                        house_locations::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                let row = house_locations::table
                    .find(&id)
                    .select(HouseLocationRow::as_select())
                    .first::<HouseLocationRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_locations(&self) -> StorageResult<Vec<HouseLocation>> {
        self.database()
            .run(move |conn| {
                let rows = house_locations::table
                    .order(house_locations::name.asc())
                    .select(HouseLocationRow::as_select())
                    .load::<HouseLocationRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn save_house_import_run(
        &self,
        run: NewHouseImportRun,
    ) -> StorageResult<HouseImportRunSummary> {
        self.database()
            .run(move |conn| {
                let created = fmt_dt(run.created_at);
                let committed = run.committed_at.map(fmt_dt);
                diesel::insert_into(house_import_runs::table)
                    .values((
                        house_import_runs::id.eq(&run.id),
                        house_import_runs::source_record_id.eq(&run.source_record_id),
                        house_import_runs::schema_version.eq(&run.schema_version),
                        house_import_runs::revision.eq(run.revision),
                        house_import_runs::reviewed_on.eq(&run.reviewed_on),
                        house_import_runs::title.eq(&run.title),
                        house_import_runs::scope.eq(&run.scope),
                        house_import_runs::bundle_filename.eq(&run.bundle_filename),
                        house_import_runs::status.eq(&run.status),
                        house_import_runs::raw_snapshot_json.eq(&run.raw_snapshot_json),
                        house_import_runs::property_context_json.eq(&run.property_context_json),
                        house_import_runs::evidence_rules_json.eq(&run.evidence_rules_json),
                        house_import_runs::calculations_json.eq(&run.calculations_json),
                        house_import_runs::integration_plan_json.eq(&run.integration_plan_json),
                        house_import_runs::summary_json.eq(&run.summary_json),
                        house_import_runs::conflicts_json.eq(&run.conflicts_json),
                        house_import_runs::unresolved_refs_json.eq(&run.unresolved_refs_json),
                        house_import_runs::created_at.eq(&created),
                        house_import_runs::committed_at.eq(&committed),
                    ))
                    .on_conflict(house_import_runs::id)
                    .do_update()
                    .set((
                        house_import_runs::status.eq(&run.status),
                        house_import_runs::summary_json.eq(&run.summary_json),
                        house_import_runs::conflicts_json.eq(&run.conflicts_json),
                        house_import_runs::unresolved_refs_json.eq(&run.unresolved_refs_json),
                        house_import_runs::committed_at.eq(&committed),
                    ))
                    .execute(conn)?;
                let row = house_import_runs::table
                    .find(&run.id)
                    .select(HouseImportRunRow::as_select())
                    .first::<HouseImportRunRow>(conn)?;
                Ok(row.into_summary())
            })
            .await
    }

    pub async fn get_house_import_run_raw(
        &self,
        id: &str,
    ) -> StorageResult<(HouseImportRunSummary, String)> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_import_runs::table
                    .find(&id)
                    .select(HouseImportRunRow::as_select())
                    .first::<HouseImportRunRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("import run {id}")))?;
                let raw = row.raw_snapshot_json.clone();
                Ok((row.into_summary(), raw))
            })
            .await
    }

    pub async fn list_house_import_runs(&self) -> StorageResult<Vec<HouseImportRunSummary>> {
        self.database()
            .run(move |conn| {
                let rows = house_import_runs::table
                    .order(house_import_runs::created_at.desc())
                    .limit(25)
                    .select(HouseImportRunRow::as_select())
                    .load::<HouseImportRunRow>(conn)?;
                Ok(rows
                    .into_iter()
                    .map(HouseImportRunRow::into_summary)
                    .collect())
            })
            .await
    }

    pub async fn latest_committed_house_import_run(
        &self,
    ) -> StorageResult<Option<HouseImportRunSummary>> {
        self.database()
            .run(move |conn| {
                let row = house_import_runs::table
                    .filter(house_import_runs::status.eq("committed"))
                    .order(house_import_runs::committed_at.desc())
                    .select(HouseImportRunRow::as_select())
                    .first::<HouseImportRunRow>(conn)
                    .optional()?;
                Ok(row.map(HouseImportRunRow::into_summary))
            })
            .await
    }

    pub async fn list_house_assets(
        &self,
        system_id: Option<String>,
    ) -> StorageResult<Vec<HouseAsset>> {
        self.database()
            .run(move |conn| {
                let mut q = house_assets::table.into_boxed();
                if let Some(sys) = system_id {
                    q = q.filter(house_assets::system_id.eq(sys));
                }
                let rows = q
                    .order((house_assets::system_id.asc(), house_assets::name.asc()))
                    .select(HouseAssetRow::as_select())
                    .load::<HouseAssetRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn get_house_asset(&self, id: &str) -> StorageResult<HouseAsset> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_assets::table
                    .find(&id)
                    .select(HouseAssetRow::as_select())
                    .first::<HouseAssetRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("house asset {id}")))?;
                Ok(row.into())
            })
            .await
    }

    pub async fn find_house_asset_by_source(
        &self,
        source_record_id: &str,
        source_id: &str,
    ) -> StorageResult<Option<HouseAsset>> {
        let rec = source_record_id.to_string();
        let sid = source_id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_assets::table
                    .filter(house_assets::source_record_id.eq(&rec))
                    .filter(house_assets::source_id.eq(&sid))
                    .select(HouseAssetRow::as_select())
                    .first::<HouseAssetRow>(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn upsert_house_asset(&self, asset: &HouseAsset) -> StorageResult<HouseAsset> {
        let a = asset.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(a.created_at);
                let updated = fmt_dt(a.updated_at);
                let notes_s = json_string(&a.sentinel_notes);
                let cfg_s = json_string(&a.configuration_notes);
                let extra_s = json_string(&a.extra_fields);
                let prov_s = json_string(&a.field_provenance);
                let conflicts_s = json_string(&a.import_conflicts);
                diesel::insert_into(house_assets::table)
                    .values((
                        house_assets::id.eq(&a.id),
                        house_assets::source_record_id.eq(&a.source_record_id),
                        house_assets::source_id.eq(&a.source_id),
                        house_assets::system_id.eq(&a.system_id),
                        house_assets::category.eq(&a.category),
                        house_assets::location_id.eq(&a.location_id),
                        house_assets::location_text.eq(&a.location_text),
                        house_assets::name.eq(&a.name),
                        house_assets::purpose.eq(&a.purpose),
                        house_assets::manufacturer.eq(&a.manufacturer),
                        house_assets::model.eq(&a.model),
                        house_assets::candidate_model.eq(&a.candidate_model),
                        house_assets::serial.eq(&a.serial),
                        house_assets::identification_status.eq(&a.identification_status),
                        house_assets::equipment_status.eq(&a.equipment_status),
                        house_assets::connectivity_status.eq(&a.connectivity_status),
                        house_assets::linked_resource_id.eq(&a.linked_resource_id),
                        house_assets::install_date.eq(&a.install_date),
                        house_assets::sentinel_notes_json.eq(&notes_s),
                        house_assets::configuration_notes_json.eq(&cfg_s),
                        house_assets::extra_fields_json.eq(&extra_s),
                        house_assets::field_provenance_json.eq(&prov_s),
                        house_assets::import_conflicts_json.eq(&conflicts_s),
                        house_assets::created_at.eq(&created),
                        house_assets::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_assets::id)
                    .do_update()
                    .set((
                        house_assets::system_id.eq(&a.system_id),
                        house_assets::category.eq(&a.category),
                        house_assets::location_id.eq(&a.location_id),
                        house_assets::location_text.eq(&a.location_text),
                        house_assets::name.eq(&a.name),
                        house_assets::purpose.eq(&a.purpose),
                        house_assets::manufacturer.eq(&a.manufacturer),
                        house_assets::model.eq(&a.model),
                        house_assets::candidate_model.eq(&a.candidate_model),
                        house_assets::serial.eq(&a.serial),
                        house_assets::identification_status.eq(&a.identification_status),
                        house_assets::equipment_status.eq(&a.equipment_status),
                        house_assets::connectivity_status.eq(&a.connectivity_status),
                        house_assets::linked_resource_id.eq(&a.linked_resource_id),
                        house_assets::install_date.eq(&a.install_date),
                        house_assets::sentinel_notes_json.eq(&notes_s),
                        house_assets::configuration_notes_json.eq(&cfg_s),
                        house_assets::extra_fields_json.eq(&extra_s),
                        house_assets::field_provenance_json.eq(&prov_s),
                        house_assets::import_conflicts_json.eq(&conflicts_s),
                        house_assets::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_assets::table
                    .find(&a.id)
                    .select(HouseAssetRow::as_select())
                    .first::<HouseAssetRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_asset_specs(
        &self,
        asset_id: &str,
    ) -> StorageResult<Vec<HouseAssetSpecification>> {
        let aid = asset_id.to_string();
        self.database()
            .run(move |conn| {
                let rows = house_asset_specifications::table
                    .filter(house_asset_specifications::asset_id.eq(&aid))
                    .order((
                        house_asset_specifications::display_order.asc(),
                        house_asset_specifications::spec_key.asc(),
                    ))
                    .select(HouseSpecRow::as_select())
                    .load::<HouseSpecRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn upsert_house_asset_spec(
        &self,
        spec: &HouseAssetSpecification,
    ) -> StorageResult<HouseAssetSpecification> {
        let s = spec.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(s.created_at);
                let updated = fmt_dt(s.updated_at);
                let val_s = json_string(&s.value);
                let conflict_s = s.import_conflict.as_ref().map(json_string);
                diesel::insert_into(house_asset_specifications::table)
                    .values((
                        house_asset_specifications::id.eq(&s.id),
                        house_asset_specifications::asset_id.eq(&s.asset_id),
                        house_asset_specifications::spec_key.eq(&s.spec_key),
                        house_asset_specifications::value_json.eq(&val_s),
                        house_asset_specifications::unit.eq(&s.unit),
                        house_asset_specifications::evidence_status.eq(&s.evidence_status),
                        house_asset_specifications::source_ref.eq(&s.source_ref),
                        house_asset_specifications::provenance_kind.eq(&s.provenance_kind),
                        house_asset_specifications::user_modified.eq(i32::from(s.user_modified)),
                        house_asset_specifications::import_conflict_json.eq(&conflict_s),
                        house_asset_specifications::display_order.eq(s.display_order),
                        house_asset_specifications::created_at.eq(&created),
                        house_asset_specifications::updated_at.eq(&updated),
                    ))
                    .on_conflict((
                        house_asset_specifications::asset_id,
                        house_asset_specifications::spec_key,
                    ))
                    .do_update()
                    .set((
                        house_asset_specifications::value_json.eq(&val_s),
                        house_asset_specifications::unit.eq(&s.unit),
                        house_asset_specifications::evidence_status.eq(&s.evidence_status),
                        house_asset_specifications::source_ref.eq(&s.source_ref),
                        house_asset_specifications::provenance_kind.eq(&s.provenance_kind),
                        house_asset_specifications::user_modified.eq(i32::from(s.user_modified)),
                        house_asset_specifications::import_conflict_json.eq(&conflict_s),
                        house_asset_specifications::display_order.eq(s.display_order),
                        house_asset_specifications::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_asset_specifications::table
                    .filter(house_asset_specifications::asset_id.eq(&s.asset_id))
                    .filter(house_asset_specifications::spec_key.eq(&s.spec_key))
                    .select(HouseSpecRow::as_select())
                    .first::<HouseSpecRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_circuits(
        &self,
        panel_asset_id: Option<String>,
    ) -> StorageResult<Vec<HouseCircuit>> {
        self.database()
            .run(move |conn| {
                let mut q = house_circuits::table.into_boxed();
                if let Some(pid) = panel_asset_id {
                    q = q.filter(house_circuits::panel_asset_id.eq(pid));
                }
                let rows = q
                    .select(HouseCircuitRow::as_select())
                    .load::<HouseCircuitRow>(conn)?;
                let mut items: Vec<HouseCircuit> = rows.into_iter().map(Into::into).collect();
                items.sort_by(|a, b| {
                    a.panel_asset_id
                        .cmp(&b.panel_asset_id)
                        .then_with(|| {
                            a.positions
                                .first()
                                .copied()
                                .unwrap_or(999)
                                .cmp(&b.positions.first().copied().unwrap_or(999))
                        })
                        .then_with(|| a.stable_key.cmp(&b.stable_key))
                });
                Ok(items)
            })
            .await
    }

    pub async fn find_house_circuit_by_stable_key(
        &self,
        stable_key: &str,
    ) -> StorageResult<Option<HouseCircuit>> {
        let key = stable_key.to_string();
        self.database()
            .run(move |conn| {
                let row = house_circuits::table
                    .filter(house_circuits::stable_key.eq(&key))
                    .select(HouseCircuitRow::as_select())
                    .first::<HouseCircuitRow>(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn get_house_circuit(&self, id: &str) -> StorageResult<HouseCircuit> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_circuits::table
                    .find(&id)
                    .select(HouseCircuitRow::as_select())
                    .first::<HouseCircuitRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("house circuit {id}")))?;
                Ok(row.into())
            })
            .await
    }

    pub async fn upsert_house_circuit(
        &self,
        circuit: &HouseCircuit,
    ) -> StorageResult<HouseCircuit> {
        let c = circuit.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(c.created_at);
                let updated = fmt_dt(c.updated_at);
                let pos_s = json_string(&c.positions);
                let conflict_s = c.import_conflict.as_ref().map(json_string);
                let extra_s = json_string(&c.extra_fields);
                diesel::insert_into(house_circuits::table)
                    .values((
                        house_circuits::id.eq(&c.id),
                        house_circuits::source_record_id.eq(&c.source_record_id),
                        house_circuits::stable_key.eq(&c.stable_key),
                        house_circuits::panel_asset_id.eq(&c.panel_asset_id),
                        house_circuits::positions_json.eq(&pos_s),
                        house_circuits::pole_count.eq(c.pole_count),
                        house_circuits::label_verbatim.eq(&c.label_verbatim),
                        house_circuits::amperes.eq(c.amperes),
                        house_circuits::evidence_file.eq(&c.evidence_file),
                        house_circuits::verification_status.eq(&c.verification_status),
                        house_circuits::note.eq(&c.note),
                        house_circuits::load_notes.eq(&c.load_notes),
                        house_circuits::user_modified.eq(i32::from(c.user_modified)),
                        house_circuits::import_conflict_json.eq(&conflict_s),
                        house_circuits::extra_fields_json.eq(&extra_s),
                        house_circuits::created_at.eq(&created),
                        house_circuits::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_circuits::stable_key)
                    .do_update()
                    .set((
                        house_circuits::panel_asset_id.eq(&c.panel_asset_id),
                        house_circuits::positions_json.eq(&pos_s),
                        house_circuits::pole_count.eq(c.pole_count),
                        house_circuits::label_verbatim.eq(&c.label_verbatim),
                        house_circuits::amperes.eq(c.amperes),
                        house_circuits::evidence_file.eq(&c.evidence_file),
                        house_circuits::verification_status.eq(&c.verification_status),
                        house_circuits::note.eq(&c.note),
                        house_circuits::load_notes.eq(&c.load_notes),
                        house_circuits::user_modified.eq(i32::from(c.user_modified)),
                        house_circuits::import_conflict_json.eq(&conflict_s),
                        house_circuits::extra_fields_json.eq(&extra_s),
                        house_circuits::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_circuits::table
                    .filter(house_circuits::stable_key.eq(&c.stable_key))
                    .select(HouseCircuitRow::as_select())
                    .first::<HouseCircuitRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn delete_house_circuit(&self, id: &str) -> StorageResult<bool> {
        let cid = id.to_string();
        self.database()
            .run(move |conn| {
                let n = diesel::delete(house_circuits::table.filter(house_circuits::id.eq(&cid)))
                    .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn list_house_relationships(
        &self,
        entity_id: Option<String>,
        relationship_type: Option<String>,
    ) -> StorageResult<Vec<HouseRelationship>> {
        self.database()
            .run(move |conn| {
                let mut q = house_relationships::table.into_boxed();
                if let Some(eid) = entity_id {
                    q = q.filter(
                        house_relationships::source_id
                            .eq(eid.clone())
                            .or(house_relationships::target_id.eq(eid)),
                    );
                }
                if let Some(rt) = relationship_type {
                    q = q.filter(house_relationships::relationship_type.eq(rt));
                }
                let rows = q
                    .order(house_relationships::created_at.desc())
                    .select(HouseRelationshipRow::as_select())
                    .load::<HouseRelationshipRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn upsert_house_relationship(
        &self,
        rel: &HouseRelationship,
    ) -> StorageResult<HouseRelationship> {
        let r = rel.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(r.created_at);
                let updated = fmt_dt(r.updated_at);
                diesel::insert_into(house_relationships::table)
                    .values((
                        house_relationships::id.eq(&r.id),
                        house_relationships::source_kind.eq(&r.source_kind),
                        house_relationships::source_id.eq(&r.source_id),
                        house_relationships::target_kind.eq(&r.target_kind),
                        house_relationships::target_id.eq(&r.target_id),
                        house_relationships::relationship_type.eq(&r.relationship_type),
                        house_relationships::verification_status.eq(&r.verification_status),
                        house_relationships::provenance.eq(&r.provenance),
                        house_relationships::evidence_ref.eq(&r.evidence_ref),
                        house_relationships::notes.eq(&r.notes),
                        house_relationships::user_modified.eq(i32::from(r.user_modified)),
                        house_relationships::created_at.eq(&created),
                        house_relationships::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_relationships::id)
                    .do_update()
                    .set((
                        house_relationships::relationship_type.eq(&r.relationship_type),
                        house_relationships::verification_status.eq(&r.verification_status),
                        house_relationships::provenance.eq(&r.provenance),
                        house_relationships::evidence_ref.eq(&r.evidence_ref),
                        house_relationships::notes.eq(&r.notes),
                        house_relationships::user_modified.eq(i32::from(r.user_modified)),
                        house_relationships::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_relationships::table
                    .find(&r.id)
                    .select(HouseRelationshipRow::as_select())
                    .first::<HouseRelationshipRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn delete_house_relationship(&self, id: &str) -> StorageResult<()> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                diesel::delete(house_relationships::table.find(&id)).execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_house_attachments(
        &self,
        kind: Option<String>,
    ) -> StorageResult<Vec<HouseAttachment>> {
        self.database()
            .run(move |conn| {
                let mut q = house_attachments::table.into_boxed();
                if let Some(k) = kind {
                    q = q.filter(house_attachments::kind.eq(k));
                }
                let rows = q
                    .order(house_attachments::filename.asc())
                    .select(HouseAttachmentRow::as_select())
                    .load::<HouseAttachmentRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn get_house_attachment(&self, id: &str) -> StorageResult<HouseAttachment> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_attachments::table
                    .find(&id)
                    .select(HouseAttachmentRow::as_select())
                    .first::<HouseAttachmentRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("house attachment {id}")))?;
                Ok(row.into())
            })
            .await
    }

    pub async fn find_house_attachment_by_source(
        &self,
        source_record_id: &str,
        source_id: &str,
    ) -> StorageResult<Option<HouseAttachment>> {
        let rec = source_record_id.to_string();
        let sid = source_id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_attachments::table
                    .filter(house_attachments::source_record_id.eq(&rec))
                    .filter(house_attachments::source_id.eq(&sid))
                    .select(HouseAttachmentRow::as_select())
                    .first::<HouseAttachmentRow>(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn upsert_house_attachment(
        &self,
        att: &HouseAttachment,
    ) -> StorageResult<HouseAttachment> {
        let a = att.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(a.created_at);
                let updated = fmt_dt(a.updated_at);
                let candidates_s = json_string(&a.candidate_matches);
                let extra_s = json_string(&a.extra_fields);
                diesel::insert_into(house_attachments::table)
                    .values((
                        house_attachments::id.eq(&a.id),
                        house_attachments::source_record_id.eq(&a.source_record_id),
                        house_attachments::source_id.eq(&a.source_id),
                        house_attachments::kind.eq(&a.kind),
                        house_attachments::title.eq(&a.title),
                        house_attachments::filename.eq(&a.filename),
                        house_attachments::storage_root_id.eq(&a.storage_root_id),
                        house_attachments::root_relative_path.eq(&a.root_relative_path),
                        house_attachments::fallback_root_id.eq(&a.fallback_root_id),
                        house_attachments::fallback_relative_path.eq(&a.fallback_relative_path),
                        house_attachments::mime_type.eq(&a.mime_type),
                        house_attachments::byte_size.eq(a.byte_size),
                        house_attachments::source_sha256.eq(&a.source_sha256),
                        house_attachments::discovered_sha256.eq(&a.discovered_sha256),
                        house_attachments::resolution_status.eq(&a.resolution_status),
                        house_attachments::candidate_matches_json.eq(&candidates_s),
                        house_attachments::description.eq(&a.description),
                        house_attachments::captured_at.eq(&a.captured_at),
                        house_attachments::reviewed_on.eq(&a.reviewed_on),
                        house_attachments::source_type.eq(&a.source_type),
                        house_attachments::thumbnail_cache_path.eq(Option::<String>::None),
                        house_attachments::extra_fields_json.eq(&extra_s),
                        house_attachments::created_at.eq(&created),
                        house_attachments::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_attachments::id)
                    .do_update()
                    .set((
                        house_attachments::title.eq(&a.title),
                        house_attachments::filename.eq(&a.filename),
                        house_attachments::storage_root_id.eq(&a.storage_root_id),
                        house_attachments::root_relative_path.eq(&a.root_relative_path),
                        house_attachments::fallback_root_id.eq(&a.fallback_root_id),
                        house_attachments::fallback_relative_path.eq(&a.fallback_relative_path),
                        house_attachments::mime_type.eq(&a.mime_type),
                        house_attachments::byte_size.eq(a.byte_size),
                        house_attachments::source_sha256.eq(&a.source_sha256),
                        house_attachments::discovered_sha256.eq(&a.discovered_sha256),
                        house_attachments::resolution_status.eq(&a.resolution_status),
                        house_attachments::candidate_matches_json.eq(&candidates_s),
                        house_attachments::description.eq(&a.description),
                        house_attachments::captured_at.eq(&a.captured_at),
                        house_attachments::reviewed_on.eq(&a.reviewed_on),
                        house_attachments::source_type.eq(&a.source_type),
                        house_attachments::extra_fields_json.eq(&extra_s),
                        house_attachments::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_attachments::table
                    .find(&a.id)
                    .select(HouseAttachmentRow::as_select())
                    .first::<HouseAttachmentRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn link_house_asset_attachment(
        &self,
        asset_id: &str,
        attachment_id: &str,
        role: &str,
        page_ref: Option<i32>,
        note: Option<String>,
    ) -> StorageResult<()> {
        let aid = asset_id.to_string();
        let att_id = attachment_id.to_string();
        let r = role.to_string();
        self.database()
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                diesel::insert_or_ignore_into(house_asset_attachments::table)
                    .values((
                        house_asset_attachments::asset_id.eq(&aid),
                        house_asset_attachments::attachment_id.eq(&att_id),
                        house_asset_attachments::role.eq(&r),
                        house_asset_attachments::page_ref.eq(page_ref),
                        house_asset_attachments::note.eq(&note),
                        house_asset_attachments::created_at.eq(&now),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_house_asset_attachments(
        &self,
        asset_id: &str,
    ) -> StorageResult<Vec<HouseAssetAttachmentLink>> {
        let aid = asset_id.to_string();
        self.database()
            .run(move |conn| {
                let links = house_asset_attachments::table
                    .filter(house_asset_attachments::asset_id.eq(&aid))
                    .select(HouseAssetAttachmentRow::as_select())
                    .load::<HouseAssetAttachmentRow>(conn)?;
                let mut out = Vec::with_capacity(links.len());
                for link in links {
                    if let Some(att_row) = house_attachments::table
                        .find(&link.attachment_id)
                        .select(HouseAttachmentRow::as_select())
                        .first::<HouseAttachmentRow>(conn)
                        .optional()?
                    {
                        let _ = &link.created_at;
                        out.push(HouseAssetAttachmentLink {
                            asset_id: link.asset_id,
                            attachment_id: link.attachment_id,
                            role: link.role,
                            page_ref: link.page_ref,
                            note: link.note,
                            attachment: att_row.into(),
                        });
                    }
                }
                Ok(out)
            })
            .await
    }

    pub async fn list_house_documents(&self) -> StorageResult<Vec<HouseDocument>> {
        self.database()
            .run(move |conn| {
                let rows = house_documents::table
                    .order(house_documents::title.asc())
                    .select(HouseDocumentRow::as_select())
                    .load::<HouseDocumentRow>(conn)?;
                let links: Vec<(String, String)> = house_asset_documents::table
                    .select((
                        house_asset_documents::document_id,
                        house_asset_documents::asset_id,
                    ))
                    .load(conn)?;
                let mut by_doc: HashMap<String, Vec<String>> = HashMap::new();
                for (doc_id, asset_id) in links {
                    by_doc.entry(doc_id).or_default().push(asset_id);
                }
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let mut d: HouseDocument = r.into();
                        if let Some(aids) = by_doc.remove(&d.id) {
                            d.linked_asset_ids = aids;
                        }
                        d
                    })
                    .collect())
            })
            .await
    }

    pub async fn get_house_document(&self, id: &str) -> StorageResult<HouseDocument> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_documents::table
                    .find(&id)
                    .select(HouseDocumentRow::as_select())
                    .first::<HouseDocumentRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("house document {id}")))?;
                let mut d: HouseDocument = row.into();
                let aids: Vec<String> = house_asset_documents::table
                    .filter(house_asset_documents::document_id.eq(&d.id))
                    .select(house_asset_documents::asset_id)
                    .load(conn)?;
                d.linked_asset_ids = aids;
                Ok(d)
            })
            .await
    }

    pub async fn find_house_document_by_source(
        &self,
        source_record_id: &str,
        source_id: &str,
    ) -> StorageResult<Option<HouseDocument>> {
        let rec = source_record_id.to_string();
        let sid = source_id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_documents::table
                    .filter(house_documents::source_record_id.eq(&rec))
                    .filter(house_documents::source_id.eq(&sid))
                    .select(HouseDocumentRow::as_select())
                    .first::<HouseDocumentRow>(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn upsert_house_document(&self, doc: &HouseDocument) -> StorageResult<HouseDocument> {
        let d = doc.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(d.created_at);
                let updated = fmt_dt(d.updated_at);
                let covered_s = json_string(&d.covered_models);
                let photos_s = json_string(&d.photo_evidence_ids);
                let extra_s = json_string(&d.extra_fields);
                let rev_match = d.revision_match_to_owner_paperwork.map(i32::from);
                diesel::insert_into(house_documents::table)
                    .values((
                        house_documents::id.eq(&d.id),
                        house_documents::source_record_id.eq(&d.source_record_id),
                        house_documents::source_id.eq(&d.source_id),
                        house_documents::title.eq(&d.title),
                        house_documents::document_number.eq(&d.document_number),
                        house_documents::publication_month.eq(&d.publication_month),
                        house_documents::url.eq(&d.url),
                        house_documents::archive_status.eq(&d.archive_status),
                        house_documents::match_scope.eq(&d.match_scope),
                        house_documents::applicability.eq(&d.applicability),
                        house_documents::archived_revision.eq(&d.archived_revision),
                        house_documents::owner_paperwork_revision.eq(&d.owner_paperwork_revision),
                        house_documents::revision_match_to_owner_paperwork.eq(rev_match),
                        house_documents::covered_models_json.eq(&covered_s),
                        house_documents::host_type.eq(&d.host_type),
                        house_documents::checked_on.eq(&d.checked_on),
                        house_documents::attachment_id.eq(&d.attachment_id),
                        house_documents::photo_evidence_ids_json.eq(&photos_s),
                        house_documents::page_count.eq(d.page_count),
                        house_documents::extracted_text_status.eq(&d.extracted_text_status),
                        house_documents::extra_fields_json.eq(&extra_s),
                        house_documents::created_at.eq(&created),
                        house_documents::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_documents::id)
                    .do_update()
                    .set((
                        house_documents::title.eq(&d.title),
                        house_documents::document_number.eq(&d.document_number),
                        house_documents::publication_month.eq(&d.publication_month),
                        house_documents::url.eq(&d.url),
                        house_documents::archive_status.eq(&d.archive_status),
                        house_documents::match_scope.eq(&d.match_scope),
                        house_documents::applicability.eq(&d.applicability),
                        house_documents::archived_revision.eq(&d.archived_revision),
                        house_documents::owner_paperwork_revision.eq(&d.owner_paperwork_revision),
                        house_documents::revision_match_to_owner_paperwork.eq(rev_match),
                        house_documents::covered_models_json.eq(&covered_s),
                        house_documents::host_type.eq(&d.host_type),
                        house_documents::checked_on.eq(&d.checked_on),
                        house_documents::attachment_id.eq(&d.attachment_id),
                        house_documents::photo_evidence_ids_json.eq(&photos_s),
                        house_documents::page_count.eq(d.page_count),
                        house_documents::extracted_text_status.eq(&d.extracted_text_status),
                        house_documents::extra_fields_json.eq(&extra_s),
                        house_documents::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_documents::table
                    .find(&d.id)
                    .select(HouseDocumentRow::as_select())
                    .first::<HouseDocumentRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn link_house_asset_document(
        &self,
        asset_id: &str,
        document_id: &str,
        applicability_note: Option<String>,
    ) -> StorageResult<()> {
        let aid = asset_id.to_string();
        let did = document_id.to_string();
        self.database()
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                diesel::insert_or_ignore_into(house_asset_documents::table)
                    .values((
                        house_asset_documents::asset_id.eq(&aid),
                        house_asset_documents::document_id.eq(&did),
                        house_asset_documents::applicability_note.eq(&applicability_note),
                        house_asset_documents::created_at.eq(&now),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_house_asset_documents(
        &self,
        asset_id: &str,
    ) -> StorageResult<Vec<HouseDocument>> {
        let aid = asset_id.to_string();
        self.database()
            .run(move |conn| {
                let doc_ids: Vec<String> = house_asset_documents::table
                    .filter(house_asset_documents::asset_id.eq(&aid))
                    .select(house_asset_documents::document_id)
                    .load(conn)?;
                if doc_ids.is_empty() {
                    return Ok(Vec::new());
                }
                let rows = house_documents::table
                    .filter(house_documents::id.eq_any(&doc_ids))
                    .order(house_documents::title.asc())
                    .select(HouseDocumentRow::as_select())
                    .load::<HouseDocumentRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn replace_house_document_pages(
        &self,
        document_id: &str,
        pages: Vec<(i32, String)>,
        status: &str,
    ) -> StorageResult<usize> {
        let did = document_id.to_string();
        let st = status.to_string();
        self.database()
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                let count = pages.len();
                diesel::delete(
                    house_document_pages::table.filter(house_document_pages::document_id.eq(&did)),
                )
                .execute(conn)?;
                for (page_number, text_content) in pages {
                    let pid = format!("{did}:p{page_number}");
                    diesel::insert_into(house_document_pages::table)
                        .values((
                            house_document_pages::id.eq(&pid),
                            house_document_pages::document_id.eq(&did),
                            house_document_pages::page_number.eq(page_number),
                            house_document_pages::text_content.eq(&text_content),
                            house_document_pages::extracted_at.eq(&now),
                        ))
                        .execute(conn)?;
                }
                diesel::update(house_documents::table.find(&did))
                    .set((
                        house_documents::page_count.eq(if count > 0 {
                            Some(count as i32)
                        } else {
                            None
                        }),
                        house_documents::extracted_text_status.eq(&st),
                        house_documents::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                Ok(count)
            })
            .await
    }

    pub async fn list_house_document_pages(
        &self,
        document_id: &str,
        start_page: Option<i32>,
        end_page: Option<i32>,
    ) -> StorageResult<Vec<(i32, String)>> {
        let did = document_id.to_string();
        self.database()
            .run(move |conn| {
                let mut stmt = house_document_pages::table
                    .filter(house_document_pages::document_id.eq(&did))
                    .into_boxed();
                if let Some(sp) = start_page {
                    stmt = stmt.filter(house_document_pages::page_number.ge(sp));
                }
                if let Some(ep) = end_page {
                    stmt = stmt.filter(house_document_pages::page_number.le(ep));
                }
                let rows: Vec<(i32, String)> = stmt
                    .order(house_document_pages::page_number.asc())
                    .select((
                        house_document_pages::page_number,
                        house_document_pages::text_content,
                    ))
                    .load(conn)?;
                Ok(rows)
            })
            .await
    }

    pub async fn delete_house_document(&self, document_id: &str) -> StorageResult<bool> {
        let did = document_id.to_string();
        self.database()
            .run(move |conn| {
                diesel::delete(
                    house_document_pages::table.filter(house_document_pages::document_id.eq(&did)),
                )
                .execute(conn)?;
                diesel::delete(
                    house_asset_documents::table
                        .filter(house_asset_documents::document_id.eq(&did)),
                )
                .execute(conn)?;
                let deleted = diesel::delete(house_documents::table.find(&did)).execute(conn)?;
                Ok(deleted > 0)
            })
            .await
    }

    pub async fn search_house_document_pages(
        &self,
        query: &str,
        document_id: Option<String>,
        limit: i64,
    ) -> StorageResult<Vec<HouseDocumentPageHit>> {
        let q = query.trim().to_string();
        let lim = limit.clamp(1, 50) as usize;
        self.database()
            .run(move |conn| {
                if q.is_empty() {
                    return Ok(Vec::new());
                }
                let tokens: Vec<String> = q
                    .split_whitespace()
                    .map(|t| t.trim().to_ascii_lowercase())
                    .filter(|t| !t.is_empty())
                    .take(8)
                    .collect();
                if tokens.is_empty() {
                    return Ok(Vec::new());
                }

                let mut stmt = house_document_pages::table
                    .inner_join(house_documents::table)
                    .into_boxed();
                if let Some(did) = document_id {
                    stmt = stmt.filter(house_document_pages::document_id.eq(did));
                }
                // Match every token against either the page text or document title/number
                for tok in &tokens {
                    let pat = format!("%{}%", tok.replace('%', "\\%"));
                    stmt = stmt.filter(
                        house_document_pages::text_content
                            .like(pat.clone())
                            .or(house_documents::title.like(pat)),
                    );
                }

                type PageHitRow = (
                    String,
                    i32,
                    String,
                    String,
                    Option<String>,
                    String,
                    Option<i32>,
                    Option<String>,
                    Option<String>,
                );
                let rows: Vec<PageHitRow> = stmt
                    .order((
                        house_documents::title.asc(),
                        house_document_pages::page_number.asc(),
                    ))
                    .limit((lim * 4).min(200) as i64)
                    .select((
                        house_document_pages::document_id,
                        house_document_pages::page_number,
                        house_document_pages::text_content,
                        house_documents::title,
                        house_documents::attachment_id,
                        house_documents::match_scope,
                        house_documents::revision_match_to_owner_paperwork,
                        house_documents::archived_revision,
                        house_documents::owner_paperwork_revision,
                    ))
                    .load(conn)?;

                let ql = q.to_ascii_lowercase();
                let mut scored: Vec<(i32, HouseDocumentPageHit)> = rows
                    .into_iter()
                    .filter(|(_, _, text, _, _, _, _, _, _)| !text.trim().is_empty())
                    .map(
                        |(
                            doc_id,
                            page_number,
                            text,
                            doc_title,
                            att_id,
                            match_scope,
                            rev_match,
                            arch_rev,
                            owner_rev,
                        )| {
                            let text_lower = text.to_ascii_lowercase();
                            let title_lower = doc_title.to_ascii_lowercase();
                            let mut score = 0i32;
                            if text_lower.contains(&ql) {
                                score += 60;
                            }
                            if title_lower.contains(&ql) {
                                score += 20;
                            }
                            let mut text_token_hits = 0i32;
                            for tok in &tokens {
                                let count = text_lower.matches(tok.as_str()).count() as i32;
                                if count > 0 {
                                    text_token_hits += 1;
                                    score += 10 + count.min(6) * 2;
                                } else if title_lower.contains(tok.as_str()) {
                                    score += 5;
                                }
                            }
                            if text_token_hits == tokens.len() as i32 {
                                score += 25;
                            }
                            let snippet = build_text_snippet_multi(&text, &ql, &tokens, 240);
                            (
                                score,
                                HouseDocumentPageHit {
                                    document_id: doc_id,
                                    document_title: doc_title,
                                    attachment_id: att_id,
                                    match_scope,
                                    revision_match_to_owner_paperwork: rev_match.map(|v| v != 0),
                                    archived_revision: arch_rev,
                                    owner_paperwork_revision: owner_rev,
                                    page_number,
                                    snippet,
                                },
                            )
                        },
                    )
                    .collect();

                scored.sort_by(|a, b| {
                    b.0.cmp(&a.0)
                        .then_with(|| a.1.document_title.cmp(&b.1.document_title))
                        .then_with(|| a.1.page_number.cmp(&b.1.page_number))
                });
                scored.truncate(lim);
                Ok(scored.into_iter().map(|(_, hit)| hit).collect())
            })
            .await
    }

    pub async fn list_house_maintenance_entries(
        &self,
        asset_id: Option<String>,
        limit: i64,
    ) -> StorageResult<Vec<HouseMaintenanceEntry>> {
        let lim = limit.clamp(1, 200);
        self.database()
            .run(move |conn| {
                let mut q = house_maintenance_entries::table.into_boxed();
                if let Some(aid) = asset_id {
                    q = q.filter(house_maintenance_entries::asset_id.eq(aid));
                }
                let rows = q
                    .order((
                        house_maintenance_entries::service_date.desc(),
                        house_maintenance_entries::created_at.desc(),
                    ))
                    .limit(lim)
                    .select(HouseMaintenanceEntryRow::as_select())
                    .load::<HouseMaintenanceEntryRow>(conn)?;
                let names: HashMap<String, String> = house_assets::table
                    .select((house_assets::id, house_assets::name))
                    .load::<(String, String)>(conn)?
                    .into_iter()
                    .collect();
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let mut e: HouseMaintenanceEntry = r.into();
                        e.asset_name = names.get(&e.asset_id).cloned();
                        e
                    })
                    .collect())
            })
            .await
    }

    pub async fn upsert_house_maintenance_entry(
        &self,
        entry: &HouseMaintenanceEntry,
    ) -> StorageResult<HouseMaintenanceEntry> {
        let e = entry.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(e.created_at);
                let updated = fmt_dt(e.updated_at);
                let att_s = json_string(&e.attachment_ids);
                diesel::insert_into(house_maintenance_entries::table)
                    .values((
                        house_maintenance_entries::id.eq(&e.id),
                        house_maintenance_entries::asset_id.eq(&e.asset_id),
                        house_maintenance_entries::service_date.eq(&e.service_date),
                        house_maintenance_entries::work_performed.eq(&e.work_performed),
                        house_maintenance_entries::provider.eq(&e.provider),
                        house_maintenance_entries::cost_cents.eq(e.cost_cents),
                        house_maintenance_entries::notes.eq(&e.notes),
                        house_maintenance_entries::attachment_ids_json.eq(&att_s),
                        house_maintenance_entries::created_at.eq(&created),
                        house_maintenance_entries::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_maintenance_entries::id)
                    .do_update()
                    .set((
                        house_maintenance_entries::service_date.eq(&e.service_date),
                        house_maintenance_entries::work_performed.eq(&e.work_performed),
                        house_maintenance_entries::provider.eq(&e.provider),
                        house_maintenance_entries::cost_cents.eq(e.cost_cents),
                        house_maintenance_entries::notes.eq(&e.notes),
                        house_maintenance_entries::attachment_ids_json.eq(&att_s),
                        house_maintenance_entries::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_maintenance_entries::table
                    .find(&e.id)
                    .select(HouseMaintenanceEntryRow::as_select())
                    .first::<HouseMaintenanceEntryRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_maintenance_tasks(
        &self,
        asset_id: Option<String>,
    ) -> StorageResult<Vec<HouseMaintenanceTask>> {
        self.database()
            .run(move |conn| {
                let mut q = house_maintenance_tasks::table.into_boxed();
                if let Some(aid) = asset_id {
                    q = q.filter(house_maintenance_tasks::asset_id.eq(aid));
                }
                let rows = q
                    .order((
                        house_maintenance_tasks::next_due_at.asc(),
                        house_maintenance_tasks::created_at.desc(),
                    ))
                    .select(HouseMaintenanceTaskRow::as_select())
                    .load::<HouseMaintenanceTaskRow>(conn)?;
                let names: HashMap<String, String> = house_assets::table
                    .select((house_assets::id, house_assets::name))
                    .load::<(String, String)>(conn)?
                    .into_iter()
                    .collect();
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let mut t: HouseMaintenanceTask = r.into();
                        t.asset_name = names.get(&t.asset_id).cloned();
                        t
                    })
                    .collect())
            })
            .await
    }

    pub async fn upsert_house_maintenance_task(
        &self,
        task: &HouseMaintenanceTask,
    ) -> StorageResult<HouseMaintenanceTask> {
        let t = task.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(t.created_at);
                let updated = fmt_dt(t.updated_at);
                let last_c = t.last_completed_at.map(fmt_dt);
                let next_d = t.next_due_at.map(fmt_dt);
                diesel::insert_into(house_maintenance_tasks::table)
                    .values((
                        house_maintenance_tasks::id.eq(&t.id),
                        house_maintenance_tasks::asset_id.eq(&t.asset_id),
                        house_maintenance_tasks::title.eq(&t.title),
                        house_maintenance_tasks::description.eq(&t.description),
                        house_maintenance_tasks::recurrence_days.eq(t.recurrence_days),
                        house_maintenance_tasks::recurrence_rule.eq(&t.recurrence_rule),
                        house_maintenance_tasks::last_completed_at.eq(&last_c),
                        house_maintenance_tasks::next_due_at.eq(&next_d),
                        house_maintenance_tasks::status.eq(&t.status),
                        house_maintenance_tasks::created_at.eq(&created),
                        house_maintenance_tasks::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_maintenance_tasks::id)
                    .do_update()
                    .set((
                        house_maintenance_tasks::asset_id.eq(&t.asset_id),
                        house_maintenance_tasks::title.eq(&t.title),
                        house_maintenance_tasks::description.eq(&t.description),
                        house_maintenance_tasks::recurrence_days.eq(t.recurrence_days),
                        house_maintenance_tasks::recurrence_rule.eq(&t.recurrence_rule),
                        house_maintenance_tasks::last_completed_at.eq(&last_c),
                        house_maintenance_tasks::next_due_at.eq(&next_d),
                        house_maintenance_tasks::status.eq(&t.status),
                        house_maintenance_tasks::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_maintenance_tasks::table
                    .find(&t.id)
                    .select(HouseMaintenanceTaskRow::as_select())
                    .first::<HouseMaintenanceTaskRow>(conn)?;
                let mut saved: HouseMaintenanceTask = row.into();
                saved.asset_name = house_assets::table
                    .find(&saved.asset_id)
                    .select(house_assets::name)
                    .first::<String>(conn)
                    .optional()?;
                Ok(saved)
            })
            .await
    }

    pub async fn get_house_maintenance_task(
        &self,
        id: &str,
    ) -> StorageResult<Option<HouseMaintenanceTask>> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let Some(row) = house_maintenance_tasks::table
                    .find(&id)
                    .select(HouseMaintenanceTaskRow::as_select())
                    .first::<HouseMaintenanceTaskRow>(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let mut task: HouseMaintenanceTask = row.into();
                task.asset_name = house_assets::table
                    .find(&task.asset_id)
                    .select(house_assets::name)
                    .first::<String>(conn)
                    .optional()?;
                Ok(Some(task))
            })
            .await
    }

    pub async fn delete_house_maintenance_task(&self, id: &str) -> StorageResult<bool> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let n = diesel::delete(house_maintenance_tasks::table.find(&id)).execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn list_house_questions(
        &self,
        asset_id: Option<String>,
        system_id: Option<String>,
        status: Option<String>,
    ) -> StorageResult<Vec<HouseVerificationQuestion>> {
        self.database()
            .run(move |conn| {
                let mut q = house_verification_questions::table.into_boxed();
                if let Some(aid) = asset_id {
                    q = q.filter(house_verification_questions::asset_id.eq(aid));
                }
                if let Some(sid) = system_id {
                    q = q.filter(house_verification_questions::system_id.eq(sid));
                }
                if let Some(st) = status {
                    q = q.filter(house_verification_questions::status.eq(st));
                }
                let rows = q
                    .order((
                        house_verification_questions::status.asc(),
                        house_verification_questions::created_at.asc(),
                    ))
                    .select(HouseQuestionRow::as_select())
                    .load::<HouseQuestionRow>(conn)?;
                let names: HashMap<String, String> = house_assets::table
                    .select((house_assets::id, house_assets::name))
                    .load::<(String, String)>(conn)?
                    .into_iter()
                    .collect();
                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let mut item: HouseVerificationQuestion = r.into();
                        item.asset_name = item
                            .asset_id
                            .as_ref()
                            .and_then(|aid| names.get(aid).cloned());
                        item
                    })
                    .collect())
            })
            .await
    }

    pub async fn find_house_question_by_source_key(
        &self,
        source_key: &str,
    ) -> StorageResult<Option<HouseVerificationQuestion>> {
        let sk = source_key.to_string();
        self.database()
            .run(move |conn| {
                let row = house_verification_questions::table
                    .filter(house_verification_questions::source_key.eq(&sk))
                    .select(HouseQuestionRow::as_select())
                    .first::<HouseQuestionRow>(conn)
                    .optional()?;
                Ok(row.map(Into::into))
            })
            .await
    }

    pub async fn get_house_question(&self, id: &str) -> StorageResult<HouseVerificationQuestion> {
        let id = id.to_string();
        self.database()
            .run(move |conn| {
                let row = house_verification_questions::table
                    .find(&id)
                    .select(HouseQuestionRow::as_select())
                    .first::<HouseQuestionRow>(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("house question {id}")))?;
                Ok(row.into())
            })
            .await
    }

    pub async fn upsert_house_question(
        &self,
        question: &HouseVerificationQuestion,
    ) -> StorageResult<HouseVerificationQuestion> {
        let q = question.clone();
        self.database()
            .run(move |conn| {
                let created = fmt_dt(q.created_at);
                let updated = fmt_dt(q.updated_at);
                let resolved = q.resolved_at.map(fmt_dt);
                diesel::insert_into(house_verification_questions::table)
                    .values((
                        house_verification_questions::id.eq(&q.id),
                        house_verification_questions::source_record_id.eq(&q.source_record_id),
                        house_verification_questions::source_key.eq(&q.source_key),
                        house_verification_questions::asset_id.eq(&q.asset_id),
                        house_verification_questions::system_id.eq(&q.system_id),
                        house_verification_questions::question.eq(&q.question),
                        house_verification_questions::status.eq(&q.status),
                        house_verification_questions::resolution_answer.eq(&q.resolution_answer),
                        house_verification_questions::resolution_evidence_ref
                            .eq(&q.resolution_evidence_ref),
                        house_verification_questions::resolved_at.eq(&resolved),
                        house_verification_questions::created_at.eq(&created),
                        house_verification_questions::updated_at.eq(&updated),
                    ))
                    .on_conflict(house_verification_questions::id)
                    .do_update()
                    .set((
                        house_verification_questions::question.eq(&q.question),
                        house_verification_questions::status.eq(&q.status),
                        house_verification_questions::resolution_answer.eq(&q.resolution_answer),
                        house_verification_questions::resolution_evidence_ref
                            .eq(&q.resolution_evidence_ref),
                        house_verification_questions::resolved_at.eq(&resolved),
                        house_verification_questions::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                let row = house_verification_questions::table
                    .find(&q.id)
                    .select(HouseQuestionRow::as_select())
                    .first::<HouseQuestionRow>(conn)?;
                Ok(row.into())
            })
            .await
    }

    pub async fn list_house_observations(
        &self,
        asset_id: &str,
        limit: i64,
    ) -> StorageResult<Vec<HouseObservation>> {
        let aid = asset_id.to_string();
        let lim = limit.clamp(1, 100);
        self.database()
            .run(move |conn| {
                let rows = house_observations::table
                    .filter(house_observations::asset_id.eq(&aid))
                    .order(house_observations::observed_at.desc())
                    .limit(lim)
                    .select(HouseObservationRow::as_select())
                    .load::<HouseObservationRow>(conn)?;
                Ok(rows.into_iter().map(Into::into).collect())
            })
            .await
    }

    pub async fn insert_house_observation(
        &self,
        obs: &HouseObservation,
    ) -> StorageResult<HouseObservation> {
        let o = obs.clone();
        self.database()
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let val_s = json_string(&o.value);
                    let obs_at = fmt_dt(o.observed_at);
                    let meta_s = json_string(&o.metadata);
                    diesel::insert_into(house_observations::table)
                        .values((
                            house_observations::id.eq(&o.id),
                            house_observations::asset_id.eq(&o.asset_id),
                            house_observations::metric.eq(&o.metric),
                            house_observations::value_json.eq(&val_s),
                            house_observations::unit.eq(&o.unit),
                            house_observations::source.eq(&o.source),
                            house_observations::quality.eq(&o.quality),
                            house_observations::observed_at.eq(&obs_at),
                            house_observations::metadata_json.eq(&meta_s),
                        ))
                        .execute(tx)?;

                    // Mirror observation atomically into unified `telemetry_points`
                    let candidate_resource_id = o
                        .metadata
                        .get("resource_id")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .or_else(|| {
                            house_assets::table
                                .find(&o.asset_id)
                                .select(house_assets::linked_resource_id)
                                .first::<Option<String>>(tx)
                                .ok()
                                .flatten()
                        });

                    let resolved_resource = if let Some(ref rid) = candidate_resource_id {
                        resources::table
                            .find(rid)
                            .select((resources::id, resources::integration_instance_id))
                            .first::<(String, String)>(tx)
                            .optional()?
                    } else {
                        None
                    };

                    let (resource_uuid, instance_uuid) = match resolved_resource {
                        Some((rid, iid)) => (
                            uuid::Uuid::parse_str(&rid).ok(),
                            uuid::Uuid::parse_str(&iid).ok(),
                        ),
                        None => (None, None),
                    };

                    let metric_value = match &o.value {
                        Value::Number(n) => n
                            .as_f64()
                            .filter(|v| v.is_finite())
                            .map(MetricValue::Number)
                            .unwrap_or_else(|| MetricValue::Text(val_s.clone())),
                        Value::Bool(b) => MetricValue::Bool(*b),
                        Value::String(s) => MetricValue::Text(s.clone()),
                        _ => MetricValue::Text(val_s.clone()),
                    };

                    let mut tags = BTreeMap::new();
                    if let Some(obj) = o.metadata.as_object() {
                        for (k, v) in obj {
                            match v {
                                Value::String(s) => {
                                    tags.insert(k.clone(), s.clone());
                                }
                                Value::Number(n) => {
                                    tags.insert(k.clone(), n.to_string());
                                }
                                Value::Bool(b) => {
                                    tags.insert(k.clone(), b.to_string());
                                }
                                _ => {}
                            }
                        }
                    }
                    if !o.quality.trim().is_empty() && !tags.contains_key("quality") {
                        tags.insert("quality".to_string(), o.quality.clone());
                    }

                    let provider_key = if o.source.trim().is_empty() {
                        "house_observation".to_string()
                    } else {
                        o.source.trim().to_string()
                    };

                    let sample = TelemetrySample {
                        id: o.id.clone(),
                        ts: o.observed_at,
                        resource_id: resource_uuid,
                        asset_id: Some(o.asset_id.clone()),
                        integration_instance_id: instance_uuid,
                        provider_key,
                        metric: canonicalize_metric_name(&o.metric).into_owned(),
                        value: metric_value,
                        unit: o.unit.clone(),
                        tags,
                        resolution: "raw".to_string(),
                    };
                    crate::repositories::insert_telemetry_batch_sync(tx, &[sample])?;

                    let row = house_observations::table
                        .find(&o.id)
                        .select(HouseObservationRow::as_select())
                        .first::<HouseObservationRow>(tx)?;
                    Ok(row.into())
                })
            })
            .await
    }
}

fn build_text_snippet_multi(
    text: &str,
    phrase_lower: &str,
    tokens: &[String],
    max_chars: usize,
) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = normalized.to_ascii_lowercase();
    let match_pos = lower
        .find(phrase_lower)
        .or_else(|| tokens.iter().filter_map(|t| lower.find(t.as_str())).min());
    if let Some(byte_pos) = match_pos {
        let start = normalized
            .char_indices()
            .map(|(i, _)| i)
            .take_while(|&i| i <= byte_pos.saturating_sub(64))
            .last()
            .unwrap_or(0);
        let snippet: String = normalized[start..].chars().take(max_chars).collect();
        let prefix = if start > 0 { "…" } else { "" };
        let suffix = if normalized[start..].chars().count() > max_chars {
            "…"
        } else {
            ""
        };
        format!("{prefix}{snippet}{suffix}")
    } else {
        let snippet: String = normalized.chars().take(max_chars).collect();
        let _ = json!({});
        snippet
    }
}
