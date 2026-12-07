use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, HouseAsset, HouseAssetSpecification, HouseAttachment,
    HouseCircuit, HouseDocument, HouseImportRunSummary, HouseRelationship,
    HouseVerificationQuestion, PermissionScope,
};
use sentinel_storage::house_repo::NewHouseImportRun;

use crate::house_files::{extract_zip_safely, resolve_contained_existing_file, sha256_file};
use crate::service::AppService;

use super::helpers::{
    category_to_system_id, circuit_stable_key, classify_document_match_scope, collect_extra_fields,
    detect_asset_conflicts, infer_archived_revision, infer_question_system_id,
    is_field_user_modified, map_storage, merge_opt_field, merge_string_field, require_scope,
    short_hash,
};
use super::types::StageImportPreview;

impl AppService {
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
