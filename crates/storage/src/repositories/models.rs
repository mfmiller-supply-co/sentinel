use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use sentinel_core::{ActorId, CorrelationId, ResourceId, TransportKind};

use super::parse_dt;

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
pub(super) struct LinkedDeviceDbRow {
    pub(super) id: String,
    pub(super) user_id: String,
    pub(super) device_name: String,
    pub(super) device_kind: String,
    pub(super) platform: Option<String>,
    pub(super) browser: Option<String>,
    pub(super) is_pwa: i32,
    pub(super) user_agent: Option<String>,
    pub(super) last_ip: Option<String>,
    pub(super) session_token_hash: Option<String>,
    pub(super) push_muted: i32,
    pub(super) default_route: Option<String>,
    pub(super) revoked: i32,
    pub(super) last_seen_at: String,
    pub(super) created_at: String,
    pub(super) updated_at: String,
    pub(super) room_context: Option<String>,
    pub(super) wall_config_json: String,
    pub(super) trust_status: String,
    pub(super) trust_expires_at: Option<String>,
    pub(super) lan_only: i32,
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
