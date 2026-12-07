use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, HouseAsset, HouseAttachment, HouseDocument,
    HouseDocumentPageHit, PermissionScope,
};

use crate::house_files::{
    ensure_image_thumbnail, extract_pdf_pages_text, index_root_files_safely,
    resolve_contained_existing_file, resolve_photo_from_index, sha256_file, validate_relative_path,
};
use crate::service::AppService;

use super::helpers::{map_storage, non_empty, require_scope};
use super::types::{ImportManualUrlInput, ResolveAttachmentInput};

impl AppService {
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

    pub(super) async fn index_single_pdf_document(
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
}
