//! Multimodal Chat File, Photo & PDF Upload Engine for Sentinel AI.
//!
//! Allows the homeowner to snap photos (appliance nameplates, breaker panels, receipts, diagrams)
//! or upload PDFs / Markdown / config files directly inside `/assistant` chat:
//! - Stores uploads safely under `<house_managed_files_dir>/chat_uploads/` with strict ID confinement
//! - Serves authenticated thumbnails & previews via `GET /api/v1/ai/chat/uploads/{upload_id}`
//! - Feeds uploaded images inline to multimodal vision models (Gemini / OpenAI / Anthropic) and
//!   extracts PDF / text excerpts so the agent can read and reason over the file immediately
//! - Provides deterministic agent tools to file any uploaded photo/PDF straight into the
//!   **House Operations Registry** (creating or linking a House Asset & indexing PDF manuals)
//!   or into the **Infrastructure Runbook** (`_assets/` or `.md` page).

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::{ActorContext, DomainError, DomainResult, HouseAsset, PermissionScope};

use crate::service::AppService;

const MAX_CHAT_UPLOAD_BYTES: usize = 25 * 1024 * 1024; // 25 MiB (PDFs + high-res photos)
pub const MAX_INLINE_VISION_BYTES: usize = 12 * 1024 * 1024; // 12 MiB inline base64 cap for LLM vision

/// Extracts `upload_id` values for any `[[upload:image|<id>|<name>]]` markers embedded in recent chat messages.
pub fn extract_image_upload_ids(content: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("[[upload:image|") {
        let after = &rest[start + "[[upload:image|".len()..];
        if let Some(end) = after.find("]]") {
            let inner = &after[..end];
            if let Some(id) = inner.split('|').next()
                && validate_upload_id(id).is_ok()
            {
                ids.push(id.to_string());
            }
            rest = &after[end + 2..];
        } else {
            break;
        }
    }
    ids
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ChatUploadMeta {
    pub upload_id: String,
    pub filename: String,
    pub mime_type: String,
    /// `"image"` | `"pdf"` | `"text"`
    pub kind: String,
    pub byte_size: usize,
    pub preview_url: String,
    #[serde(default)]
    pub text_excerpt: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedChatAttachment {
    pub meta: ChatUploadMeta,
    pub bytes: Vec<u8>,
}

fn validate_upload_id(raw: &str) -> DomainResult<String> {
    let trimmed = raw.trim();
    if trimmed.len() < 8
        || trimmed.len() > 80
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(DomainError::Validation("invalid upload_id".into()));
    }
    Ok(trimmed.to_string())
}

fn sanitize_upload_filename(raw: &str) -> String {
    let base = std::path::Path::new(raw)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "upload.bin".into());
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        format!("upload_{}", cleaned.trim_start_matches('.'))
    } else {
        cleaned
    }
}

fn classify_upload_kind(filename: &str, mime_type: &str) -> DomainResult<(String, String)> {
    let lower_name = filename.to_ascii_lowercase();
    let ext = lower_name.rsplit('.').next().unwrap_or("");
    let lower_mime = mime_type.trim().to_ascii_lowercase();

    let (kind, normalized_mime) = if lower_mime.starts_with("image/")
        || matches!(
            ext,
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "heic" | "heif"
        ) {
        let m = if lower_mime.starts_with("image/") && lower_mime != "image/*" {
            lower_mime
        } else {
            match ext {
                "png" => "image/png",
                "webp" => "image/webp",
                "gif" => "image/gif",
                "heic" => "image/heic",
                "heif" => "image/heif",
                _ => "image/jpeg",
            }
            .to_string()
        };
        ("image".to_string(), m)
    } else if lower_mime == "application/pdf" || ext == "pdf" {
        ("pdf".to_string(), "application/pdf".to_string())
    } else if lower_mime.starts_with("text/")
        || matches!(
            ext,
            "md" | "markdown"
                | "txt"
                | "json"
                | "yaml"
                | "yml"
                | "toml"
                | "log"
                | "csv"
                | "conf"
                | "ini"
        )
    {
        let m = if lower_mime.starts_with("text/") {
            lower_mime
        } else if ext == "md" || ext == "markdown" {
            "text/markdown".to_string()
        } else if ext == "json" {
            "application/json".to_string()
        } else {
            "text/plain".to_string()
        };
        ("text".to_string(), m)
    } else {
        return Err(DomainError::Validation(
            "Unsupported file type. Upload a photo (JPG/PNG/WEBP/HEIC), PDF, or Markdown/text/config file."
                .into(),
        ));
    };
    Ok((kind, normalized_mime))
}

fn extract_pdf_preview_text(bytes: &[u8]) -> Option<String> {
    let mut child = Command::new("pdftotext")
        .args(["-f", "1", "-l", "6", "-", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(bytes);
    }
    let output = child.wait_with_output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let cleaned: String = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(5_500)
        .collect();
    if cleaned.len() >= 20 {
        Some(cleaned)
    } else {
        None
    }
}

fn normalize_house_system_id(raw: Option<&str>) -> String {
    match raw
        .unwrap_or("general")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "hvac" | "heating" | "cooling" | "climate" => "hvac",
        "plumbing" | "water" => "plumbing",
        "electrical" | "panel" | "breaker" | "power" => "electrical",
        "appliances" | "appliance" | "kitchen" | "laundry" => "appliances",
        "network" | "networking" | "homelab" | "it" | "server" => "network",
        "security" | "cameras" | "locks" => "security",
        "exterior" | "roof" | "garage" | "yard" => "exterior",
        _ => "general",
    }
    .to_string()
}

impl AppService {
    fn chat_uploads_dir(&self) -> PathBuf {
        self.house_storage_config()
            .managed_files_dir
            .join("chat_uploads")
    }

    /// Saves a photo, PDF, or text/Markdown file uploaded inside `/assistant` chat.
    pub async fn save_chat_upload(
        &self,
        actor: &ActorContext,
        filename: &str,
        mime_type: &str,
        bytes: Vec<u8>,
    ) -> DomainResult<ChatUploadMeta> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        if bytes.is_empty() || bytes.len() > MAX_CHAT_UPLOAD_BYTES {
            return Err(DomainError::Validation(format!(
                "Uploaded file must be between 1 byte and {} MiB.",
                MAX_CHAT_UPLOAD_BYTES / (1024 * 1024)
            )));
        }

        let safe_name = sanitize_upload_filename(filename);
        let (kind, normalized_mime) = classify_upload_kind(&safe_name, mime_type)?;
        let upload_id = format!("cup-{}", uuid::Uuid::now_v7());
        let dir = self.chat_uploads_dir();
        let byte_size = bytes.len();

        let kind_cl = kind.clone();
        let bytes_for_extract = if kind == "pdf" || kind == "text" {
            Some(bytes.clone())
        } else {
            None
        };
        let upload_id_cl = upload_id.clone();

        let text_excerpt = tokio::task::spawn_blocking(move || -> DomainResult<Option<String>> {
            fs::create_dir_all(&dir)
                .map_err(|e| DomainError::Internal(format!("create chat_uploads dir: {e}")))?;
            let bin_path = dir.join(format!("{upload_id_cl}.bin"));
            fs::write(&bin_path, &bytes)
                .map_err(|e| DomainError::Internal(format!("write chat upload: {e}")))?;

            let excerpt = match (kind_cl.as_str(), bytes_for_extract) {
                ("pdf", Some(ref data)) => extract_pdf_preview_text(data),
                ("text", Some(ref data)) => {
                    let s = String::from_utf8_lossy(data);
                    let trimmed: String = s.trim().chars().take(7_000).collect();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed)
                    }
                }
                _ => None,
            };
            Ok(excerpt)
        })
        .await
        .map_err(|e| DomainError::Internal(format!("chat upload task failed: {e}")))??;

        let meta = ChatUploadMeta {
            upload_id: upload_id.clone(),
            filename: safe_name,
            mime_type: normalized_mime,
            kind,
            byte_size,
            preview_url: format!("/api/v1/ai/chat/uploads/{upload_id}"),
            text_excerpt,
            created_at: Utc::now().to_rfc3339(),
        };

        let meta_path = self
            .chat_uploads_dir()
            .join(format!("{upload_id}.meta.json"));
        let meta_bytes = serde_json::to_vec_pretty(&meta)
            .map_err(|e| DomainError::Internal(format!("serialize upload meta: {e}")))?;
        fs::write(&meta_path, meta_bytes)
            .map_err(|e| DomainError::Internal(format!("write upload meta: {e}")))?;

        Ok(meta)
    }

    /// Reads an uploaded chat file + metadata back from disk with strict ID validation.
    pub async fn read_chat_upload(
        &self,
        actor: &ActorContext,
        upload_id: &str,
    ) -> DomainResult<ResolvedChatAttachment> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let clean_id = validate_upload_id(upload_id)?;
        let dir = self.chat_uploads_dir();
        tokio::task::spawn_blocking(move || -> DomainResult<ResolvedChatAttachment> {
            let meta_path = dir.join(format!("{clean_id}.meta.json"));
            let bin_path = dir.join(format!("{clean_id}.bin"));
            if !meta_path.exists() || !bin_path.exists() {
                return Err(DomainError::NotFound("uploaded chat file not found".into()));
            }
            let meta_raw = fs::read(&meta_path)
                .map_err(|e| DomainError::Internal(format!("read upload meta: {e}")))?;
            let meta: ChatUploadMeta = serde_json::from_slice(&meta_raw)
                .map_err(|e| DomainError::Internal(format!("parse upload meta: {e}")))?;
            let bytes = fs::read(&bin_path)
                .map_err(|e| DomainError::Internal(format!("read upload bytes: {e}")))?;
            Ok(ResolvedChatAttachment { meta, bytes })
        })
        .await
        .map_err(|e| DomainError::Internal(format!("read chat upload task failed: {e}")))?
    }

    /// Resolves multiple uploaded attachment IDs cleanly (ignoring missing IDs).
    pub async fn resolve_chat_attachments(
        &self,
        actor: &ActorContext,
        ids: &[String],
    ) -> Vec<ResolvedChatAttachment> {
        let mut out = Vec::new();
        for id in ids.iter().take(4) {
            if let Ok(att) = self.read_chat_upload(actor, id).await {
                out.push(att);
            }
        }
        out
    }

    /// Files an uploaded chat photo or PDF directly into the **House Operations Registry**,
    /// linking to an existing House Asset OR creating a new House Asset with extracted
    /// manufacturer/model/serial/location metadata and indexing PDFs into House Manuals.
    pub async fn ai_save_upload_to_house_registry(
        &self,
        actor: &ActorContext,
        args: &Value,
        allow_auto_mutate: bool,
        explicit_approval: bool,
    ) -> Value {
        let upload_id = args
            .get("upload_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if upload_id.is_empty() {
            return json!({ "error": "upload_id is required (use the uploaded file's cup-... ID)." });
        }
        let resolved = match self.read_chat_upload(actor, upload_id).await {
            Ok(r) => r,
            Err(e) => return json!({ "error": e.to_string() }),
        };

        let create_asset = args
            .get("create_asset")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let req_asset_id = args
            .get("asset_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let req_asset_name = args
            .get("asset_name")
            .or_else(|| args.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        // Try matching an existing House Asset unless explicitly creating a new one
        let existing_assets = self
            .store()
            .list_house_assets(None)
            .await
            .unwrap_or_default();
        let matched_asset = if !create_asset {
            if let Some(ref aid) = req_asset_id {
                existing_assets.iter().find(|a| a.id == *aid).cloned()
            } else if let Some(ref aname) = req_asset_name {
                let needle = aname.to_ascii_lowercase();
                existing_assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase() == needle)
                    .or_else(|| {
                        existing_assets
                            .iter()
                            .find(|a| a.name.to_ascii_lowercase().contains(&needle))
                    })
                    .cloned()
            } else {
                None
            }
        } else {
            None
        };

        let target_label = if let Some(ref a) = matched_asset {
            format!(
                "Save “{}” to House Registry asset “{}”",
                resolved.meta.filename, a.name
            )
        } else if create_asset {
            format!(
                "Create House Registry asset “{}” & attach “{}”",
                req_asset_name.as_deref().unwrap_or(&resolved.meta.filename),
                resolved.meta.filename
            )
        } else {
            format!(
                "Import “{}” into House Registry Manuals/Attachments",
                resolved.meta.filename
            )
        };

        if (!allow_auto_mutate && !explicit_approval)
            || (!actor.has_scope(PermissionScope::Control)
                && !actor.has_scope(PermissionScope::Admin))
        {
            return json!({
                "pending_approval": true,
                "tool_name": "save_upload_to_house_registry",
                "arguments": args,
                "filename": resolved.meta.filename,
                "summary": target_label,
            });
        }

        // Optionally create a brand-new House Asset if requested and no existing match was used
        let mut final_asset_id = matched_asset.as_ref().map(|a| a.id.clone());
        let mut final_asset_name = matched_asset.as_ref().map(|a| a.name.clone());
        let mut created_new_asset = false;

        if final_asset_id.is_none() && create_asset {
            let asset_name = req_asset_name
                .clone()
                .unwrap_or_else(|| resolved.meta.filename.clone());
            let system_id =
                normalize_house_system_id(args.get("system_id").and_then(Value::as_str));
            let category = args
                .get("category")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("equipment")
                .to_string();
            let loc_text = args
                .get("location_text")
                .or_else(|| args.get("location"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let loc_id = if let Some(ref lt) = loc_text {
                self.store()
                    .ensure_house_location(lt)
                    .await
                    .ok()
                    .map(|l| l.id)
            } else {
                None
            };
            let now = Utc::now();
            let new_id = format!("hasset-{}", uuid::Uuid::now_v7());
            let _ = self.store().ensure_default_house_systems().await;
            let new_asset = HouseAsset {
                id: new_id.clone(),
                source_record_id: None,
                source_id: None,
                system_id,
                category,
                location_id: loc_id,
                location_text: loc_text,
                name: asset_name.clone(),
                purpose: args
                    .get("purpose")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                manufacturer: args
                    .get("manufacturer")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                model: args
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                candidate_model: None,
                serial: args
                    .get("serial")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                identification_status: "label_reported".into(),
                equipment_status: "documented".into(),
                connectivity_status: "not_connected".into(),
                linked_resource_id: None,
                install_date: None,
                sentinel_notes: vec![format!(
                    "Created from Sentinel AI chat upload ({})",
                    resolved.meta.filename
                )],
                configuration_notes: Vec::new(),
                extra_fields: json!({}),
                field_provenance: BTreeMap::new(),
                import_conflicts: Vec::new(),
                created_at: now,
                updated_at: now,
            };
            match self.store().upsert_house_asset(&new_asset).await {
                Ok(saved_asset) => {
                    final_asset_id = Some(saved_asset.id);
                    final_asset_name = Some(saved_asset.name);
                    created_new_asset = true;
                }
                Err(e) => return json!({ "error": format!("Failed to create House Asset: {e}") }),
            }
        }

        let title = args
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let description = args
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let role = args
            .get("role")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        match self
            .upload_house_attachment(
                actor,
                &resolved.meta.filename,
                &resolved.meta.mime_type,
                resolved.bytes,
                final_asset_id.clone(),
                role,
                title,
                description,
            )
            .await
        {
            Ok(saved) => {
                crate::ai_vector::bump_knowledge_cache_epoch();
                let route = if let Some(ref aid) = final_asset_id {
                    format!("/house/assets/{aid}")
                } else if saved.kind == "manual_pdf" {
                    "/house/manuals".to_string()
                } else {
                    "/house".to_string()
                };
                let summary = match (&final_asset_name, saved.kind.as_str(), created_new_asset) {
                    (Some(aname), "manual_pdf", true) => format!(
                        "Created “{aname}” & indexed PDF manual “{}” in House Registry",
                        saved.title
                    ),
                    (Some(aname), "manual_pdf", false) => {
                        format!("Indexed PDF manual “{}” & linked to “{aname}”", saved.title)
                    }
                    (Some(aname), _, true) => format!(
                        "Created “{aname}” & attached “{}” in House Registry",
                        saved.title
                    ),
                    (Some(aname), _, false) => {
                        format!("Attached “{}” to “{aname}” in House Registry", saved.title)
                    }
                    (None, "manual_pdf", _) => {
                        format!("Indexed PDF manual “{}” into House Manuals", saved.title)
                    }
                    (None, _, _) => {
                        format!("Saved “{}” to House Registry", saved.title)
                    }
                };
                json!({
                    "ok": true,
                    "attachment_id": saved.id,
                    "kind": saved.kind,
                    "title": saved.title,
                    "filename": saved.filename,
                    "asset_id": final_asset_id,
                    "asset_name": final_asset_name,
                    "created_new_asset": created_new_asset,
                    "route": route,
                    "summary": summary,
                })
            }
            Err(e) => json!({ "error": e.to_string() }),
        }
    }

    /// Guarded 1-tap import of an uploaded chat image/PDF into Runbook `_assets/` or `.md` into Runbook wiki.
    pub async fn ai_save_upload_to_runbook(
        &self,
        actor: &ActorContext,
        args: &Value,
        explicit_approval: bool,
    ) -> Value {
        let upload_id = args
            .get("upload_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if upload_id.is_empty() {
            return json!({ "error": "upload_id is required." });
        }
        let resolved = match self.read_chat_upload(actor, upload_id).await {
            Ok(r) => r,
            Err(e) => return json!({ "error": e.to_string() }),
        };
        let target_name = args
            .get("filename")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&resolved.meta.filename)
            .to_string();
        let overwrite = args
            .get("overwrite")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let is_md = target_name.to_ascii_lowercase().ends_with(".md");

        let summary = if is_md {
            format!("Import Markdown page “{target_name}” into Infrastructure Runbook")
        } else {
            format!("Upload “{target_name}” into Infrastructure Runbook `_assets/`")
        };

        if !explicit_approval
            || (!actor.has_scope(PermissionScope::Control)
                && !actor.has_scope(PermissionScope::Admin))
        {
            return json!({
                "pending_approval": true,
                "tool_name": "save_upload_to_runbook",
                "arguments": {
                    "upload_id": upload_id,
                    "filename": target_name,
                    "overwrite": overwrite,
                },
                "filename": target_name,
                "summary": summary,
            });
        }

        if is_md {
            match self
                .runbook_upload_markdown(actor, &target_name, resolved.bytes, overwrite)
                .await
            {
                Ok(page) => {
                    crate::ai_vector::bump_knowledge_cache_epoch();
                    json!({
                        "ok": true,
                        "kind": "page",
                        "slug": page.slug,
                        "title": page.title,
                        "route": format!("/runbook?page={}", page.slug),
                        "summary": format!("Imported Runbook page “{}”", page.title),
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            }
        } else {
            match self
                .runbook_upload_asset(
                    actor,
                    &target_name,
                    resolved.bytes,
                    Some(&resolved.meta.mime_type),
                )
                .await
            {
                Ok(asset) => json!({
                    "ok": true,
                    "kind": "asset",
                    "filename": asset.filename,
                    "url": asset.url,
                    "markdown": asset.markdown,
                    "route": "/runbook",
                    "summary": format!("Uploaded “{}” to Runbook _assets/", asset.filename),
                }),
                Err(e) => json!({ "error": e.to_string() }),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_upload_ids_and_filenames() {
        assert!(validate_upload_id("cup-019b1234-5678-7000-8000-abcdef123456").is_ok());
        assert!(validate_upload_id("../etc/passwd").is_err());
        assert!(validate_upload_id("short").is_err());
        assert_eq!(
            sanitize_upload_filename("../../My Furnace Manual (2026).pdf"),
            "My_Furnace_Manual__2026_.pdf"
        );
    }

    #[test]
    fn classifies_supported_upload_types() {
        assert_eq!(
            classify_upload_kind("nameplate.jpg", "image/jpeg").ok(),
            Some(("image".to_string(), "image/jpeg".to_string()))
        );
        assert_eq!(
            classify_upload_kind("manual.pdf", "application/octet-stream").ok(),
            Some(("pdf".to_string(), "application/pdf".to_string()))
        );
        assert!(classify_upload_kind("payload.exe", "application/x-msdownload").is_err());
    }

    #[test]
    fn extracts_image_upload_ids_from_chat_markers() {
        let content = "Check this error\n[[upload:image|cup-019b1234-5678-7000-8000-abcdef123456|photo.png]]\n[[upload:pdf|cup-019b1234-5678-7000-8000-abcdef123457|manual.pdf]]\n[[upload:image|../bad|evil.png]]\n[[upload:image|cup-019b1234-5678-7000-8000-abcdef123458|second.jpg]]";
        assert_eq!(
            extract_image_upload_ids(content),
            vec![
                "cup-019b1234-5678-7000-8000-abcdef123456".to_string(),
                "cup-019b1234-5678-7000-8000-abcdef123458".to_string(),
            ]
        );
    }
}
