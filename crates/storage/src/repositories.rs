#![allow(clippy::type_complexity)]

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use sentinel_core::{
    AccessTokenSummary, ActorId, AppleHomeMode, AutomationDefinition, AutomationId, AutomationRun,
    AutomationRunStatus, Capability, CommandExecution, CommandExecutionId, CommandStatus,
    CorrelationId, DomainEvent, EventId, IntegrationHealthStatus, IntegrationInstance,
    IntegrationInstanceId, PermissionScope, Relationship, RelationshipId, Resource, ResourceHealth,
    ResourceId, ResourceKind, RoleDefinition, Space, SpaceId, TokenId, TransportKind, TrustState,
};

use crate::crypto::{SecretBox, redact_json};
use crate::pool::{Database, StorageError, StorageResult};
use crate::schema::{
    access_tokens, admin_users, audit_records, automation_runs, automations, command_executions,
    domain_events, homekit_bridge_state, homekit_pairings, homekit_published_accessories,
    integrations, linked_devices, push_subscriptions, relationships, resources, roles, sessions,
    spaces, user_passkeys, user_preferences,
};

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

fn serde_to_tag<T: Serialize>(v: &T) -> StorageResult<String> {
    let val = serde_json::to_value(v)?;
    Ok(val.as_str().unwrap_or_default().to_string())
}

fn serde_from_tag<T: for<'de> Deserialize<'de>>(s: &str) -> StorageResult<T> {
    Ok(serde_json::from_value(Value::String(s.to_string()))?)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditRecord {
    pub id: String,
    pub actor_id: ActorId,
    pub actor_label: String,
    pub transport: TransportKind,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub outcome: String,
    pub correlation_id: CorrelationId,
    pub detail: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeKitBridgeRecord {
    pub bridge_name: String,
    pub device_id: String,
    pub setup_code: String,
    pub setup_id: String,
    pub config_number: i32,
    pub port: i32,
    pub ed25519_seed: [u8; 32],
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeKitPairingRecord {
    pub controller_id: String,
    pub public_key_hex: String,
    pub permissions: i32,
    pub paired_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeKitPublishedAccessory {
    pub resource_id: ResourceId,
    pub aid: i32,
    pub category: i32,
    pub published: bool,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct AdminUserRecord {
    pub id: ActorId,
    pub username: String,
    pub password_hash: String,
    pub role_id: String,
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct SessionRecord {
    pub token_hash: String,
    pub user_id: ActorId,
    pub csrf_token: String,
    pub impersonating_role_id: Option<String>,
    pub expires_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushSubscriptionRecord {
    pub id: String,
    pub user_id: ActorId,
    pub endpoint: String,
    pub p256dh: String,
    pub auth_secret: String,
    pub device_label: String,
    pub notify_doorbell: bool,
    pub notify_detections: bool,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPasskeyRecord {
    pub credential_id: String,
    pub user_id: ActorId,
    pub public_key_hex: String,
    pub sign_count: u32,
    pub label: String,
    pub transports: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkedDeviceRecord {
    pub id: String,
    pub user_id: ActorId,
    pub device_name: String,
    pub device_kind: String,
    pub platform: Option<String>,
    pub browser: Option<String>,
    pub is_pwa: bool,
    pub user_agent: Option<String>,
    pub last_ip: Option<String>,
    pub session_token_hash: Option<String>,
    pub push_muted: bool,
    pub default_route: Option<String>,
    pub room_context: Option<String>,
    pub wall_config: Value,
    pub trust_status: String,
    pub trust_expires_at: Option<DateTime<Utc>>,
    pub lan_only: bool,
    pub revoked: bool,
    pub last_seen_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Queryable)]
struct LinkedDeviceDbRow {
    id: String,
    user_id: String,
    device_name: String,
    device_kind: String,
    platform: Option<String>,
    browser: Option<String>,
    is_pwa: i32,
    user_agent: Option<String>,
    last_ip: Option<String>,
    session_token_hash: Option<String>,
    push_muted: i32,
    default_route: Option<String>,
    revoked: i32,
    last_seen_at: String,
    created_at: String,
    updated_at: String,
    room_context: Option<String>,
    wall_config_json: String,
    trust_status: String,
    trust_expires_at: Option<String>,
    lan_only: i32,
}

impl From<LinkedDeviceDbRow> for LinkedDeviceRecord {
    fn from(r: LinkedDeviceDbRow) -> Self {
        Self {
            id: r.id,
            user_id: r.user_id.parse().unwrap_or_default(),
            device_name: r.device_name,
            device_kind: r.device_kind,
            platform: r.platform,
            browser: r.browser,
            is_pwa: r.is_pwa != 0,
            user_agent: r.user_agent,
            last_ip: r.last_ip,
            session_token_hash: r.session_token_hash,
            push_muted: r.push_muted != 0,
            default_route: r.default_route,
            room_context: r.room_context,
            wall_config: serde_json::from_str(&r.wall_config_json)
                .unwrap_or_else(|_| serde_json::json!({})),
            trust_status: r.trust_status,
            trust_expires_at: r.trust_expires_at.as_deref().map(parse_dt),
            lan_only: r.lan_only != 0,
            revoked: r.revoked != 0,
            last_seen_at: parse_dt(&r.last_seen_at),
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Debug, Clone)]
pub struct UpsertLinkedDeviceRecord {
    pub id: String,
    pub user_id: ActorId,
    pub device_name: String,
    pub device_kind: String,
    pub platform: Option<String>,
    pub browser: Option<String>,
    pub is_pwa: bool,
    pub user_agent: Option<String>,
    pub last_ip: Option<String>,
    pub session_token_hash: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateLinkedDevicePatch {
    pub device_name: Option<String>,
    pub device_kind: Option<String>,
    pub push_muted: Option<bool>,
    pub default_route: Option<Option<String>>,
    pub room_context: Option<Option<String>>,
    pub wall_config: Option<Value>,
}

#[derive(Clone)]
pub struct Store {
    pub(crate) db: Database,
    secrets: SecretBox,
}

impl Store {
    #[must_use]
    pub fn db(&self) -> &Database {
        &self.db
    }

    #[must_use]
    pub fn new(db: Database, secrets: SecretBox) -> Self {
        Self { db, secrets }
    }

    #[must_use]
    pub fn database(&self) -> &Database {
        &self.db
    }

    #[must_use]
    pub fn secrets(&self) -> &SecretBox {
        &self.secrets
    }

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

    // ==================== COMMAND EXECUTIONS ====================

    pub async fn save_command_execution(&self, exec: &CommandExecution) -> StorageResult<()> {
        let e = exec.clone();
        let id_str = e.id.to_string();
        let res_str = e.resource_id.map(|r| r.to_string());
        let actor_str = e.actor_id.to_string();
        let transport_str = serde_to_tag(&e.transport)?;
        let corr_str = e.correlation_id.to_string();
        let status_str = serde_to_tag(&e.status)?;
        let input_str = serde_json::to_string(&redact_json(&e.input_redacted))?;
        let output_str = e.output.as_ref().map(serde_json::to_string).transpose()?;
        let created_str = fmt_dt(e.created_at);
        let completed_str = e.completed_at.map(fmt_dt);

        self.db
            .run(move |conn| {
                diesel::replace_into(command_executions::table)
                    .values((
                        command_executions::id.eq(&id_str),
                        command_executions::command_name.eq(&e.command_name),
                        command_executions::resource_id.eq(&res_str),
                        command_executions::actor_id.eq(&actor_str),
                        command_executions::actor_label.eq(&e.actor_label),
                        command_executions::transport.eq(&transport_str),
                        command_executions::correlation_id.eq(&corr_str),
                        command_executions::idempotency_key.eq(&e.idempotency_key),
                        command_executions::status.eq(&status_str),
                        command_executions::input_redacted_json.eq(&input_str),
                        command_executions::output_json.eq(&output_str),
                        command_executions::error_message.eq(&e.error_message),
                        command_executions::created_at.eq(&created_str),
                        command_executions::completed_at.eq(&completed_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn find_command_by_idempotency_key(
        &self,
        key: String,
    ) -> StorageResult<Option<CommandExecution>> {
        self.db
            .run(move |conn| {
                let row: Option<CommandExecRow> = command_executions::table
                    .filter(command_executions::idempotency_key.eq(&key))
                    .select(command_exec_columns())
                    .first(conn)
                    .optional()?;
                row.map(row_to_command_exec).transpose()
            })
            .await
    }

    pub async fn list_command_executions(
        &self,
        limit: i64,
    ) -> StorageResult<Vec<CommandExecution>> {
        self.db
            .run(move |conn| {
                let rows: Vec<CommandExecRow> = command_executions::table
                    .select(command_exec_columns())
                    .order(command_executions::created_at.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                rows.into_iter().map(row_to_command_exec).collect()
            })
            .await
    }

    // ==================== DOMAIN EVENTS & AUDIT ====================

    pub async fn insert_event(&self, event: &DomainEvent) -> StorageResult<()> {
        if !event.persist {
            return Ok(());
        }
        let ev = event.clone();
        let id_str = ev.id.to_string();
        let res_str = ev.resource_id.map(|r| r.to_string());
        let ts_str = fmt_dt(ev.timestamp);
        let corr_str = ev.correlation_id.map(|c| c.to_string());
        let cause_str = ev.causation_id.map(|c| c.to_string());
        let sev_str = serde_to_tag(&ev.severity)?;
        let payload_str = serde_json::to_string(&redact_json(&ev.payload))?;
        self.db
            .run(move |conn| {
                diesel::insert_or_ignore_into(domain_events::table)
                    .values((
                        domain_events::id.eq(&id_str),
                        domain_events::event_type.eq(&ev.event_type),
                        domain_events::schema_version.eq(ev.schema_version as i32),
                        domain_events::source.eq(&ev.source),
                        domain_events::resource_id.eq(&res_str),
                        domain_events::timestamp.eq(&ts_str),
                        domain_events::correlation_id.eq(&corr_str),
                        domain_events::causation_id.eq(&cause_str),
                        domain_events::severity.eq(&sev_str),
                        domain_events::payload_json.eq(&payload_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_events(
        &self,
        resource_id: Option<ResourceId>,
        correlation_id: Option<CorrelationId>,
        limit: i64,
    ) -> StorageResult<Vec<DomainEvent>> {
        let res_filter = resource_id.map(|r| r.to_string());
        let corr_filter = correlation_id.map(|c| c.to_string());
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    i32,
                    String,
                    Option<String>,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                );
                let mut query = domain_events::table
                    .select((
                        domain_events::id,
                        domain_events::event_type,
                        domain_events::schema_version,
                        domain_events::source,
                        domain_events::resource_id,
                        domain_events::timestamp,
                        domain_events::correlation_id,
                        domain_events::causation_id,
                        domain_events::severity,
                        domain_events::payload_json,
                    ))
                    .into_boxed();
                if let Some(ref rf) = res_filter {
                    query = query.filter(domain_events::resource_id.eq(rf));
                }
                if let Some(ref cf) = corr_filter {
                    query = query.filter(domain_events::correlation_id.eq(cf));
                }
                let rows: Vec<Row> = query
                    .order(domain_events::timestamp.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: EventId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(DomainEvent {
                        id,
                        event_type: r.1,
                        schema_version: r.2.max(1) as u32,
                        source: r.3,
                        resource_id: r.4.as_deref().and_then(|s| s.parse().ok()),
                        timestamp: parse_dt(&r.5),
                        correlation_id: r.6.as_deref().and_then(|s| s.parse().ok()),
                        causation_id: r.7.as_deref().and_then(|s| s.parse().ok()),
                        severity: serde_from_tag(&r.8)?,
                        payload: serde_json::from_str(&r.9)?,
                        persist: true,
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn list_events_by_type_since(
        &self,
        event_type: &str,
        since: DateTime<Utc>,
        limit: i64,
    ) -> StorageResult<Vec<DomainEvent>> {
        let ev_type = event_type.to_string();
        let since_str = since.to_rfc3339();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    i32,
                    String,
                    Option<String>,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                );
                let rows: Vec<Row> = domain_events::table
                    .select((
                        domain_events::id,
                        domain_events::event_type,
                        domain_events::schema_version,
                        domain_events::source,
                        domain_events::resource_id,
                        domain_events::timestamp,
                        domain_events::correlation_id,
                        domain_events::causation_id,
                        domain_events::severity,
                        domain_events::payload_json,
                    ))
                    .filter(domain_events::event_type.eq(&ev_type))
                    .filter(domain_events::timestamp.ge(&since_str))
                    .order(domain_events::timestamp.asc())
                    .limit(limit.clamp(1, 10_000))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: EventId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(DomainEvent {
                        id,
                        event_type: r.1,
                        schema_version: r.2.max(1) as u32,
                        source: r.3,
                        resource_id: r.4.as_deref().and_then(|s| s.parse().ok()),
                        timestamp: parse_dt(&r.5),
                        correlation_id: r.6.as_deref().and_then(|s| s.parse().ok()),
                        causation_id: r.7.as_deref().and_then(|s| s.parse().ok()),
                        severity: serde_from_tag(&r.8)?,
                        payload: serde_json::from_str(&r.9)?,
                        persist: true,
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn insert_audit(&self, record: &AuditRecord) -> StorageResult<()> {
        let r = record.clone();
        let actor_str = r.actor_id.to_string();
        let transport_str = serde_to_tag(&r.transport)?;
        let corr_str = r.correlation_id.to_string();
        let detail_str = serde_json::to_string(&redact_json(&r.detail))?;
        let created_str = fmt_dt(r.created_at);
        self.db
            .run(move |conn| {
                diesel::insert_into(audit_records::table)
                    .values((
                        audit_records::id.eq(&r.id),
                        audit_records::actor_id.eq(&actor_str),
                        audit_records::actor_label.eq(&r.actor_label),
                        audit_records::transport.eq(&transport_str),
                        audit_records::action.eq(&r.action),
                        audit_records::target_type.eq(&r.target_type),
                        audit_records::target_id.eq(&r.target_id),
                        audit_records::outcome.eq(&r.outcome),
                        audit_records::correlation_id.eq(&corr_str),
                        audit_records::detail_json.eq(&detail_str),
                        audit_records::created_at.eq(&created_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_audit_records(&self, limit: i64) -> StorageResult<Vec<AuditRecord>> {
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                );
                let rows: Vec<Row> = audit_records::table
                    .select((
                        audit_records::id,
                        audit_records::actor_id,
                        audit_records::actor_label,
                        audit_records::transport,
                        audit_records::action,
                        audit_records::target_type,
                        audit_records::target_id,
                        audit_records::outcome,
                        audit_records::correlation_id,
                        audit_records::detail_json,
                        audit_records::created_at,
                    ))
                    .order(audit_records::created_at.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(AuditRecord {
                        id: r.0,
                        actor_id: r.1.parse().unwrap_or_default(),
                        actor_label: r.2,
                        transport: serde_from_tag(&r.3)?,
                        action: r.4,
                        target_type: r.5,
                        target_id: r.6,
                        outcome: r.7,
                        correlation_id: r.8.parse().unwrap_or_default(),
                        detail: serde_json::from_str(&r.9)?,
                        created_at: parse_dt(&r.10),
                    });
                }
                Ok(out)
            })
            .await
    }

    // ==================== AUTOMATIONS ====================

    pub async fn upsert_automation(
        &self,
        def: &AutomationDefinition,
    ) -> StorageResult<AutomationDefinition> {
        let d = def.clone();
        let id_str = d.id.to_string();
        let triggers_json = serde_json::to_string(&d.triggers)?;
        let conditions_json = serde_json::to_string(&d.conditions)?;
        let actions_json = serde_json::to_string(&d.actions)?;
        let policy_json = serde_json::to_string(&d.policy)?;
        let cat = fmt_dt(d.created_at);
        let uat = fmt_dt(d.updated_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(automations::table)
                    .values((
                        automations::id.eq(&id_str),
                        automations::name.eq(&d.name),
                        automations::description.eq(&d.description),
                        automations::enabled.eq(i32::from(d.enabled)),
                        automations::triggers_json.eq(&triggers_json),
                        automations::conditions_json.eq(&conditions_json),
                        automations::actions_json.eq(&actions_json),
                        automations::policy_json.eq(&policy_json),
                        automations::created_at.eq(&cat),
                        automations::updated_at.eq(&uat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(def.clone())
    }

    pub async fn list_automations(&self) -> StorageResult<Vec<AutomationDefinition>> {
        self.db
            .run(|conn| {
                type Row = (
                    String,
                    String,
                    Option<String>,
                    i32,
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                );
                let rows: Vec<Row> = automations::table
                    .select((
                        automations::id,
                        automations::name,
                        automations::description,
                        automations::enabled,
                        automations::triggers_json,
                        automations::conditions_json,
                        automations::actions_json,
                        automations::policy_json,
                        automations::created_at,
                        automations::updated_at,
                    ))
                    .order(automations::name.asc())
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: AutomationId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(AutomationDefinition {
                        id,
                        name: r.1,
                        description: r.2,
                        enabled: r.3 != 0,
                        triggers: serde_json::from_str(&r.4)?,
                        conditions: serde_json::from_str(&r.5)?,
                        actions: serde_json::from_str(&r.6)?,
                        policy: serde_json::from_str(&r.7)?,
                        created_at: parse_dt(&r.8),
                        updated_at: parse_dt(&r.9),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn delete_automation(&self, id: AutomationId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(automations::table.filter(automations::id.eq(&id_str)))
                    .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("automation {id_str}")));
                }
                Ok(())
            })
            .await
    }

    pub async fn save_automation_run(&self, run: &AutomationRun) -> StorageResult<()> {
        let r = run.clone();
        let auto_id_str = r.automation_id.to_string();
        let trig_str = r.trigger_event_id.map(|e| e.to_string());
        let corr_str = r.correlation_id.to_string();
        let status_str = serde_to_tag(&r.status)?;
        let invoked_str = serde_json::to_string(&r.invoked_commands)?;
        let started_str = fmt_dt(r.started_at);
        let completed_str = r.completed_at.map(fmt_dt);
        self.db
            .run(move |conn| {
                diesel::replace_into(automation_runs::table)
                    .values((
                        automation_runs::id.eq(&r.id),
                        automation_runs::automation_id.eq(&auto_id_str),
                        automation_runs::automation_name.eq(&r.automation_name),
                        automation_runs::trigger_event_id.eq(&trig_str),
                        automation_runs::correlation_id.eq(&corr_str),
                        automation_runs::status.eq(&status_str),
                        automation_runs::invoked_commands_json.eq(&invoked_str),
                        automation_runs::summary.eq(&r.summary),
                        automation_runs::started_at.eq(&started_str),
                        automation_runs::completed_at.eq(&completed_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_automation_runs(&self, limit: i64) -> StorageResult<Vec<AutomationRun>> {
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let rows: Vec<Row> = automation_runs::table
                    .select((
                        automation_runs::id,
                        automation_runs::automation_id,
                        automation_runs::automation_name,
                        automation_runs::trigger_event_id,
                        automation_runs::correlation_id,
                        automation_runs::status,
                        automation_runs::invoked_commands_json,
                        automation_runs::summary,
                        automation_runs::started_at,
                        automation_runs::completed_at,
                    ))
                    .order(automation_runs::started_at.desc())
                    .limit(limit.clamp(1, 200))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let automation_id: AutomationId = r.1.parse().unwrap_or_default();
                    let status: AutomationRunStatus = serde_from_tag(&r.5)?;
                    out.push(AutomationRun {
                        id: r.0,
                        automation_id,
                        automation_name: r.2,
                        trigger_event_id: r.3.as_deref().and_then(|s| s.parse().ok()),
                        correlation_id: r.4.parse().unwrap_or_default(),
                        status,
                        invoked_commands: serde_json::from_str(&r.6)?,
                        summary: r.7,
                        started_at: parse_dt(&r.8),
                        completed_at: r.9.as_deref().map(parse_dt),
                    });
                }
                Ok(out)
            })
            .await
    }

    // ==================== AUTH: ADMIN USERS, SESSIONS, ACCESS TOKENS ====================

    pub async fn count_admin_users(&self) -> StorageResult<i64> {
        self.db
            .run(|conn| Ok(admin_users::table.count().get_result::<i64>(conn)?))
            .await
    }

    pub async fn create_admin_user(
        &self,
        username: String,
        password_hash: String,
        role_id: String,
    ) -> StorageResult<AdminUserRecord> {
        let id = ActorId::new();
        let now = Utc::now();
        let id_str = id.to_string();
        let now_str = fmt_dt(now);
        let u_clone = username.clone();
        let h_clone = password_hash.clone();
        let r_clone = role_id.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(admin_users::table)
                    .values((
                        admin_users::id.eq(&id_str),
                        admin_users::username.eq(&u_clone),
                        admin_users::password_hash.eq(&h_clone),
                        admin_users::role_id.eq(&r_clone),
                        admin_users::display_name.eq::<Option<String>>(None),
                        admin_users::avatar_data_url.eq::<Option<String>>(None),
                        admin_users::created_at.eq(&now_str),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AdminUserRecord {
            id,
            username,
            password_hash,
            role_id,
            display_name: None,
            avatar_data_url: None,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn find_admin_user(
        &self,
        username: String,
    ) -> StorageResult<Option<AdminUserRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .filter(admin_users::username.eq(&username))
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| AdminUserRecord {
                    id: r.0.parse().unwrap_or_default(),
                    username: r.1,
                    password_hash: r.2,
                    role_id: r.3,
                    display_name: r.4,
                    avatar_data_url: r.5,
                    created_at: parse_dt(&r.6),
                    updated_at: parse_dt(&r.7),
                }))
            })
            .await
    }

    pub async fn find_admin_user_by_id(
        &self,
        id: ActorId,
    ) -> StorageResult<Option<AdminUserRecord>> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .filter(admin_users::id.eq(&id_str))
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| AdminUserRecord {
                    id: r.0.parse().unwrap_or_default(),
                    username: r.1,
                    password_hash: r.2,
                    role_id: r.3,
                    display_name: r.4,
                    avatar_data_url: r.5,
                    created_at: parse_dt(&r.6),
                    updated_at: parse_dt(&r.7),
                }))
            })
            .await
    }

    pub async fn list_admin_users(&self) -> StorageResult<Vec<AdminUserRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .order(admin_users::created_at.asc())
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| AdminUserRecord {
                        id: r.0.parse().unwrap_or_default(),
                        username: r.1,
                        password_hash: r.2,
                        role_id: r.3,
                        display_name: r.4,
                        avatar_data_url: r.5,
                        created_at: parse_dt(&r.6),
                        updated_at: parse_dt(&r.7),
                    })
                    .collect())
            })
            .await
    }

    pub async fn update_admin_user_profile(
        &self,
        id: ActorId,
        username: String,
        display_name: Option<String>,
        avatar_data_url: Option<String>,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::username.eq(&username),
                        admin_users::display_name.eq(&display_name),
                        admin_users::avatar_data_url.eq(&avatar_data_url),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn update_admin_user_password(
        &self,
        id: ActorId,
        password_hash: String,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::password_hash.eq(&password_hash),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn update_admin_user_role(&self, id: ActorId, role_id: String) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::role_id.eq(&role_id),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_admin_user(&self, id: ActorId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::user_id.eq(&id_str)))
                    .execute(conn)?;
                diesel::delete(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_sessions_for_user(&self, id: ActorId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::user_id.eq(&id_str)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn count_active_sessions_by_user(
        &self,
    ) -> StorageResult<std::collections::HashMap<ActorId, i64>> {
        let now = Utc::now();
        self.db
            .run(move |conn| {
                let rows: Vec<(String, String)> = sessions::table
                    .select((sessions::user_id, sessions::expires_at))
                    .load(conn)?;
                let mut counts = std::collections::HashMap::new();
                for (uid, exp) in rows {
                    if parse_dt(&exp) > now
                        && let Ok(actor_id) = uid.parse::<ActorId>()
                    {
                        *counts.entry(actor_id).or_insert(0) += 1;
                    }
                }
                Ok(counts)
            })
            .await
    }

    pub async fn count_users_by_role(
        &self,
    ) -> StorageResult<std::collections::HashMap<String, i64>> {
        self.db
            .run(move |conn| {
                let rows: Vec<String> =
                    admin_users::table.select(admin_users::role_id).load(conn)?;
                let mut counts = std::collections::HashMap::new();
                for rid in rows {
                    *counts.entry(rid).or_insert(0) += 1;
                }
                Ok(counts)
            })
            .await
    }

    pub async fn list_roles(&self) -> StorageResult<Vec<RoleDefinition>> {
        self.db
            .run(|conn| {
                let rows: Vec<(
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                )> = roles::table
                    .order((
                        roles::is_system.desc(),
                        roles::created_at.asc(),
                        roles::name.asc(),
                    ))
                    .select((
                        roles::id,
                        roles::name,
                        roles::description,
                        roles::color,
                        roles::scopes_json,
                        roles::allowed_sections_json,
                        roles::is_system,
                        roles::created_at,
                        roles::updated_at,
                    ))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(RoleDefinition {
                        id: r.0,
                        name: r.1,
                        description: r.2,
                        color: r.3,
                        scopes: serde_json::from_str(&r.4).unwrap_or_default(),
                        allowed_sections: serde_json::from_str(&r.5).unwrap_or_default(),
                        is_system: r.6 != 0,
                        created_at: parse_dt(&r.7),
                        updated_at: parse_dt(&r.8),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn find_role(&self, id: String) -> StorageResult<Option<RoleDefinition>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                )> = roles::table
                    .filter(roles::id.eq(&id))
                    .select((
                        roles::id,
                        roles::name,
                        roles::description,
                        roles::color,
                        roles::scopes_json,
                        roles::allowed_sections_json,
                        roles::is_system,
                        roles::created_at,
                        roles::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| RoleDefinition {
                    id: r.0,
                    name: r.1,
                    description: r.2,
                    color: r.3,
                    scopes: serde_json::from_str(&r.4).unwrap_or_default(),
                    allowed_sections: serde_json::from_str(&r.5).unwrap_or_default(),
                    is_system: r.6 != 0,
                    created_at: parse_dt(&r.7),
                    updated_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn upsert_role(&self, role: RoleDefinition) -> StorageResult<RoleDefinition> {
        let scopes_json = serde_json::to_string(&role.scopes)?;
        let sections_json = serde_json::to_string(&role.allowed_sections)?;
        let created_str = fmt_dt(role.created_at);
        let updated_str = fmt_dt(role.updated_at);
        let is_sys = i32::from(role.is_system);
        let r_clone = role.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(roles::table)
                    .values((
                        roles::id.eq(&r_clone.id),
                        roles::name.eq(&r_clone.name),
                        roles::description.eq(&r_clone.description),
                        roles::color.eq(&r_clone.color),
                        roles::scopes_json.eq(&scopes_json),
                        roles::allowed_sections_json.eq(&sections_json),
                        roles::is_system.eq(is_sys),
                        roles::created_at.eq(&created_str),
                        roles::updated_at.eq(&updated_str),
                    ))
                    .on_conflict(roles::id)
                    .do_update()
                    .set((
                        roles::name.eq(&r_clone.name),
                        roles::description.eq(&r_clone.description),
                        roles::color.eq(&r_clone.color),
                        roles::scopes_json.eq(&scopes_json),
                        roles::allowed_sections_json.eq(&sections_json),
                        roles::updated_at.eq(&updated_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(role)
    }

    pub async fn delete_role(&self, id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::update(sessions::table.filter(sessions::impersonating_role_id.eq(&id)))
                    .set(sessions::impersonating_role_id.eq::<Option<String>>(None))
                    .execute(conn)?;
                diesel::delete(roles::table.filter(roles::id.eq(&id))).execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn create_session(&self, session: SessionRecord) -> StorageResult<()> {
        let user_str = session.user_id.to_string();
        let exp_str = fmt_dt(session.expires_at);
        let cat_str = fmt_dt(session.created_at);
        self.db
            .run(move |conn| {
                diesel::insert_into(sessions::table)
                    .values((
                        sessions::token_hash.eq(&session.token_hash),
                        sessions::user_id.eq(&user_str),
                        sessions::csrf_token.eq(&session.csrf_token),
                        sessions::impersonating_role_id.eq(&session.impersonating_role_id),
                        sessions::expires_at.eq(&exp_str),
                        sessions::created_at.eq(&cat_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn set_session_impersonating_role(
        &self,
        token_hash: String,
        impersonating_role_id: Option<String>,
    ) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::update(sessions::table.filter(sessions::token_hash.eq(&token_hash)))
                    .set(sessions::impersonating_role_id.eq(impersonating_role_id))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn find_session(
        &self,
        token_hash: String,
    ) -> StorageResult<Option<(SessionRecord, AdminUserRecord)>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = sessions::table
                    .inner_join(admin_users::table)
                    .filter(sessions::token_hash.eq(&token_hash))
                    .select((
                        sessions::token_hash,
                        sessions::user_id,
                        sessions::csrf_token,
                        sessions::impersonating_role_id,
                        sessions::expires_at,
                        sessions::created_at,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| {
                    let uid: ActorId = r.1.parse().unwrap_or_default();
                    (
                        SessionRecord {
                            token_hash: r.0,
                            user_id: uid,
                            csrf_token: r.2,
                            impersonating_role_id: r.3,
                            expires_at: parse_dt(&r.4),
                            created_at: parse_dt(&r.5),
                        },
                        AdminUserRecord {
                            id: uid,
                            username: r.6,
                            password_hash: r.7,
                            role_id: r.8,
                            display_name: r.9,
                            avatar_data_url: r.10,
                            created_at: parse_dt(&r.11),
                            updated_at: parse_dt(&r.12),
                        },
                    )
                }))
            })
            .await
    }

    pub async fn delete_session(&self, token_hash: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::token_hash.eq(&token_hash)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    // ── Web Push Subscriptions ───────────────────────────────────────────────

    pub async fn upsert_push_subscription(
        &self,
        sub: PushSubscriptionRecord,
    ) -> StorageResult<PushSubscriptionRecord> {
        let uid = sub.user_id.to_string();
        let created_str = fmt_dt(sub.created_at);
        let nd = i32::from(sub.notify_doorbell);
        let ndet = i32::from(sub.notify_detections);
        let s_clone = sub.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(push_subscriptions::table)
                    .values((
                        push_subscriptions::id.eq(&s_clone.id),
                        push_subscriptions::user_id.eq(&uid),
                        push_subscriptions::endpoint.eq(&s_clone.endpoint),
                        push_subscriptions::p256dh.eq(&s_clone.p256dh),
                        push_subscriptions::auth_secret.eq(&s_clone.auth_secret),
                        push_subscriptions::device_label.eq(&s_clone.device_label),
                        push_subscriptions::notify_doorbell.eq(nd),
                        push_subscriptions::notify_detections.eq(ndet),
                        push_subscriptions::created_at.eq(&created_str),
                        push_subscriptions::last_used_at.eq::<Option<String>>(None),
                    ))
                    .on_conflict(push_subscriptions::endpoint)
                    .do_update()
                    .set((
                        push_subscriptions::user_id.eq(&uid),
                        push_subscriptions::p256dh.eq(&s_clone.p256dh),
                        push_subscriptions::auth_secret.eq(&s_clone.auth_secret),
                        push_subscriptions::device_label.eq(&s_clone.device_label),
                        push_subscriptions::notify_doorbell.eq(nd),
                        push_subscriptions::notify_detections.eq(ndet),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(sub)
    }

    pub async fn list_push_subscriptions(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<PushSubscriptionRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                type PushRow = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    i32,
                    String,
                    Option<String>,
                );
                let mut query = push_subscriptions::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(push_subscriptions::user_id.eq(uid));
                }
                let rows: Vec<PushRow> = query
                    .order(push_subscriptions::created_at.desc())
                    .select((
                        push_subscriptions::id,
                        push_subscriptions::user_id,
                        push_subscriptions::endpoint,
                        push_subscriptions::p256dh,
                        push_subscriptions::auth_secret,
                        push_subscriptions::device_label,
                        push_subscriptions::notify_doorbell,
                        push_subscriptions::notify_detections,
                        push_subscriptions::created_at,
                        push_subscriptions::last_used_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| PushSubscriptionRecord {
                        id: r.0,
                        user_id: r.1.parse().unwrap_or_default(),
                        endpoint: r.2,
                        p256dh: r.3,
                        auth_secret: r.4,
                        device_label: r.5,
                        notify_doorbell: r.6 != 0,
                        notify_detections: r.7 != 0,
                        created_at: parse_dt(&r.8),
                        last_used_at: r.9.as_deref().map(parse_dt),
                    })
                    .collect())
            })
            .await
    }

    pub async fn delete_push_subscription_by_endpoint(
        &self,
        endpoint: String,
    ) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    push_subscriptions::table.filter(push_subscriptions::endpoint.eq(&endpoint)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_push_subscription_by_id(&self, id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(push_subscriptions::table.filter(push_subscriptions::id.eq(&id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn touch_push_subscription(&self, endpoint: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(
                    push_subscriptions::table.filter(push_subscriptions::endpoint.eq(&endpoint)),
                )
                .set(push_subscriptions::last_used_at.eq(Some(&now_str)))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    // ── WebAuthn Passkeys ────────────────────────────────────────────────────

    pub async fn insert_user_passkey(&self, pk: UserPasskeyRecord) -> StorageResult<()> {
        let uid = pk.user_id.to_string();
        let transports_json = serde_json::to_string(&pk.transports)?;
        let created_str = fmt_dt(pk.created_at);
        let sc = pk.sign_count as i32;
        self.db
            .run(move |conn| {
                diesel::insert_into(user_passkeys::table)
                    .values((
                        user_passkeys::credential_id.eq(&pk.credential_id),
                        user_passkeys::user_id.eq(&uid),
                        user_passkeys::public_key_hex.eq(&pk.public_key_hex),
                        user_passkeys::sign_count.eq(sc),
                        user_passkeys::label.eq(&pk.label),
                        user_passkeys::transports_json.eq(&transports_json),
                        user_passkeys::created_at.eq(&created_str),
                        user_passkeys::last_used_at.eq::<Option<String>>(None),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_user_passkeys(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<UserPasskeyRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                type PkRow = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let mut query = user_passkeys::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(user_passkeys::user_id.eq(uid));
                }
                let rows: Vec<PkRow> = query
                    .order(user_passkeys::created_at.desc())
                    .select((
                        user_passkeys::credential_id,
                        user_passkeys::user_id,
                        user_passkeys::public_key_hex,
                        user_passkeys::sign_count,
                        user_passkeys::label,
                        user_passkeys::transports_json,
                        user_passkeys::created_at,
                        user_passkeys::last_used_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| UserPasskeyRecord {
                        credential_id: r.0,
                        user_id: r.1.parse().unwrap_or_default(),
                        public_key_hex: r.2,
                        sign_count: u32::try_from(r.3.max(0)).unwrap_or(0),
                        label: r.4,
                        transports: serde_json::from_str(&r.5).unwrap_or_default(),
                        created_at: parse_dt(&r.6),
                        last_used_at: r.7.as_deref().map(parse_dt),
                    })
                    .collect())
            })
            .await
    }

    pub async fn find_user_passkey(
        &self,
        credential_id: String,
    ) -> StorageResult<Option<UserPasskeyRecord>> {
        self.db
            .run(move |conn| {
                type PkRow = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let row: Option<PkRow> = user_passkeys::table
                    .filter(user_passkeys::credential_id.eq(&credential_id))
                    .select((
                        user_passkeys::credential_id,
                        user_passkeys::user_id,
                        user_passkeys::public_key_hex,
                        user_passkeys::sign_count,
                        user_passkeys::label,
                        user_passkeys::transports_json,
                        user_passkeys::created_at,
                        user_passkeys::last_used_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| UserPasskeyRecord {
                    credential_id: r.0,
                    user_id: r.1.parse().unwrap_or_default(),
                    public_key_hex: r.2,
                    sign_count: u32::try_from(r.3.max(0)).unwrap_or(0),
                    label: r.4,
                    transports: serde_json::from_str(&r.5).unwrap_or_default(),
                    created_at: parse_dt(&r.6),
                    last_used_at: r.7.as_deref().map(parse_dt),
                }))
            })
            .await
    }

    pub async fn update_user_passkey_usage(
        &self,
        credential_id: String,
        sign_count: u32,
    ) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        let sc = sign_count as i32;
        self.db
            .run(move |conn| {
                diesel::update(
                    user_passkeys::table.filter(user_passkeys::credential_id.eq(&credential_id)),
                )
                .set((
                    user_passkeys::sign_count.eq(sc),
                    user_passkeys::last_used_at.eq(Some(&now_str)),
                ))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_user_passkey(&self, credential_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    user_passkeys::table.filter(user_passkeys::credential_id.eq(&credential_id)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    // ── Linked Client Devices ────────────────────────────────────────────────

    pub async fn upsert_linked_device(
        &self,
        input: UpsertLinkedDeviceRecord,
    ) -> StorageResult<LinkedDeviceRecord> {
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let uid = input.user_id.to_string();
        let is_pwa_i = i32::from(input.is_pwa);
        self.db
            .run(move |conn| {
                let existing: Option<LinkedDeviceDbRow> = linked_devices::table
                    .filter(linked_devices::id.eq(&input.id))
                    .first(conn)
                    .optional()?;

                if let Some(row) = existing {
                    let same_user = row.user_id == uid;
                    let was_revoked = row.revoked != 0;
                    let same_session = input.session_token_hash.is_some()
                        && row.session_token_hash.as_deref() == input.session_token_hash.as_deref();

                    if same_user && was_revoked && same_session {
                        return Ok(LinkedDeviceRecord::from(row));
                    }

                    let final_name = if same_user && !row.device_name.trim().is_empty() {
                        row.device_name
                    } else {
                        input.device_name.clone()
                    };
                    let final_kind = if same_user && !row.device_kind.trim().is_empty() {
                        row.device_kind
                    } else {
                        input.device_kind.clone()
                    };
                    let final_push_muted = if same_user {
                        row.push_muted != 0
                    } else {
                        false
                    };
                    let final_default_route = if same_user { row.default_route } else { None };
                    let final_room_context = if same_user { row.room_context } else { None };
                    let final_wall_cfg_json = if same_user {
                        row.wall_config_json
                    } else {
                        "{}".to_string()
                    };
                    let final_session_hash = input.session_token_hash.or(row.session_token_hash);

                    diesel::update(linked_devices::table.filter(linked_devices::id.eq(&input.id)))
                        .set((
                            linked_devices::user_id.eq(&uid),
                            linked_devices::device_name.eq(&final_name),
                            linked_devices::device_kind.eq(&final_kind),
                            linked_devices::platform.eq(&input.platform),
                            linked_devices::browser.eq(&input.browser),
                            linked_devices::is_pwa.eq(is_pwa_i),
                            linked_devices::user_agent.eq(&input.user_agent),
                            linked_devices::last_ip.eq(&input.last_ip),
                            linked_devices::session_token_hash.eq(&final_session_hash),
                            linked_devices::push_muted.eq(i32::from(final_push_muted)),
                            linked_devices::default_route.eq(&final_default_route),
                            linked_devices::room_context.eq(&final_room_context),
                            linked_devices::wall_config_json.eq(&final_wall_cfg_json),
                            linked_devices::revoked.eq(0),
                            linked_devices::last_seen_at.eq(&now_str),
                            linked_devices::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;

                    Ok(LinkedDeviceRecord {
                        id: input.id,
                        user_id: input.user_id,
                        device_name: final_name,
                        device_kind: final_kind,
                        platform: input.platform,
                        browser: input.browser,
                        is_pwa: input.is_pwa,
                        user_agent: input.user_agent,
                        last_ip: input.last_ip,
                        session_token_hash: final_session_hash,
                        push_muted: final_push_muted,
                        default_route: final_default_route,
                        room_context: final_room_context,
                        wall_config: serde_json::from_str(&final_wall_cfg_json)
                            .unwrap_or_else(|_| serde_json::json!({})),
                        trust_status: row.trust_status,
                        trust_expires_at: row.trust_expires_at.as_deref().map(parse_dt),
                        lan_only: row.lan_only != 0,
                        revoked: false,
                        last_seen_at: now,
                        created_at: parse_dt(&row.created_at),
                        updated_at: now,
                    })
                } else {
                    diesel::insert_into(linked_devices::table)
                        .values((
                            linked_devices::id.eq(&input.id),
                            linked_devices::user_id.eq(&uid),
                            linked_devices::device_name.eq(&input.device_name),
                            linked_devices::device_kind.eq(&input.device_kind),
                            linked_devices::platform.eq(&input.platform),
                            linked_devices::browser.eq(&input.browser),
                            linked_devices::is_pwa.eq(is_pwa_i),
                            linked_devices::user_agent.eq(&input.user_agent),
                            linked_devices::last_ip.eq(&input.last_ip),
                            linked_devices::session_token_hash.eq(&input.session_token_hash),
                            linked_devices::push_muted.eq(0),
                            linked_devices::default_route.eq::<Option<String>>(None),
                            linked_devices::revoked.eq(0),
                            linked_devices::last_seen_at.eq(&now_str),
                            linked_devices::created_at.eq(&now_str),
                            linked_devices::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;

                    Ok(LinkedDeviceRecord {
                        id: input.id,
                        user_id: input.user_id,
                        device_name: input.device_name,
                        device_kind: input.device_kind,
                        platform: input.platform,
                        browser: input.browser,
                        is_pwa: input.is_pwa,
                        user_agent: input.user_agent,
                        last_ip: input.last_ip,
                        session_token_hash: input.session_token_hash,
                        push_muted: false,
                        default_route: None,
                        room_context: None,
                        wall_config: serde_json::json!({}),
                        trust_status: "approved".to_string(),
                        trust_expires_at: None,
                        lan_only: false,
                        revoked: false,
                        last_seen_at: now,
                        created_at: now,
                        updated_at: now,
                    })
                }
            })
            .await
    }

    pub async fn list_linked_devices(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<LinkedDeviceRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                let mut query = linked_devices::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(linked_devices::user_id.eq(uid));
                }
                let rows: Vec<LinkedDeviceDbRow> = query
                    .filter(linked_devices::revoked.eq(0))
                    .order(linked_devices::last_seen_at.desc())
                    .load(conn)?;
                Ok(rows.into_iter().map(LinkedDeviceRecord::from).collect())
            })
            .await
    }

    pub async fn find_linked_device(
        &self,
        device_id: String,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<LinkedDeviceDbRow> = linked_devices::table
                    .filter(linked_devices::id.eq(&device_id))
                    .first(conn)
                    .optional()?;
                Ok(row.map(LinkedDeviceRecord::from))
            })
            .await
    }

    pub async fn update_linked_device(
        &self,
        device_id: String,
        patch: UpdateLinkedDevicePatch,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        let now_str = fmt_dt(Utc::now());
        let id_c = device_id.clone();
        self.db
            .run(move |conn| {
                let Some(existing) = linked_devices::table
                    .filter(linked_devices::id.eq(&id_c))
                    .select((
                        linked_devices::device_name,
                        linked_devices::device_kind,
                        linked_devices::push_muted,
                        linked_devices::default_route,
                        linked_devices::room_context,
                        linked_devices::wall_config_json,
                    ))
                    .first::<(String, String, i32, Option<String>, Option<String>, String)>(conn)
                    .optional()?
                else {
                    return Ok(());
                };

                let next_name = patch.device_name.unwrap_or(existing.0);
                let next_kind = patch.device_kind.unwrap_or(existing.1);
                let next_muted = patch.push_muted.map_or(existing.2, i32::from);
                let next_route = match patch.default_route {
                    Some(v) => v,
                    None => existing.3,
                };
                let next_room_context = match patch.room_context {
                    Some(v) => v,
                    None => existing.4,
                };
                let next_wall_cfg_json = match patch.wall_config {
                    Some(v) => serde_json::to_string(&v).unwrap_or(existing.5),
                    None => existing.5,
                };

                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&id_c)))
                    .set((
                        linked_devices::device_name.eq(&next_name),
                        linked_devices::device_kind.eq(&next_kind),
                        linked_devices::push_muted.eq(next_muted),
                        linked_devices::default_route.eq(&next_route),
                        linked_devices::room_context.eq(&next_room_context),
                        linked_devices::wall_config_json.eq(&next_wall_cfg_json),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        self.find_linked_device(device_id).await
    }

    pub async fn touch_linked_device_seen(&self, device_id: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .set((
                        linked_devices::last_seen_at.eq(&now_str),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn revoke_linked_device(&self, device_id: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .set((
                        linked_devices::revoked.eq(1),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_linked_device(&self, device_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_access_token(
        &self,
        id: TokenId,
        name: String,
        prefix: String,
        token_hash: String,
        agent_type: String,
        scopes: Vec<PermissionScope>,
        expires_at: Option<DateTime<Utc>>,
    ) -> StorageResult<AccessTokenSummary> {
        let now = Utc::now();
        let id_str = id.to_string();
        let scopes_json = serde_json::to_string(&scopes)?;
        let exp_str = expires_at.map(fmt_dt);
        let now_str = fmt_dt(now);
        let n_c = name.clone();
        let p_c = prefix.clone();
        let a_c = agent_type.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(access_tokens::table)
                    .values((
                        access_tokens::id.eq(&id_str),
                        access_tokens::name.eq(&n_c),
                        access_tokens::prefix.eq(&p_c),
                        access_tokens::token_hash.eq(&token_hash),
                        access_tokens::agent_type.eq(&a_c),
                        access_tokens::scopes_json.eq(&scopes_json),
                        access_tokens::revoked.eq(0),
                        access_tokens::expires_at.eq(&exp_str),
                        access_tokens::created_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(AccessTokenSummary {
            id,
            name,
            prefix,
            agent_type,
            scopes,
            revoked: false,
            last_used_at: None,
            expires_at,
            created_at: now,
        })
    }

    pub async fn verify_access_token(
        &self,
        token_hash: String,
    ) -> StorageResult<Option<AccessTokenSummary>> {
        let now = Utc::now();
        let now_str = fmt_dt(now);
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    Option<String>,
                    Option<String>,
                    String,
                );
                let row: Option<Row> = access_tokens::table
                    .filter(access_tokens::token_hash.eq(&token_hash))
                    .select((
                        access_tokens::id,
                        access_tokens::name,
                        access_tokens::prefix,
                        access_tokens::agent_type,
                        access_tokens::scopes_json,
                        access_tokens::revoked,
                        access_tokens::last_used_at,
                        access_tokens::expires_at,
                        access_tokens::created_at,
                    ))
                    .first(conn)
                    .optional()?;
                let Some(r) = row else {
                    return Ok(None);
                };
                let revoked = r.5 != 0;
                let expires_at = r.7.as_deref().map(parse_dt);
                if revoked || expires_at.is_some_and(|e| e < now) {
                    return Ok(None);
                }
                let _ = diesel::update(access_tokens::table.filter(access_tokens::id.eq(&r.0)))
                    .set(access_tokens::last_used_at.eq(Some(&now_str)))
                    .execute(conn);
                Ok(Some(AccessTokenSummary {
                    id: r.0.parse().unwrap_or_default(),
                    name: r.1,
                    prefix: r.2,
                    agent_type: r.3,
                    scopes: serde_json::from_str(&r.4)?,
                    revoked,
                    last_used_at: Some(now),
                    expires_at,
                    created_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn list_access_tokens(&self) -> StorageResult<Vec<AccessTokenSummary>> {
        self.db
            .run(|conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    Option<String>,
                    Option<String>,
                    String,
                );
                let rows: Vec<Row> = access_tokens::table
                    .select((
                        access_tokens::id,
                        access_tokens::name,
                        access_tokens::prefix,
                        access_tokens::agent_type,
                        access_tokens::scopes_json,
                        access_tokens::revoked,
                        access_tokens::last_used_at,
                        access_tokens::expires_at,
                        access_tokens::created_at,
                    ))
                    .order(access_tokens::created_at.desc())
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(AccessTokenSummary {
                        id: r.0.parse().unwrap_or_default(),
                        name: r.1,
                        prefix: r.2,
                        agent_type: r.3,
                        scopes: serde_json::from_str(&r.4)?,
                        revoked: r.5 != 0,
                        last_used_at: r.6.as_deref().map(parse_dt),
                        expires_at: r.7.as_deref().map(parse_dt),
                        created_at: parse_dt(&r.8),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn revoke_access_token(&self, id: TokenId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::update(access_tokens::table.filter(access_tokens::id.eq(&id_str)))
                    .set(access_tokens::revoked.eq(1))
                    .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("token {id_str}")));
                }
                Ok(())
            })
            .await
    }

    // ==================== HOMEKIT PERSISTENCE ====================

    pub async fn load_homekit_bridge(&self) -> StorageResult<Option<HomeKitBridgeRecord>> {
        let secrets = self.secrets.clone();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    i32,
                    i32,
                    String,
                    String,
                    String,
                );
                let row: Option<Row> = homekit_bridge_state::table
                    .filter(homekit_bridge_state::id.eq(1))
                    .select((
                        homekit_bridge_state::bridge_name,
                        homekit_bridge_state::device_id,
                        homekit_bridge_state::setup_code,
                        homekit_bridge_state::setup_id,
                        homekit_bridge_state::config_number,
                        homekit_bridge_state::port,
                        homekit_bridge_state::encrypted_ed25519_seed,
                        homekit_bridge_state::created_at,
                        homekit_bridge_state::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                let Some(r) = row else {
                    return Ok(None);
                };
                let seed_hex = secrets.decrypt_string(&r.6)?;
                let seed_vec = hex::decode(seed_hex).map_err(|_| {
                    StorageError::Crypto(crate::crypto::CryptoError::DecryptionFailed)
                })?;
                let ed25519_seed: [u8; 32] = seed_vec.try_into().map_err(|_| {
                    StorageError::Crypto(crate::crypto::CryptoError::InvalidKeyLength)
                })?;
                Ok(Some(HomeKitBridgeRecord {
                    bridge_name: r.0,
                    device_id: r.1,
                    setup_code: r.2,
                    setup_id: r.3,
                    config_number: r.4,
                    port: r.5,
                    ed25519_seed,
                    created_at: parse_dt(&r.7),
                    updated_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn save_homekit_bridge(&self, rec: &HomeKitBridgeRecord) -> StorageResult<()> {
        let encrypted_seed = self
            .secrets
            .encrypt_string(&hex::encode(rec.ed25519_seed))?;
        let r = rec.clone();
        let cat = fmt_dt(r.created_at);
        let uat = fmt_dt(r.updated_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(homekit_bridge_state::table)
                    .values((
                        homekit_bridge_state::id.eq(1),
                        homekit_bridge_state::bridge_name.eq(&r.bridge_name),
                        homekit_bridge_state::device_id.eq(&r.device_id),
                        homekit_bridge_state::setup_code.eq(&r.setup_code),
                        homekit_bridge_state::setup_id.eq(&r.setup_id),
                        homekit_bridge_state::config_number.eq(r.config_number),
                        homekit_bridge_state::port.eq(r.port),
                        homekit_bridge_state::encrypted_ed25519_seed.eq(&encrypted_seed),
                        homekit_bridge_state::created_at.eq(&cat),
                        homekit_bridge_state::updated_at.eq(&uat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn upsert_homekit_pairing(
        &self,
        pairing: &HomeKitPairingRecord,
    ) -> StorageResult<()> {
        let p = pairing.clone();
        let ts = fmt_dt(p.paired_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(homekit_pairings::table)
                    .values((
                        homekit_pairings::controller_id.eq(&p.controller_id),
                        homekit_pairings::public_key_hex.eq(&p.public_key_hex),
                        homekit_pairings::permissions.eq(p.permissions),
                        homekit_pairings::paired_at.eq(&ts),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn remove_homekit_pairing(&self, controller_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    homekit_pairings::table
                        .filter(homekit_pairings::controller_id.eq(&controller_id)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_homekit_pairings(&self) -> StorageResult<Vec<HomeKitPairingRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, String, i32, String)> = homekit_pairings::table
                    .select((
                        homekit_pairings::controller_id,
                        homekit_pairings::public_key_hex,
                        homekit_pairings::permissions,
                        homekit_pairings::paired_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| HomeKitPairingRecord {
                        controller_id: r.0,
                        public_key_hex: r.1,
                        permissions: r.2,
                        paired_at: parse_dt(&r.3),
                    })
                    .collect())
            })
            .await
    }

    pub async fn set_homekit_published(
        &self,
        resource_id: ResourceId,
        category: i32,
        published: bool,
        metadata: Value,
    ) -> StorageResult<HomeKitPublishedAccessory> {
        let res_str = resource_id.to_string();
        let meta_str = serde_json::to_string(&metadata)?;
        let now = Utc::now();
        let now_str = fmt_dt(now);
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing: Option<(i32, String)> = homekit_published_accessories::table
                        .filter(homekit_published_accessories::resource_id.eq(&res_str))
                        .select((
                            homekit_published_accessories::aid,
                            homekit_published_accessories::created_at,
                        ))
                        .first(tx)
                        .optional()?;

                    let (aid, created_at) = if let Some((existing_aid, cat)) = existing {
                        diesel::update(
                            homekit_published_accessories::table
                                .filter(homekit_published_accessories::resource_id.eq(&res_str)),
                        )
                        .set((
                            homekit_published_accessories::category.eq(category),
                            homekit_published_accessories::published.eq(i32::from(published)),
                            homekit_published_accessories::metadata_json.eq(&meta_str),
                        ))
                        .execute(tx)?;
                        (existing_aid, parse_dt(&cat))
                    } else {
                        let max_aid: Option<i32> = homekit_published_accessories::table
                            .select(diesel::dsl::max(homekit_published_accessories::aid))
                            .first(tx)?;
                        // AID 1 is reserved for the bridge accessory itself
                        let next_aid = max_aid.unwrap_or(1) + 1;
                        diesel::insert_into(homekit_published_accessories::table)
                            .values((
                                homekit_published_accessories::resource_id.eq(&res_str),
                                homekit_published_accessories::aid.eq(next_aid),
                                homekit_published_accessories::category.eq(category),
                                homekit_published_accessories::published.eq(i32::from(published)),
                                homekit_published_accessories::metadata_json.eq(&meta_str),
                                homekit_published_accessories::created_at.eq(&now_str),
                            ))
                            .execute(tx)?;
                        (next_aid, now)
                    };

                    let mode = if published {
                        "bridged_by_sentinel"
                    } else {
                        "eligible_not_published"
                    };
                    diesel::update(resources::table.filter(resources::id.eq(&res_str)))
                        .set((
                            resources::apple_home_mode.eq(mode),
                            resources::updated_at.eq(&now_str),
                        ))
                        .execute(tx)?;

                    // Increment HAP configuration number so controllers refresh accessory database
                    diesel::update(
                        homekit_bridge_state::table.filter(homekit_bridge_state::id.eq(1)),
                    )
                    .set((
                        homekit_bridge_state::config_number
                            .eq(homekit_bridge_state::config_number + 1),
                        homekit_bridge_state::updated_at.eq(&now_str),
                    ))
                    .execute(tx)?;

                    Ok(HomeKitPublishedAccessory {
                        resource_id,
                        aid,
                        category,
                        published,
                        metadata,
                        created_at,
                    })
                })
            })
            .await
    }

    pub async fn list_homekit_published(&self) -> StorageResult<Vec<HomeKitPublishedAccessory>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, i32, i32, i32, String, String)> =
                    homekit_published_accessories::table
                        .select((
                            homekit_published_accessories::resource_id,
                            homekit_published_accessories::aid,
                            homekit_published_accessories::category,
                            homekit_published_accessories::published,
                            homekit_published_accessories::metadata_json,
                            homekit_published_accessories::created_at,
                        ))
                        .order(homekit_published_accessories::aid.asc())
                        .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(HomeKitPublishedAccessory {
                        resource_id: r.0.parse().unwrap_or_default(),
                        aid: r.1,
                        category: r.2,
                        published: r.3 != 0,
                        metadata: serde_json::from_str(&r.4)?,
                        created_at: parse_dt(&r.5),
                    });
                }
                Ok(out)
            })
            .await
    }

    // ==================== USER PREFERENCES & RETENTION ====================

    pub async fn set_preference(&self, key: String, value: Value) -> StorageResult<()> {
        let val_str = serde_json::to_string(&value)?;
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::replace_into(user_preferences::table)
                    .values((
                        user_preferences::pref_key.eq(&key),
                        user_preferences::value_json.eq(&val_str),
                        user_preferences::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_preferences(&self) -> StorageResult<BTreeMap<String, Value>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, String)> = user_preferences::table
                    .select((user_preferences::pref_key, user_preferences::value_json))
                    .load(conn)?;
                let mut out = BTreeMap::new();
                for (k, v) in rows {
                    out.insert(k, serde_json::from_str(&v)?);
                }
                Ok(out)
            })
            .await
    }

    pub async fn prune_retention(
        &self,
        event_days: i64,
        audit_days: i64,
    ) -> StorageResult<(usize, usize)> {
        let event_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(event_days.max(1)));
        let audit_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(audit_days.max(1)));
        let noisy_telemetry_cutoff = fmt_dt(Utc::now() - chrono::Duration::hours(1));
        let obs_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(90));
        self.db
            .run(move |conn| {
                let deleted_noisy = diesel::delete(
                    domain_events::table
                        .filter(domain_events::event_type.eq("network.telemetry_updated"))
                        .filter(domain_events::timestamp.lt(&noisy_telemetry_cutoff)),
                )
                .execute(conn)?;
                let deleted_old_events = diesel::delete(
                    domain_events::table.filter(domain_events::timestamp.lt(&event_cutoff)),
                )
                .execute(conn)?;
                let deleted_audits = diesel::delete(
                    audit_records::table.filter(audit_records::created_at.lt(&audit_cutoff)),
                )
                .execute(conn)?;
                let _ = diesel::delete(
                    crate::schema::house_observations::table
                        .filter(crate::schema::house_observations::observed_at.lt(&obs_cutoff)),
                )
                .execute(conn);
                let _ =
                    diesel::connection::SimpleConnection::batch_execute(conn, "PRAGMA optimize;");
                Ok((deleted_noisy + deleted_old_events, deleted_audits))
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

type CommandExecRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
);

#[allow(clippy::type_complexity)]
fn command_exec_columns() -> (
    command_executions::id,
    command_executions::command_name,
    command_executions::resource_id,
    command_executions::actor_id,
    command_executions::actor_label,
    command_executions::transport,
    command_executions::correlation_id,
    command_executions::idempotency_key,
    command_executions::status,
    command_executions::input_redacted_json,
    command_executions::output_json,
    command_executions::error_message,
    command_executions::created_at,
    command_executions::completed_at,
) {
    (
        command_executions::id,
        command_executions::command_name,
        command_executions::resource_id,
        command_executions::actor_id,
        command_executions::actor_label,
        command_executions::transport,
        command_executions::correlation_id,
        command_executions::idempotency_key,
        command_executions::status,
        command_executions::input_redacted_json,
        command_executions::output_json,
        command_executions::error_message,
        command_executions::created_at,
        command_executions::completed_at,
    )
}

fn row_to_command_exec(r: CommandExecRow) -> StorageResult<CommandExecution> {
    let id: CommandExecutionId =
        r.0.parse()
            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
    let status: CommandStatus = serde_from_tag(&r.8)?;
    Ok(CommandExecution {
        id,
        command_name: r.1,
        resource_id: r.2.as_deref().and_then(|s| s.parse().ok()),
        actor_id: r.3.parse().unwrap_or_default(),
        actor_label: r.4,
        transport: serde_from_tag(&r.5)?,
        correlation_id: r.6.parse().unwrap_or_default(),
        idempotency_key: r.7,
        status,
        input_redacted: serde_json::from_str(&r.9)?,
        output: r.10.as_deref().map(serde_json::from_str).transpose()?,
        error_message: r.11,
        created_at: parse_dt(&r.12),
        completed_at: r.13.as_deref().map(parse_dt),
    })
}
