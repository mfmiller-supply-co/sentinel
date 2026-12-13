#![allow(clippy::type_complexity)]

use std::collections::BTreeMap;

use chrono::Utc;
use diesel::prelude::*;
use serde_json::Value;

use sentinel_core::{
    AppleHomeMode, Capability, IntegrationHealthStatus, IntegrationInstance, IntegrationInstanceId,
    Relationship, RelationshipId, Resource, ResourceHealth, ResourceId, ResourceKind, Space,
    SpaceId, TrustState,
};

use crate::crypto::redact_json;
use crate::pool::{StorageError, StorageResult};
use crate::schema::{integrations, relationships, resources, spaces};

use super::{Store, fmt_dt, parse_dt, serde_from_tag, serde_to_tag};

impl Store {
    // ==================== INTEGRATIONS ====================

    pub async fn create_integration(
        &self,
        id: IntegrationInstanceId,
        provider_key: String,
        name: String,
        enabled: bool,
        config: Value,
    ) -> StorageResult<IntegrationInstance> {
        let now = Utc::now();
        let raw_config = serde_json::to_string(&config)?;
        let encrypted_config = self.secrets.encrypt_string(&raw_config)?;
        let redacted = redact_json(&config);
        let id_str = id.to_string();
        let now_str = fmt_dt(now);
        let status = if enabled {
            IntegrationHealthStatus::Initializing
        } else {
            IntegrationHealthStatus::Disabled
        };
        let status_str = serde_to_tag(&status)?;

        let p_clone = provider_key.clone();
        let n_clone = name.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(integrations::table)
                    .values((
                        integrations::id.eq(&id_str),
                        integrations::provider_key.eq(&p_clone),
                        integrations::name.eq(&n_clone),
                        integrations::enabled.eq(i32::from(enabled)),
                        integrations::status.eq(&status_str),
                        integrations::encrypted_config.eq(&encrypted_config),
                        integrations::reconnect_attempts.eq(0),
                        integrations::created_at.eq(&now_str),
                        integrations::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(IntegrationInstance {
            id,
            provider_key,
            name,
            enabled,
            status,
            last_sync_at: None,
            last_error: None,
            reconnect_attempts: 0,
            config_redacted: redacted,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn list_integrations(&self) -> StorageResult<Vec<IntegrationInstance>> {
        let secrets = self.secrets.clone();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    i32,
                    String,
                    String,
                );
                let rows: Vec<Row> = integrations::table
                    .select((
                        integrations::id,
                        integrations::provider_key,
                        integrations::name,
                        integrations::enabled,
                        integrations::status,
                        integrations::encrypted_config,
                        integrations::last_sync_at,
                        integrations::last_error,
                        integrations::reconnect_attempts,
                        integrations::created_at,
                        integrations::updated_at,
                    ))
                    .order(integrations::created_at.asc())
                    .load(conn)?;

                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let decrypted = secrets
                        .decrypt_string(&r.5)
                        .ok()
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                        .unwrap_or(Value::Object(Default::default()));
                    let id =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(IntegrationInstance {
                        id,
                        provider_key: r.1,
                        name: r.2,
                        enabled: r.3 != 0,
                        status: serde_from_tag(&r.4)?,
                        last_sync_at: r.6.as_deref().map(parse_dt),
                        last_error: r.7,
                        reconnect_attempts: r.8.max(0) as u32,
                        config_redacted: redact_json(&decrypted),
                        created_at: parse_dt(&r.9),
                        updated_at: parse_dt(&r.10),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn get_integration_decrypted_config(
        &self,
        id: IntegrationInstanceId,
    ) -> StorageResult<(IntegrationInstance, Value)> {
        let secrets = self.secrets.clone();
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    i32,
                    String,
                    String,
                );
                let r: Row = integrations::table
                    .filter(integrations::id.eq(&id_str))
                    .select((
                        integrations::id,
                        integrations::provider_key,
                        integrations::name,
                        integrations::enabled,
                        integrations::status,
                        integrations::encrypted_config,
                        integrations::last_sync_at,
                        integrations::last_error,
                        integrations::reconnect_attempts,
                        integrations::created_at,
                        integrations::updated_at,
                    ))
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("integration {id_str}")))?;

                let plain = secrets.decrypt_string(&r.5)?;
                let config: Value = serde_json::from_str(&plain)?;
                let inst = IntegrationInstance {
                    id,
                    provider_key: r.1,
                    name: r.2,
                    enabled: r.3 != 0,
                    status: serde_from_tag(&r.4)?,
                    last_sync_at: r.6.as_deref().map(parse_dt),
                    last_error: r.7,
                    reconnect_attempts: r.8.max(0) as u32,
                    config_redacted: redact_json(&config),
                    created_at: parse_dt(&r.9),
                    updated_at: parse_dt(&r.10),
                };
                Ok((inst, config))
            })
            .await
    }

    pub async fn update_integration_health(
        &self,
        id: IntegrationInstanceId,
        status: IntegrationHealthStatus,
        last_error: Option<String>,
        reconnect_attempts: u32,
        synced: bool,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let status_str = serde_to_tag(&status)?;
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                if synced {
                    diesel::update(integrations::table.filter(integrations::id.eq(&id_str)))
                        .set((
                            integrations::status.eq(&status_str),
                            integrations::last_error.eq(&last_error),
                            integrations::reconnect_attempts.eq(reconnect_attempts as i32),
                            integrations::last_sync_at.eq(Some(&now_str)),
                            integrations::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;
                } else {
                    diesel::update(integrations::table.filter(integrations::id.eq(&id_str)))
                        .set((
                            integrations::status.eq(&status_str),
                            integrations::last_error.eq(&last_error),
                            integrations::reconnect_attempts.eq(reconnect_attempts as i32),
                            integrations::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;
                }
                Ok(())
            })
            .await
    }

    pub async fn update_integration_config(
        &self,
        id: IntegrationInstanceId,
        config: Value,
    ) -> StorageResult<IntegrationInstance> {
        let raw_config = serde_json::to_string(&config)?;
        let encrypted_config = self.secrets.encrypt_string(&raw_config)?;
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                let rows = diesel::update(integrations::table.filter(integrations::id.eq(&id_str)))
                    .set((
                        integrations::encrypted_config.eq(&encrypted_config),
                        integrations::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                if rows == 0 {
                    return Err(StorageError::NotFound(format!("integration {id_str}")));
                }
                Ok(())
            })
            .await?;
        let (inst, _) = self.get_integration_decrypted_config(id).await?;
        Ok(inst)
    }

    pub async fn set_integration_enabled(
        &self,
        id: IntegrationInstanceId,
        enabled: bool,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        let status_str = if enabled { "initializing" } else { "disabled" };
        self.db
            .run(move |conn| {
                let rows = diesel::update(integrations::table.filter(integrations::id.eq(&id_str)))
                    .set((
                        integrations::enabled.eq(i32::from(enabled)),
                        integrations::status.eq(status_str),
                        integrations::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                if rows == 0 {
                    return Err(StorageError::NotFound(format!("integration {id_str}")));
                }
                Ok(())
            })
            .await
    }

    pub async fn delete_integration(&self, id: IntegrationInstanceId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let rows = diesel::delete(integrations::table.filter(integrations::id.eq(&id_str)))
                    .execute(conn)?;
                if rows == 0 {
                    return Err(StorageError::NotFound(format!("integration {id_str}")));
                }
                Ok(())
            })
            .await
    }

    // ==================== RESOURCES ====================

    /// Upserts a discovered resource while preserving its stable internal `ResourceId`.
    #[allow(clippy::too_many_arguments)]
    pub async fn upsert_resource_by_external_id(
        &self,
        integration_instance_id: IntegrationInstanceId,
        external_id: String,
        name: String,
        kind: ResourceKind,
        manufacturer: Option<String>,
        model: Option<String>,
        firmware_version: Option<String>,
        health: ResourceHealth,
        default_trust_state: TrustState,
        default_apple_home_mode: AppleHomeMode,
        capabilities: Vec<Capability>,
        state: Value,
        metadata: BTreeMap<String, Value>,
    ) -> StorageResult<Resource> {
        let now = Utc::now();
        let inst_str = integration_instance_id.to_string();
        let kind_str = serde_to_tag(&kind)?;
        let health_str = serde_to_tag(&health)?;
        let default_trust_str = serde_to_tag(&default_trust_state)?;
        let default_mode_str = serde_to_tag(&default_apple_home_mode)?;
        let caps_json = serde_json::to_string(&capabilities)?;
        let state_json = serde_json::to_string(&state)?;
        let now_str = fmt_dt(now);

        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing: Option<(String, String, String, String, String)> =
                        resources::table
                            .filter(resources::integration_instance_id.eq(&inst_str))
                            .filter(resources::external_id.eq(&external_id))
                            .select((
                                resources::id,
                                resources::trust_state,
                                resources::apple_home_mode,
                                resources::created_at,
                                resources::metadata_json,
                            ))
                            .first(tx)
                            .optional()?;

                    let mut final_metadata = metadata;
                    let (res_id, trust_state, apple_home_mode, created_at) =
                        if let Some((eid, trust_s, mode_s, cat, existing_meta_s)) = existing {
                            // Preserve Sentinel user-owned metadata keys (family member assignments,
                            // custom aliases, owner notes) across integration re-syncs!
                            if let Ok(existing_map) =
                                serde_json::from_str::<BTreeMap<String, Value>>(&existing_meta_s)
                            {
                                for (k, v) in existing_map {
                                    let preserve = matches!(
                                        k.as_str(),
                                        "assigned_user_ids" | "custom_aliases" | "owner_note"
                                    ) || k.starts_with("sentinel_");
                                    if preserve && !final_metadata.contains_key(&k) {
                                        final_metadata.insert(k, v);
                                    }
                                }
                            }
                            let meta_json = serde_json::to_string(&final_metadata)?;
                            diesel::update(resources::table.filter(resources::id.eq(&eid)))
                                .set((
                                    resources::name.eq(&name),
                                    resources::kind.eq(&kind_str),
                                    resources::manufacturer.eq(&manufacturer),
                                    resources::model.eq(&model),
                                    resources::firmware_version.eq(&firmware_version),
                                    resources::health.eq(&health_str),
                                    resources::capabilities_json.eq(&caps_json),
                                    resources::state_json.eq(&state_json),
                                    resources::metadata_json.eq(&meta_json),
                                    resources::last_seen_at.eq(Some(&now_str)),
                                    resources::updated_at.eq(&now_str),
                                ))
                                .execute(tx)?;
                            let parsed_id: ResourceId = eid
                                .parse()
                                .map_err(|_| StorageError::NotFound(eid.clone()))?;
                            let trust: TrustState = serde_from_tag(&trust_s)?;
                            let mode: AppleHomeMode = serde_from_tag(&mode_s)?;
                            (parsed_id, trust, mode, parse_dt(&cat))
                        } else {
                            let meta_json = serde_json::to_string(&final_metadata)?;
                            let new_id = ResourceId::new();
                            let new_id_str = new_id.to_string();
                            diesel::insert_into(resources::table)
                                .values((
                                    resources::id.eq(&new_id_str),
                                    resources::integration_instance_id.eq(&inst_str),
                                    resources::external_id.eq(&external_id),
                                    resources::name.eq(&name),
                                    resources::kind.eq(&kind_str),
                                    resources::manufacturer.eq(&manufacturer),
                                    resources::model.eq(&model),
                                    resources::firmware_version.eq(&firmware_version),
                                    resources::health.eq(&health_str),
                                    resources::trust_state.eq(&default_trust_str),
                                    resources::apple_home_mode.eq(&default_mode_str),
                                    resources::capabilities_json.eq(&caps_json),
                                    resources::state_json.eq(&state_json),
                                    resources::metadata_json.eq(&meta_json),
                                    resources::last_seen_at.eq(Some(&now_str)),
                                    resources::created_at.eq(&now_str),
                                    resources::updated_at.eq(&now_str),
                                ))
                                .execute(tx)?;
                            (new_id, default_trust_state, default_apple_home_mode, now)
                        };

                    Ok(Resource {
                        id: res_id,
                        integration_instance_id,
                        external_id,
                        name,
                        kind,
                        manufacturer,
                        model,
                        firmware_version,
                        health,
                        trust_state,
                        apple_home_mode,
                        capabilities,
                        state,
                        metadata: final_metadata,
                        last_seen_at: Some(now),
                        created_at,
                        updated_at: now,
                    })
                })
            })
            .await
    }

    pub async fn set_resource_trust_state(
        &self,
        id: ResourceId,
        trust_state: TrustState,
    ) -> StorageResult<Resource> {
        let id_str = id.to_string();
        let trust_str = serde_to_tag(&trust_state)?;
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                let updated = diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                    .set((
                        resources::trust_state.eq(&trust_str),
                        resources::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                if updated == 0 {
                    return Err(StorageError::NotFound(format!("resource {id_str}")));
                }
                load_resource_by_id_sync(conn, &id_str)
            })
            .await
    }

    pub async fn update_resource_assignment(
        &self,
        id: ResourceId,
        assigned_user_ids: Vec<String>,
        custom_aliases: Vec<String>,
    ) -> StorageResult<Resource> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing_meta_s: String = resources::table
                        .filter(resources::id.eq(&id_str))
                        .select(resources::metadata_json)
                        .first(tx)
                        .optional()?
                        .ok_or_else(|| StorageError::NotFound(format!("resource {id_str}")))?;
                    let mut meta: BTreeMap<String, Value> =
                        serde_json::from_str(&existing_meta_s).unwrap_or_default();
                    if assigned_user_ids.is_empty() {
                        meta.remove("assigned_user_ids");
                    } else {
                        meta.insert(
                            "assigned_user_ids".to_string(),
                            serde_json::to_value(&assigned_user_ids)?,
                        );
                    }
                    if custom_aliases.is_empty() {
                        meta.remove("custom_aliases");
                    } else {
                        meta.insert(
                            "custom_aliases".to_string(),
                            serde_json::to_value(&custom_aliases)?,
                        );
                    }
                    let meta_json = serde_json::to_string(&meta)?;
                    diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                        .set((
                            resources::metadata_json.eq(&meta_json),
                            resources::updated_at.eq(&now_str),
                        ))
                        .execute(tx)?;
                    load_resource_by_id_sync(tx, &id_str)
                })
            })
            .await
    }

    pub async fn update_resource_state(
        &self,
        id: ResourceId,
        state_patch: Value,
        health: Option<ResourceHealth>,
    ) -> StorageResult<Resource> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        let health_str = match health {
            Some(h) => Some(serde_to_tag(&h)?),
            None => None,
        };
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let (existing_state_str, existing_meta_str): (String, String) =
                        resources::table
                            .filter(resources::id.eq(&id_str))
                            .select((resources::state_json, resources::metadata_json))
                            .first(tx)
                            .optional()?
                            .ok_or_else(|| StorageError::NotFound(format!("resource {id_str}")))?;
                    let mut merged: Value = serde_json::from_str(&existing_state_str)?;
                    let patched_ip = state_patch
                        .get("ip")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    if let (Some(base), Some(patch)) =
                        (merged.as_object_mut(), state_patch.as_object())
                    {
                        for (k, v) in patch {
                            base.insert(k.clone(), v.clone());
                        }
                    } else {
                        merged = state_patch;
                    }
                    // Keep `metadata.lifx_ip` synchronized with `state.ip` whenever a bulb
                    // changes DHCP/VLAN IP so metadata and state never split-brain.
                    let mut next_meta_str: Option<String> = None;
                    if let Some(ref ip) = patched_ip
                        && let Ok(mut meta_val) = serde_json::from_str::<Value>(&existing_meta_str)
                        && let Some(meta_obj) = meta_val.as_object_mut()
                        && (meta_obj.contains_key("lifx_ip")
                            || meta_obj.contains_key("lifx_serial"))
                        && meta_obj.get("lifx_ip").and_then(Value::as_str) != Some(ip.as_str())
                    {
                        meta_obj.insert("lifx_ip".into(), Value::String(ip.clone()));
                        next_meta_str = Some(serde_json::to_string(&meta_val)?);
                    }
                    let merged_str = serde_json::to_string(&merged)?;
                    if let Some(h) = &health_str {
                        if let Some(meta_str) = &next_meta_str {
                            diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                                .set((
                                    resources::state_json.eq(&merged_str),
                                    resources::metadata_json.eq(meta_str),
                                    resources::health.eq(h),
                                    resources::last_seen_at.eq(Some(&now_str)),
                                    resources::updated_at.eq(&now_str),
                                ))
                                .execute(tx)?;
                        } else {
                            diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                                .set((
                                    resources::state_json.eq(&merged_str),
                                    resources::health.eq(h),
                                    resources::last_seen_at.eq(Some(&now_str)),
                                    resources::updated_at.eq(&now_str),
                                ))
                                .execute(tx)?;
                        }
                    } else if let Some(meta_str) = &next_meta_str {
                        diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                            .set((
                                resources::state_json.eq(&merged_str),
                                resources::metadata_json.eq(meta_str),
                                resources::last_seen_at.eq(Some(&now_str)),
                                resources::updated_at.eq(&now_str),
                            ))
                            .execute(tx)?;
                    } else {
                        diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                            .set((
                                resources::state_json.eq(&merged_str),
                                resources::last_seen_at.eq(Some(&now_str)),
                                resources::updated_at.eq(&now_str),
                            ))
                            .execute(tx)?;
                    }
                    load_resource_by_id_sync(tx, &id_str)
                })
            })
            .await
    }

    pub async fn update_resource_states_batch(
        &self,
        updates: Vec<(ResourceId, Value)>,
    ) -> StorageResult<Vec<Resource>> {
        if updates.is_empty() {
            return Ok(Vec::new());
        }
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let mut out = Vec::with_capacity(updates.len());
                    for (id, state_patch) in updates {
                        let id_str = id.to_string();
                        let Some(existing_state_str): Option<String> = resources::table
                            .filter(resources::id.eq(&id_str))
                            .select(resources::state_json)
                            .first(tx)
                            .optional()?
                        else {
                            continue;
                        };
                        let mut merged: Value = serde_json::from_str(&existing_state_str)?;
                        if let (Some(base), Some(patch)) =
                            (merged.as_object_mut(), state_patch.as_object())
                        {
                            for (k, v) in patch {
                                base.insert(k.clone(), v.clone());
                            }
                        } else {
                            merged = state_patch;
                        }
                        let merged_str = serde_json::to_string(&merged)?;
                        diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                            .set((
                                resources::state_json.eq(&merged_str),
                                resources::last_seen_at.eq(Some(&now_str)),
                                resources::updated_at.eq(&now_str),
                            ))
                            .execute(tx)?;
                        out.push(load_resource_by_id_sync(tx, &id_str)?);
                    }
                    Ok(out)
                })
            })
            .await
    }

    pub async fn set_resource_apple_home_mode(
        &self,
        id: ResourceId,
        mode: AppleHomeMode,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let mode_str = serde_to_tag(&mode)?;
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                    .set((
                        resources::apple_home_mode.eq(&mode_str),
                        resources::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_resources(&self) -> StorageResult<Vec<Resource>> {
        self.db.run(load_all_resources_sync).await
    }

    pub async fn list_resources_by_instance(
        &self,
        instance_id: IntegrationInstanceId,
    ) -> StorageResult<Vec<Resource>> {
        let inst_str = instance_id.to_string();
        self.db
            .run(move |conn| load_resources_by_instance_sync(conn, &inst_str))
            .await
    }

    pub async fn find_resource_by_external_id(
        &self,
        instance_id: IntegrationInstanceId,
        external_id: String,
    ) -> StorageResult<Option<Resource>> {
        let inst_str = instance_id.to_string();
        self.db
            .run(move |conn| load_resource_by_external_id_sync(conn, &inst_str, &external_id))
            .await
    }

    pub async fn get_resource(&self, id: ResourceId) -> StorageResult<Resource> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| load_resource_by_id_sync(conn, &id_str))
            .await
    }

    pub async fn delete_resource(&self, id: ResourceId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(resources::table.filter(resources::id.eq(&id_str))).execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn set_resource_metadata_key(
        &self,
        id: ResourceId,
        key: String,
        value: Option<Value>,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing_meta_s: String = resources::table
                        .filter(resources::id.eq(&id_str))
                        .select(resources::metadata_json)
                        .first(tx)
                        .optional()?
                        .ok_or_else(|| StorageError::NotFound(format!("resource {id_str}")))?;
                    let mut meta: BTreeMap<String, Value> =
                        serde_json::from_str(&existing_meta_s).unwrap_or_default();
                    if let Some(val) = value {
                        meta.insert(key, val);
                    } else {
                        meta.remove(&key);
                    }
                    let meta_json = serde_json::to_string(&meta)?;
                    diesel::update(resources::table.filter(resources::id.eq(&id_str)))
                        .set((
                            resources::metadata_json.eq(&meta_json),
                            resources::updated_at.eq(&now_str),
                        ))
                        .execute(tx)?;
                    Ok(())
                })
            })
            .await
    }

    // ==================== SPACES & RELATIONSHIPS ====================

    pub async fn create_space(&self, space: Space) -> StorageResult<Space> {
        let s = space.clone();
        let id_str = s.id.to_string();
        let kind_str = serde_to_tag(&s.kind)?;
        let parent_str = s.parent_id.map(|p| p.to_string());
        let meta_json = serde_json::to_string(&s.metadata)?;
        let cat = fmt_dt(s.created_at);
        let uat = fmt_dt(s.updated_at);
        self.db
            .run(move |conn| {
                diesel::insert_into(spaces::table)
                    .values((
                        spaces::id.eq(&id_str),
                        spaces::name.eq(&s.name),
                        spaces::kind.eq(&kind_str),
                        spaces::parent_id.eq(&parent_str),
                        spaces::description.eq(&s.description),
                        spaces::metadata_json.eq(&meta_json),
                        spaces::created_at.eq(&cat),
                        spaces::updated_at.eq(&uat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(space)
    }

    pub async fn list_spaces(&self) -> StorageResult<Vec<Space>> {
        self.db
            .run(|conn| {
                type Row = (
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                    String,
                );
                let rows: Vec<Row> = spaces::table
                    .select((
                        spaces::id,
                        spaces::name,
                        spaces::kind,
                        spaces::parent_id,
                        spaces::description,
                        spaces::metadata_json,
                        spaces::created_at,
                        spaces::updated_at,
                    ))
                    .order(spaces::name.asc())
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: SpaceId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    let parent_id =
                        r.3.as_deref()
                            .map(|p| p.parse().map_err(|_| StorageError::NotFound(p.to_string())))
                            .transpose()?;
                    out.push(Space {
                        id,
                        name: r.1,
                        kind: serde_from_tag(&r.2)?,
                        parent_id,
                        description: r.4,
                        metadata: serde_json::from_str(&r.5)?,
                        created_at: parse_dt(&r.6),
                        updated_at: parse_dt(&r.7),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn upsert_relationship(&self, rel: Relationship) -> StorageResult<Relationship> {
        let r = rel.clone();
        let id_str = r.id.to_string();
        let kind_str = serde_to_tag(&r.kind)?;
        let meta_json = serde_json::to_string(&r.metadata)?;
        let cat = fmt_dt(r.created_at);
        self.db
            .run(move |conn| {
                diesel::insert_or_ignore_into(relationships::table)
                    .values((
                        relationships::id.eq(&id_str),
                        relationships::source_id.eq(&r.source_id),
                        relationships::target_id.eq(&r.target_id),
                        relationships::kind.eq(&kind_str),
                        relationships::metadata_json.eq(&meta_json),
                        relationships::created_at.eq(&cat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(rel)
    }

    pub async fn list_relationships(&self) -> StorageResult<Vec<Relationship>> {
        self.db
            .run(|conn| {
                type Row = (String, String, String, String, String, String);
                let rows: Vec<Row> = relationships::table
                    .select((
                        relationships::id,
                        relationships::source_id,
                        relationships::target_id,
                        relationships::kind,
                        relationships::metadata_json,
                        relationships::created_at,
                    ))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: RelationshipId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(Relationship {
                        id,
                        source_id: r.1,
                        target_id: r.2,
                        kind: serde_from_tag(&r.3)?,
                        metadata: serde_json::from_str(&r.4)?,
                        created_at: parse_dt(&r.5),
                    });
                }
                Ok(out)
            })
            .await
    }
}

type ResourceRow = (
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
);

fn row_to_resource(r: ResourceRow) -> StorageResult<Resource> {
    let id: ResourceId =
        r.0.parse()
            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
    let integration_instance_id: IntegrationInstanceId =
        r.1.parse()
            .map_err(|_| StorageError::NotFound(r.1.clone()))?;
    Ok(Resource {
        id,
        integration_instance_id,
        external_id: r.2,
        name: r.3,
        kind: serde_from_tag(&r.4)?,
        manufacturer: r.5,
        model: r.6,
        firmware_version: r.7,
        health: serde_from_tag(&r.8)?,
        trust_state: serde_from_tag(&r.9)?,
        apple_home_mode: serde_from_tag(&r.10)?,
        capabilities: serde_json::from_str(&r.11)?,
        state: serde_json::from_str(&r.12)?,
        metadata: serde_json::from_str(&r.13)?,
        last_seen_at: r.14.as_deref().map(parse_dt),
        created_at: parse_dt(&r.15),
        updated_at: parse_dt(&r.16),
    })
}

fn load_all_resources_sync(conn: &mut SqliteConnection) -> StorageResult<Vec<Resource>> {
    let rows: Vec<ResourceRow> = resources::table
        .select((
            resources::id,
            resources::integration_instance_id,
            resources::external_id,
            resources::name,
            resources::kind,
            resources::manufacturer,
            resources::model,
            resources::firmware_version,
            resources::health,
            resources::trust_state,
            resources::apple_home_mode,
            resources::capabilities_json,
            resources::state_json,
            resources::metadata_json,
            resources::last_seen_at,
            resources::created_at,
            resources::updated_at,
        ))
        .order(resources::name.asc())
        .load(conn)?;
    rows.into_iter().map(row_to_resource).collect()
}

fn load_resource_by_id_sync(conn: &mut SqliteConnection, id_str: &str) -> StorageResult<Resource> {
    let row: ResourceRow = resources::table
        .filter(resources::id.eq(id_str))
        .select((
            resources::id,
            resources::integration_instance_id,
            resources::external_id,
            resources::name,
            resources::kind,
            resources::manufacturer,
            resources::model,
            resources::firmware_version,
            resources::health,
            resources::trust_state,
            resources::apple_home_mode,
            resources::capabilities_json,
            resources::state_json,
            resources::metadata_json,
            resources::last_seen_at,
            resources::created_at,
            resources::updated_at,
        ))
        .first(conn)
        .optional()?
        .ok_or_else(|| StorageError::NotFound(format!("resource {id_str}")))?;
    row_to_resource(row)
}

fn load_resources_by_instance_sync(
    conn: &mut SqliteConnection,
    inst_str: &str,
) -> StorageResult<Vec<Resource>> {
    let rows: Vec<ResourceRow> = resources::table
        .filter(resources::integration_instance_id.eq(inst_str))
        .select((
            resources::id,
            resources::integration_instance_id,
            resources::external_id,
            resources::name,
            resources::kind,
            resources::manufacturer,
            resources::model,
            resources::firmware_version,
            resources::health,
            resources::trust_state,
            resources::apple_home_mode,
            resources::capabilities_json,
            resources::state_json,
            resources::metadata_json,
            resources::last_seen_at,
            resources::created_at,
            resources::updated_at,
        ))
        .order(resources::name.asc())
        .load(conn)?;
    rows.into_iter().map(row_to_resource).collect()
}

fn load_resource_by_external_id_sync(
    conn: &mut SqliteConnection,
    inst_str: &str,
    external_id: &str,
) -> StorageResult<Option<Resource>> {
    let row: Option<ResourceRow> = resources::table
        .filter(resources::integration_instance_id.eq(inst_str))
        .filter(resources::external_id.eq(external_id))
        .select((
            resources::id,
            resources::integration_instance_id,
            resources::external_id,
            resources::name,
            resources::kind,
            resources::manufacturer,
            resources::model,
            resources::firmware_version,
            resources::health,
            resources::trust_state,
            resources::apple_home_mode,
            resources::capabilities_json,
            resources::state_json,
            resources::metadata_json,
            resources::last_seen_at,
            resources::created_at,
            resources::updated_at,
        ))
        .first(conn)
        .optional()?;
    row.map(row_to_resource).transpose()
}
