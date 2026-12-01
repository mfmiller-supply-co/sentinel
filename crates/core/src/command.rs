use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::auth::{PermissionScope, TransportKind};
use crate::id::{ActorId, CommandExecutionId, CorrelationId, ResourceId};
use crate::resource::CapabilityKind;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CommandDescriptor {
    pub name: String,
    pub title: String,
    pub description: String,
    pub required_scope: PermissionScope,
    pub required_capability: Option<CapabilityKind>,
    pub input_schema: Value,
    pub output_schema: Value,
    pub requires_confirmation: bool,
    pub idempotent: bool,
    pub default_timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CommandRequest {
    pub command_name: String,
    pub resource_id: Option<ResourceId>,
    #[serde(default)]
    pub input: Value,
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub correlation_id: CorrelationId,
    pub deadline_ms: Option<u64>,
    pub confirmation_token: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CommandStatus {
    Accepted,
    Queued,
    Executing,
    AwaitingConfirmation,
    Succeeded,
    Confirmed,
    Failed,
    Cancelled,
    TimedOut,
    ConfirmationRequired,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CommandExecution {
    pub id: CommandExecutionId,
    pub command_name: String,
    pub resource_id: Option<ResourceId>,
    pub actor_id: ActorId,
    pub actor_label: String,
    pub transport: TransportKind,
    pub correlation_id: CorrelationId,
    pub idempotency_key: Option<String>,
    pub status: CommandStatus,
    pub input_redacted: Value,
    pub output: Option<Value>,
    pub error_message: Option<String>,
    pub created_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}
