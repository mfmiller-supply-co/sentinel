//! Canonical application service layer for Sentinel House:
//! - Lossless repeatable staging/commit importer (JSON & ZIP bundles)
//! - Field-level provenance, user-edit preservation, and import conflict surfacing
//! - NAS photo resolution, ambiguity review, and Sentinel-managed writable uploads
//! - Per-page PDF text extraction & unified House search
//! - Electrical directory, typed relationships, maintenance logs/tasks, verification questions,
//!   and read-only telemetry observations.

mod helpers;
mod importer;
mod maintenance;
mod manuals_media;
mod registry;
mod types;

pub use helpers::{
    category_to_system_id, circuit_stable_key, classify_document_match_scope,
    default_house_storage_from_data_dir,
};
pub use types::*;

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use serde_json::Value;

use sentinel_core::{DomainEvent, DomainResult, HouseAttachment, HouseStorageRoot};

use crate::house_files::{evaluate_root_availability, resolve_contained_existing_file};
use crate::service::AppService;

use helpers::map_storage;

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

    pub(super) async fn emit_house_event(&self, event_type: &str, payload: Value) {
        let ev = DomainEvent::new(event_type, "house", None, payload);
        self.events().publish(ev).await;
    }

    pub(super) async fn root_map(&self) -> DomainResult<HashMap<String, HouseStorageRoot>> {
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

    pub(super) fn compute_attachment_availability(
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

    pub(super) fn has_fallback_file(
        att: &HouseAttachment,
        roots: &HashMap<String, HouseStorageRoot>,
    ) -> bool {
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
}
