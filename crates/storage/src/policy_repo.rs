//! Storage repository for Sentinel Access Policies (Layer-7 Firewall),
//! 1-Tap Device Enrollments, Device Trust State, and Access Requests.

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use sentinel_core::ActorId;

use crate::pool::StorageResult;
use crate::repositories::{LinkedDeviceRecord, Store};
use crate::schema::{access_policies, access_requests, device_enrollments, linked_devices};

fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PolicyTimeWindow {
    /// "HH:MM" 24-hour start time (local server time)
    pub start_hhmm: String,
    /// "HH:MM" 24-hour end time (local server time)
    pub end_hhmm: String,
    /// Optional weekday filter: 0 = Sun .. 6 = Sat
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PolicyConditions {
    #[serde(default)]
    pub lan_only: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_cidrs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_window: Option<PolicyTimeWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub require_approved_device: bool,
    /// Optional explicit UniFi-style source zone tag ("household" | "devices" | "ai_agents" | "api_mcp" | "guests" | "external")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_zone: Option<String>,
    /// Optional explicit UniFi-style destination zone tag ("smart_home" | "cameras" | "climate" | "services" | "ai_tools" | "system")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dest_zone: Option<String>,
    /// Log a structured security audit event whenever this rule matches
    #[serde(default)]
    pub log_matches: bool,
    /// Optional AI provider filter (e.g. ["openai", "anthropic", "gemini", "ollama", "local", "mcp"])
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ai_providers: Vec<String>,
    /// Optional hourly invocation cap (ideal for AI agents, MCP tokens, and high-frequency commands)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_calls_per_hour: Option<u32>,
    /// Protect exterior / porch / floodlight devices under this rule
    #[serde(default)]
    pub block_exterior: bool,
    /// Monitor / shadow mode: record match in trace & audit log without enforcing block/approval
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessPolicyRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub priority: i32,
    /// "allow" | "deny"
    pub effect: String,
    /// "any" | "role" | "user" | "device"
    pub subject_type: String,
    pub subject_id: Option<String>,
    /// "all" | "service" | "resource" | "resource_kind" | "section" | "command"
    pub target_type: String,
    pub target_id: Option<String>,
    pub actions: Vec<String>,
    pub conditions: PolicyConditions,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAccessPolicyRecord {
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub priority: i32,
    pub effect: String,
    pub subject_type: String,
    pub subject_id: Option<String>,
    pub target_type: String,
    pub target_id: Option<String>,
    pub actions: Vec<String>,
    pub conditions: PolicyConditions,
    pub created_by: String,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateAccessPolicyPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub enabled: Option<bool>,
    pub priority: Option<i32>,
    pub effect: Option<String>,
    pub subject_type: Option<String>,
    pub subject_id: Option<Option<String>>,
    pub target_type: Option<String>,
    pub target_id: Option<Option<String>>,
    pub actions: Option<Vec<String>>,
    pub conditions: Option<PolicyConditions>,
}

#[derive(Debug, Clone, Queryable)]
struct AccessPolicyRow {
    id: String,
    name: String,
    description: String,
    enabled: i32,
    priority: i32,
    effect: String,
    subject_type: String,
    subject_id: Option<String>,
    target_type: String,
    target_id: Option<String>,
    actions_json: String,
    conditions_json: String,
    created_by: String,
    created_at: String,
    updated_at: String,
}

impl From<AccessPolicyRow> for AccessPolicyRecord {
    fn from(r: AccessPolicyRow) -> Self {
        let actions = serde_json::from_str::<Vec<String>>(&r.actions_json)
            .unwrap_or_else(|_| vec!["*".to_string()]);
        let conditions =
            serde_json::from_str::<PolicyConditions>(&r.conditions_json).unwrap_or_default();
        Self {
            id: r.id,
            name: r.name,
            description: r.description,
            enabled: r.enabled != 0,
            priority: r.priority,
            effect: r.effect,
            subject_type: r.subject_type,
            subject_id: r.subject_id,
            target_type: r.target_type,
            target_id: r.target_id,
            actions,
            conditions,
            created_by: r.created_by,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceEnrollmentRecord {
    pub id: String,
    pub code: String,
    pub label: String,
    pub target_user_id: ActorId,
    pub auto_approve: bool,
    pub trust_expires_at: Option<DateTime<Utc>>,
    pub lan_only: bool,
    pub max_uses: i32,
    pub uses_count: i32,
    pub expires_at: DateTime<Utc>,
    pub revoked: bool,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewDeviceEnrollmentRecord {
    pub code: String,
    pub label: String,
    pub target_user_id: ActorId,
    pub auto_approve: bool,
    pub trust_expires_at: Option<DateTime<Utc>>,
    pub lan_only: bool,
    pub max_uses: i32,
    pub expires_at: DateTime<Utc>,
    pub created_by: String,
}

#[derive(Debug, Clone, Queryable)]
struct DeviceEnrollmentRow {
    id: String,
    code: String,
    label: String,
    target_user_id: String,
    auto_approve: i32,
    trust_expires_at: Option<String>,
    lan_only: i32,
    max_uses: i32,
    uses_count: i32,
    expires_at: String,
    revoked: i32,
    created_by: String,
    created_at: String,
}

impl From<DeviceEnrollmentRow> for DeviceEnrollmentRecord {
    fn from(r: DeviceEnrollmentRow) -> Self {
        Self {
            id: r.id,
            code: r.code,
            label: r.label,
            target_user_id: r.target_user_id.parse().unwrap_or_default(),
            auto_approve: r.auto_approve != 0,
            trust_expires_at: r.trust_expires_at.as_deref().map(parse_dt),
            lan_only: r.lan_only != 0,
            max_uses: r.max_uses,
            uses_count: r.uses_count,
            expires_at: parse_dt(&r.expires_at),
            revoked: r.revoked != 0,
            created_by: r.created_by,
            created_at: parse_dt(&r.created_at),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessRequestRecord {
    pub id: String,
    /// "device_approval" | "service_access" | "resource_access"
    pub request_type: String,
    pub user_id: ActorId,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub target_label: Option<String>,
    pub reason: String,
    /// "pending" | "approved" | "denied"
    pub status: String,
    pub decided_by: Option<String>,
    pub decided_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAccessRequestRecord {
    pub request_type: String,
    pub user_id: ActorId,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub target_label: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Queryable)]
struct AccessRequestRow {
    id: String,
    request_type: String,
    user_id: String,
    device_id: Option<String>,
    device_name: Option<String>,
    target_type: Option<String>,
    target_id: Option<String>,
    target_label: Option<String>,
    reason: String,
    status: String,
    decided_by: Option<String>,
    decided_at: Option<String>,
    created_at: String,
}

impl From<AccessRequestRow> for AccessRequestRecord {
    fn from(r: AccessRequestRow) -> Self {
        Self {
            id: r.id,
            request_type: r.request_type,
            user_id: r.user_id.parse().unwrap_or_default(),
            device_id: r.device_id,
            device_name: r.device_name,
            target_type: r.target_type,
            target_id: r.target_id,
            target_label: r.target_label,
            reason: r.reason,
            status: r.status,
            decided_by: r.decided_by,
            decided_at: r.decided_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct UpdateDeviceTrustPatch {
    pub trust_status: Option<String>,
    pub trust_expires_at: Option<Option<DateTime<Utc>>>,
    pub lan_only: Option<bool>,
}

impl Store {
    // ── Access Policies ─────────────────────────────────────────────────────

    pub async fn list_access_policies(&self) -> StorageResult<Vec<AccessPolicyRecord>> {
        self.db
            .run(move |conn| {
                let rows: Vec<AccessPolicyRow> = access_policies::table
                    .order((
                        access_policies::priority.asc(),
                        access_policies::created_at.asc(),
                    ))
                    .load(conn)?;
                Ok(rows.into_iter().map(AccessPolicyRecord::from).collect())
            })
            .await
    }

    pub async fn find_access_policy(
        &self,
        policy_id: String,
    ) -> StorageResult<Option<AccessPolicyRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<AccessPolicyRow> = access_policies::table
                    .filter(access_policies::id.eq(&policy_id))
                    .first(conn)
                    .optional()?;
                Ok(row.map(AccessPolicyRecord::from))
            })
            .await
    }

    pub async fn create_access_policy(
        &self,
        input: NewAccessPolicyRecord,
    ) -> StorageResult<AccessPolicyRecord> {
        let id = format!("pol-{}", Uuid::now_v7());
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let actions_json =
            serde_json::to_string(&input.actions).unwrap_or_else(|_| "[\"*\"]".into());
        let conditions_json =
            serde_json::to_string(&input.conditions).unwrap_or_else(|_| "{}".into());

        let record = AccessPolicyRecord {
            id: id.clone(),
            name: input.name.clone(),
            description: input.description.clone(),
            enabled: input.enabled,
            priority: input.priority,
            effect: input.effect.clone(),
            subject_type: input.subject_type.clone(),
            subject_id: input.subject_id.clone(),
            target_type: input.target_type.clone(),
            target_id: input.target_id.clone(),
            actions: input.actions,
            conditions: input.conditions,
            created_by: input.created_by.clone(),
            created_at: now,
            updated_at: now,
        };

        self.db
            .run(move |conn| {
                diesel::insert_into(access_policies::table)
                    .values((
                        access_policies::id.eq(&id),
                        access_policies::name.eq(&input.name),
                        access_policies::description.eq(&input.description),
                        access_policies::enabled.eq(i32::from(input.enabled)),
                        access_policies::priority.eq(input.priority),
                        access_policies::effect.eq(&input.effect),
                        access_policies::subject_type.eq(&input.subject_type),
                        access_policies::subject_id.eq(&input.subject_id),
                        access_policies::target_type.eq(&input.target_type),
                        access_policies::target_id.eq(&input.target_id),
                        access_policies::actions_json.eq(&actions_json),
                        access_policies::conditions_json.eq(&conditions_json),
                        access_policies::created_by.eq(&input.created_by),
                        access_policies::created_at.eq(&now_str),
                        access_policies::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(record)
    }

    pub async fn update_access_policy(
        &self,
        policy_id: String,
        patch: UpdateAccessPolicyPatch,
    ) -> StorageResult<Option<AccessPolicyRecord>> {
        let Some(existing) = self.find_access_policy(policy_id.clone()).await? else {
            return Ok(None);
        };
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let next_name = patch.name.unwrap_or(existing.name);
        let next_desc = patch.description.unwrap_or(existing.description);
        let next_enabled = patch.enabled.unwrap_or(existing.enabled);
        let next_priority = patch.priority.unwrap_or(existing.priority);
        let next_effect = patch.effect.unwrap_or(existing.effect);
        let next_subject_type = patch.subject_type.unwrap_or(existing.subject_type);
        let next_subject_id = match patch.subject_id {
            Some(v) => v,
            None => existing.subject_id,
        };
        let next_target_type = patch.target_type.unwrap_or(existing.target_type);
        let next_target_id = match patch.target_id {
            Some(v) => v,
            None => existing.target_id,
        };
        let next_actions = patch.actions.unwrap_or(existing.actions);
        let next_conditions = patch.conditions.unwrap_or(existing.conditions);
        let actions_json =
            serde_json::to_string(&next_actions).unwrap_or_else(|_| "[\"*\"]".into());
        let conditions_json =
            serde_json::to_string(&next_conditions).unwrap_or_else(|_| "{}".into());

        let pid = policy_id.clone();
        self.db
            .run(move |conn| {
                diesel::update(access_policies::table.filter(access_policies::id.eq(&pid)))
                    .set((
                        access_policies::name.eq(&next_name),
                        access_policies::description.eq(&next_desc),
                        access_policies::enabled.eq(i32::from(next_enabled)),
                        access_policies::priority.eq(next_priority),
                        access_policies::effect.eq(&next_effect),
                        access_policies::subject_type.eq(&next_subject_type),
                        access_policies::subject_id.eq(&next_subject_id),
                        access_policies::target_type.eq(&next_target_type),
                        access_policies::target_id.eq(&next_target_id),
                        access_policies::actions_json.eq(&actions_json),
                        access_policies::conditions_json.eq(&conditions_json),
                        access_policies::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        self.find_access_policy(policy_id).await
    }

    pub async fn delete_access_policy(&self, policy_id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let count = diesel::delete(
                    access_policies::table.filter(access_policies::id.eq(&policy_id)),
                )
                .execute(conn)?;
                Ok(count > 0)
            })
            .await
    }

    // ── Device Enrollments ──────────────────────────────────────────────────

    pub async fn list_device_enrollments(&self) -> StorageResult<Vec<DeviceEnrollmentRecord>> {
        self.db
            .run(move |conn| {
                let rows: Vec<DeviceEnrollmentRow> = device_enrollments::table
                    .order(device_enrollments::created_at.desc())
                    .load(conn)?;
                Ok(rows.into_iter().map(DeviceEnrollmentRecord::from).collect())
            })
            .await
    }

    pub async fn find_device_enrollment_by_code(
        &self,
        code: String,
    ) -> StorageResult<Option<DeviceEnrollmentRecord>> {
        let clean = code.trim().to_ascii_uppercase();
        self.db
            .run(move |conn| {
                let row: Option<DeviceEnrollmentRow> = device_enrollments::table
                    .filter(device_enrollments::code.eq(&clean))
                    .first(conn)
                    .optional()?;
                Ok(row.map(DeviceEnrollmentRecord::from))
            })
            .await
    }

    pub async fn create_device_enrollment(
        &self,
        input: NewDeviceEnrollmentRecord,
    ) -> StorageResult<DeviceEnrollmentRecord> {
        let id = format!("enr-{}", Uuid::now_v7());
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let code = input.code.trim().to_ascii_uppercase();
        let target_uid = input.target_user_id.to_string();
        let trust_exp_str = input.trust_expires_at.map(fmt_dt);
        let exp_str = fmt_dt(input.expires_at);

        let record = DeviceEnrollmentRecord {
            id: id.clone(),
            code: code.clone(),
            label: input.label.clone(),
            target_user_id: input.target_user_id,
            auto_approve: input.auto_approve,
            trust_expires_at: input.trust_expires_at,
            lan_only: input.lan_only,
            max_uses: input.max_uses,
            uses_count: 0,
            expires_at: input.expires_at,
            revoked: false,
            created_by: input.created_by.clone(),
            created_at: now,
        };

        self.db
            .run(move |conn| {
                diesel::insert_into(device_enrollments::table)
                    .values((
                        device_enrollments::id.eq(&id),
                        device_enrollments::code.eq(&code),
                        device_enrollments::label.eq(&input.label),
                        device_enrollments::target_user_id.eq(&target_uid),
                        device_enrollments::auto_approve.eq(i32::from(input.auto_approve)),
                        device_enrollments::trust_expires_at.eq(&trust_exp_str),
                        device_enrollments::lan_only.eq(i32::from(input.lan_only)),
                        device_enrollments::max_uses.eq(input.max_uses),
                        device_enrollments::uses_count.eq(0),
                        device_enrollments::expires_at.eq(&exp_str),
                        device_enrollments::revoked.eq(0),
                        device_enrollments::created_by.eq(&input.created_by),
                        device_enrollments::created_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(record)
    }

    pub async fn increment_enrollment_use(&self, enrollment_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::update(
                    device_enrollments::table.filter(device_enrollments::id.eq(&enrollment_id)),
                )
                .set(device_enrollments::uses_count.eq(device_enrollments::uses_count + 1))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn revoke_device_enrollment(&self, enrollment_id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let count = diesel::update(
                    device_enrollments::table.filter(device_enrollments::id.eq(&enrollment_id)),
                )
                .set(device_enrollments::revoked.eq(1))
                .execute(conn)?;
                Ok(count > 0)
            })
            .await
    }

    // ── Access Requests ─────────────────────────────────────────────────────

    pub async fn list_access_requests(
        &self,
        user_filter: Option<ActorId>,
    ) -> StorageResult<Vec<AccessRequestRecord>> {
        let uid = user_filter.map(|u| u.to_string());
        self.db
            .run(move |conn| {
                let mut query = access_requests::table.into_boxed();
                if let Some(u) = uid {
                    query = query.filter(access_requests::user_id.eq(u));
                }
                let rows: Vec<AccessRequestRow> = query
                    .order(access_requests::created_at.desc())
                    .limit(100)
                    .load(conn)?;
                Ok(rows.into_iter().map(AccessRequestRecord::from).collect())
            })
            .await
    }

    pub async fn find_access_request(
        &self,
        request_id: String,
    ) -> StorageResult<Option<AccessRequestRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<AccessRequestRow> = access_requests::table
                    .filter(access_requests::id.eq(&request_id))
                    .first(conn)
                    .optional()?;
                Ok(row.map(AccessRequestRecord::from))
            })
            .await
    }

    pub async fn create_access_request(
        &self,
        input: NewAccessRequestRecord,
    ) -> StorageResult<AccessRequestRecord> {
        let id = format!("req-{}", Uuid::now_v7());
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let uid = input.user_id.to_string();

        let record = AccessRequestRecord {
            id: id.clone(),
            request_type: input.request_type.clone(),
            user_id: input.user_id,
            device_id: input.device_id.clone(),
            device_name: input.device_name.clone(),
            target_type: input.target_type.clone(),
            target_id: input.target_id.clone(),
            target_label: input.target_label.clone(),
            reason: input.reason.clone(),
            status: "pending".into(),
            decided_by: None,
            decided_at: None,
            created_at: now,
        };

        self.db
            .run(move |conn| {
                diesel::insert_into(access_requests::table)
                    .values((
                        access_requests::id.eq(&id),
                        access_requests::request_type.eq(&input.request_type),
                        access_requests::user_id.eq(&uid),
                        access_requests::device_id.eq(&input.device_id),
                        access_requests::device_name.eq(&input.device_name),
                        access_requests::target_type.eq(&input.target_type),
                        access_requests::target_id.eq(&input.target_id),
                        access_requests::target_label.eq(&input.target_label),
                        access_requests::reason.eq(&input.reason),
                        access_requests::status.eq("pending"),
                        access_requests::created_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(record)
    }

    pub async fn decide_access_request(
        &self,
        request_id: String,
        status: String,
        decided_by: String,
    ) -> StorageResult<Option<AccessRequestRecord>> {
        let now_str = fmt_dt(Utc::now());
        let rid = request_id.clone();
        self.db
            .run(move |conn| {
                diesel::update(access_requests::table.filter(access_requests::id.eq(&rid)))
                    .set((
                        access_requests::status.eq(&status),
                        access_requests::decided_by.eq(Some(&decided_by)),
                        access_requests::decided_at.eq(Some(&now_str)),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        self.find_access_request(request_id).await
    }

    // ── Linked Device Trust Helpers ─────────────────────────────────────────

    pub async fn find_linked_device_by_session_hash(
        &self,
        session_hash: String,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        #[derive(Queryable)]
        struct LinkedDeviceSessionRow {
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

        self.db
            .run(move |conn| {
                let row: Option<LinkedDeviceSessionRow> = linked_devices::table
                    .filter(linked_devices::session_token_hash.eq(&session_hash))
                    .filter(linked_devices::revoked.eq(0))
                    .order(linked_devices::last_seen_at.desc())
                    .select((
                        linked_devices::id,
                        linked_devices::user_id,
                        linked_devices::device_name,
                        linked_devices::device_kind,
                        linked_devices::platform,
                        linked_devices::browser,
                        linked_devices::is_pwa,
                        linked_devices::user_agent,
                        linked_devices::last_ip,
                        linked_devices::session_token_hash,
                        linked_devices::push_muted,
                        linked_devices::default_route,
                        linked_devices::revoked,
                        linked_devices::last_seen_at,
                        linked_devices::created_at,
                        linked_devices::updated_at,
                        linked_devices::room_context,
                        linked_devices::wall_config_json,
                        linked_devices::trust_status,
                        linked_devices::trust_expires_at,
                        linked_devices::lan_only,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| LinkedDeviceRecord {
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
                    revoked: r.revoked != 0,
                    last_seen_at: parse_dt(&r.last_seen_at),
                    created_at: parse_dt(&r.created_at),
                    updated_at: parse_dt(&r.updated_at),
                    room_context: r.room_context,
                    wall_config: serde_json::from_str::<Value>(&r.wall_config_json)
                        .unwrap_or_else(|_| serde_json::json!({})),
                    trust_status: r.trust_status,
                    trust_expires_at: r.trust_expires_at.as_deref().map(parse_dt),
                    lan_only: r.lan_only != 0,
                }))
            })
            .await
    }

    pub async fn update_linked_device_trust(
        &self,
        device_id: String,
        patch: UpdateDeviceTrustPatch,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        let Some(existing) = self.find_linked_device(device_id.clone()).await? else {
            return Ok(None);
        };
        let now_str = fmt_dt(Utc::now());
        let next_status = patch.trust_status.unwrap_or(existing.trust_status);
        let next_expires = match patch.trust_expires_at {
            Some(v) => v.map(fmt_dt),
            None => existing.trust_expires_at.map(fmt_dt),
        };
        let next_lan_only = patch.lan_only.unwrap_or(existing.lan_only);
        let did = device_id.clone();

        self.db
            .run(move |conn| {
                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&did)))
                    .set((
                        linked_devices::trust_status.eq(&next_status),
                        linked_devices::trust_expires_at.eq(&next_expires),
                        linked_devices::lan_only.eq(i32::from(next_lan_only)),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        self.find_linked_device(device_id).await
    }
}
