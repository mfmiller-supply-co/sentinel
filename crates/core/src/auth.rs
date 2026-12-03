use std::collections::BTreeSet;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::id::{ActorId, TokenId};

#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum PermissionScope {
    /// Read resources, state, relationships, health, history, and diagnostics.
    Observe,
    /// Execute standard reversible controls (lights, switches, floodlights, chimes).
    Control,
    /// Access camera snapshots/streams and invoke security-related commands.
    Security,
    /// Manage integrations, automations, HomeKit pairing, tokens, and system config.
    Admin,
}

impl PermissionScope {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Observe => "observe",
            Self::Control => "control",
            Self::Security => "security",
            Self::Admin => "admin",
        }
    }

    #[must_use]
    pub fn all() -> BTreeSet<Self> {
        [Self::Observe, Self::Control, Self::Security, Self::Admin]
            .into_iter()
            .collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TransportKind {
    Dashboard,
    HttpApi,
    Cli,
    McpStdio,
    McpHttp,
    HomeKit,
    Automation,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ActorContext {
    pub actor_id: ActorId,
    pub label: String,
    pub transport: TransportKind,
    pub scopes: BTreeSet<PermissionScope>,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub client_ip: Option<String>,
}

impl ActorContext {
    #[must_use]
    pub fn has_scope(&self, required: PermissionScope) -> bool {
        self.scopes.contains(&PermissionScope::Admin) || self.scopes.contains(&required)
    }

    #[must_use]
    pub fn system(label: impl Into<String>) -> Self {
        Self {
            actor_id: ActorId::new(),
            label: label.into(),
            transport: TransportKind::System,
            scopes: PermissionScope::all(),
            role_id: None,
            device_id: None,
            client_ip: None,
        }
    }

    #[must_use]
    pub fn homekit_bridge() -> Self {
        Self {
            actor_id: ActorId::new(),
            label: "Apple HomeKit Bridge".to_string(),
            transport: TransportKind::HomeKit,
            scopes: [
                PermissionScope::Observe,
                PermissionScope::Control,
                PermissionScope::Security,
            ]
            .into_iter()
            .collect(),
            role_id: None,
            device_id: None,
            client_ip: None,
        }
    }

    #[must_use]
    pub fn automation_engine(automation_name: &str) -> Self {
        Self {
            actor_id: ActorId::new(),
            label: format!("automation:{automation_name}"),
            transport: TransportKind::Automation,
            scopes: [
                PermissionScope::Observe,
                PermissionScope::Control,
                PermissionScope::Security,
            ]
            .into_iter()
            .collect(),
            role_id: None,
            device_id: None,
            client_ip: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AccessTokenSummary {
    pub id: TokenId,
    pub name: String,
    pub prefix: String,
    pub agent_type: String,
    pub scopes: Vec<PermissionScope>,
    pub revoked: bool,
    pub last_used_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

pub const ALL_ROLE_SECTIONS: &[&str] = &[
    "home",
    "cameras",
    "doorbell_messages",
    "climate",
    "lights",
    "appliances",
    "automations",
    "house",
    "network",
    "homekit",
    "system",
    "themes",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RoleDefinition {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub scopes: Vec<PermissionScope>,
    pub allowed_sections: Vec<String>,
    pub is_system: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl RoleDefinition {
    #[must_use]
    pub fn has_scope(&self, scope: PermissionScope) -> bool {
        self.scopes.contains(&PermissionScope::Admin) || self.scopes.contains(&scope)
    }

    #[must_use]
    pub fn scope_set(&self) -> BTreeSet<PermissionScope> {
        self.scopes.iter().copied().collect()
    }
}
