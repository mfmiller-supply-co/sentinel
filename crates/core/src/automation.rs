use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::id::{AutomationId, CommandExecutionId, CorrelationId, EventId, ResourceId};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AutomationTrigger {
    Event {
        event_type: String,
        resource_id: Option<ResourceId>,
    },
    StateTransition {
        resource_id: ResourceId,
        field: String,
        from: Option<Value>,
        to: Value,
    },
    Schedule {
        /// Standard cron-like or interval specification (e.g., "every:300s" or "daily:22:00").
        expression: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CompareOp {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AutomationCondition {
    ResourceStateEquals {
        resource_id: ResourceId,
        field: String,
        expected: Value,
    },
    ResourceStateCompare {
        resource_id: ResourceId,
        field: String,
        op: CompareOp,
        value: Value,
    },
    TimeWindow {
        /// 24-hour local HH:MM window start.
        start_hhmm: String,
        /// 24-hour local HH:MM window end.
        end_hhmm: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AutomationAction {
    InvokeCommand {
        command_name: String,
        resource_id: Option<ResourceId>,
        #[serde(default)]
        input: Value,
    },
    Delay {
        duration_ms: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FailurePolicy {
    Stop,
    Continue,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ExecutionPolicy {
    pub max_concurrency: u32,
    pub cooldown_seconds: u64,
    pub debounce_seconds: u64,
    pub max_chain_depth: u32,
    pub on_failure: FailurePolicy,
}

impl Default for ExecutionPolicy {
    fn default() -> Self {
        Self {
            max_concurrency: 1,
            cooldown_seconds: 5,
            debounce_seconds: 0,
            max_chain_depth: 4,
            on_failure: FailurePolicy::Stop,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AutomationDefinition {
    pub id: AutomationId,
    pub name: String,
    pub description: Option<String>,
    pub enabled: bool,
    pub triggers: Vec<AutomationTrigger>,
    pub conditions: Vec<AutomationCondition>,
    pub actions: Vec<AutomationAction>,
    pub policy: ExecutionPolicy,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationRunStatus {
    Running,
    Succeeded,
    Skipped,
    Failed,
    DryRun,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: AutomationId,
    pub automation_name: String,
    pub trigger_event_id: Option<EventId>,
    pub correlation_id: CorrelationId,
    pub status: AutomationRunStatus,
    pub invoked_commands: Vec<CommandExecutionId>,
    pub summary: String,
    pub started_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DryRunIssue {
    pub severity: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DryRunResult {
    pub valid: bool,
    pub would_execute: bool,
    pub planned_actions: Vec<String>,
    pub issues: Vec<DryRunIssue>,
}
