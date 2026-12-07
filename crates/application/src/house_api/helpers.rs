use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, HouseAsset, HouseFieldConflict, PermissionScope,
};

use crate::house_files::HouseStorageConfig;

pub(super) fn map_storage(err: sentinel_storage::StorageError) -> DomainError {
    match err {
        sentinel_storage::StorageError::NotFound(m) => DomainError::NotFound(m),
        other => DomainError::Internal(other.to_string()),
    }
}

pub(super) fn require_scope(actor: &ActorContext, scope: PermissionScope) -> DomainResult<()> {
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
pub(super) fn infer_archived_revision(doc: &Value) -> Option<String> {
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

pub(super) fn non_empty(s: String) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

pub(super) fn is_field_user_modified(prov: &BTreeMap<String, Value>, field: &str) -> bool {
    prov.get(field)
        .and_then(|v| v.get("user_modified"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn merge_string_field(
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
pub(super) fn merge_opt_field(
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

pub(super) fn detect_asset_conflicts(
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

pub(super) fn collect_extra_fields(val: &Value, known_keys: &[&str]) -> Value {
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

pub(super) fn short_hash(s: &str) -> String {
    let digest = Sha256::digest(s.as_bytes());
    hex::encode(&digest[..8])
}

pub(super) fn infer_question_system_id(q: &str) -> Option<String> {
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
