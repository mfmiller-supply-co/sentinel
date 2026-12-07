use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use sentinel_core::{AccessTokenSummary, ActorId, PermissionScope};
use sentinel_storage::DatabaseDiagnostics;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreatedToken {
    pub summary: AccessTokenSummary,
    /// Returned only once at creation time.
    pub plaintext_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthSessionInfo {
    pub user_id: ActorId,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub csrf_token: String,
    pub scopes: Vec<PermissionScope>,
    pub expires_at: DateTime<Utc>,
    pub role_id: String,
    pub role_name: String,
    pub role_color: String,
    pub allowed_sections: Vec<String>,
    pub real_role_id: String,
    pub real_role_name: String,
    pub can_impersonate: bool,
    pub impersonating_role_id: Option<String>,
    pub impersonating_role_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UserAccountSummary {
    pub id: ActorId,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub role_id: String,
    pub role_name: String,
    pub role_color: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub active_sessions: i64,
    pub is_current_user: bool,
}

pub const HOUSEHOLD_MEMBER_PROFILES_PREF_KEY: &str = "household_member_profiles";
pub const HOUSEHOLD_ACCOUNT_NICKNAMES_PREF_KEY: &str = "household_account_nicknames";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredHouseholdProfile {
    pub id: String,
    pub name: String,
    #[serde(default = "default_member_kind_child")]
    pub member_kind: String,
    #[serde(default)]
    pub nicknames: Vec<String>,
    #[serde(default)]
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub room_hint: Option<String>,
    pub created_at: DateTime<Utc>,
}

fn default_member_kind_child() -> String {
    "child".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HouseholdMemberSummary {
    pub id: String,
    pub name: String,
    pub username: Option<String>,
    /// `"account"` | `"child"` | `"family"` | `"pet"` | `"guest"`
    pub member_kind: String,
    pub has_account: bool,
    pub role_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub nicknames: Vec<String>,
    pub room_hint: Option<String>,
    #[serde(default)]
    pub assigned_resource_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveHouseholdMemberRequest {
    pub name: String,
    #[serde(default = "default_member_kind_child")]
    pub member_kind: String,
    #[serde(default)]
    pub nicknames: Vec<String>,
    #[serde(default)]
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub room_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateResourceAssignmentRequest {
    #[serde(default)]
    pub assigned_user_ids: Vec<String>,
    #[serde(default)]
    pub custom_aliases: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserProfileRequest {
    pub username: Option<String>,
    pub display_name: Option<String>,
    /// `None` keeps existing avatar; `Some("")` removes it; `Some("data:image/...")` sets it.
    pub avatar_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RoleSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub scopes: Vec<PermissionScope>,
    pub allowed_sections: Vec<String>,
    pub is_system: bool,
    pub user_count: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveRoleRequest {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_role_color")]
    pub color: String,
    pub scopes: Vec<PermissionScope>,
    pub allowed_sections: Vec<String>,
}

fn default_role_color() -> String {
    "accent".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SecurityPosture {
    pub default_deny_enforced: bool,
    pub vault_encrypted_at_rest: bool,
    pub resources_by_trust: BTreeMap<String, usize>,
    pub active_tokens: usize,
    pub revoked_tokens: usize,
    pub policy_violations_recent: usize,
    pub quarantined_resources: usize,
    pub privileged_commands_recent: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SystemDiagnostics {
    pub version: String,
    pub uptime_seconds: u64,
    pub database: DatabaseHealthSummary,
    pub event_bus_subscribers: usize,
    pub integrations_total: usize,
    pub integrations_healthy: usize,
    pub resources_total: usize,
    pub homekit_bridged_count: usize,
    pub apple_home_native_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DatabaseHealthSummary {
    pub path: String,
    pub journal_mode: String,
    pub integrity: String,
    pub file_size_bytes: u64,
}

impl From<DatabaseDiagnostics> for DatabaseHealthSummary {
    fn from(d: DatabaseDiagnostics) -> Self {
        Self {
            path: d.path,
            journal_mode: d.journal_mode,
            integrity: d.integrity,
            file_size_bytes: d.file_size_bytes,
        }
    }
}
