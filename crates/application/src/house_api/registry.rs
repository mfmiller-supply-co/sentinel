use std::collections::{BTreeMap, HashMap};

use chrono::Utc;
use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, HouseAsset, HouseAssetDetail, HouseAssetSpecification,
    HouseAttachment, HouseCircuit, HouseDocument, HouseObservation, HouseOverview,
    HouseRelationship, HouseStorageRoot, HouseSystemSummary, PermissionScope,
};

use crate::service::AppService;

use super::helpers::{map_storage, non_empty, require_scope};
use super::types::{
    CreateHouseCircuitInput, UpdateHouseAssetInput, UpdateHouseCircuitInput,
    UpsertHouseRelationshipInput, UpsertHouseSpecInput,
};

impl AppService {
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
}
