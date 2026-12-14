use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::command::{CommandExecution, CommandRequest};
use crate::event::DomainEvent;
use crate::id::{
    ActorId, CommandExecutionId, CorrelationId, IntegrationInstanceId, ResourceId, SpaceId,
};
use crate::integration::IntegrationHealthStatus;
use crate::resource::{CapabilityKind, ResourceHealth};
use crate::telemetry::TelemetrySample;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum StateFreshness {
    Fresh,
    Stale,
    Unknown,
    Offline,
}

/// Authoritative in-memory state representation distinguishing desired intent,
/// observed physical state, pending commands, and observation freshness.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct LiveResourceState {
    pub resource_id: ResourceId,
    pub integration_instance_id: IntegrationInstanceId,
    pub observed_state: Value,
    pub desired_state: Option<Value>,
    pub pending_commands: Vec<CommandExecutionId>,
    pub availability: ResourceHealth,
    pub freshness: StateFreshness,
    pub state_version: u64,
    pub last_observed_at: Option<DateTime<Utc>>,
    pub last_confirmed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskLifecycleState {
    Starting,
    Running,
    Degraded,
    Restarting,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct SupervisedTaskInfo {
    pub name: String,
    pub kind: String,
    pub state: TaskLifecycleState,
    pub restart_count: u32,
    pub dependencies: Vec<String>,
    pub last_error: Option<String>,
    pub started_at: DateTime<Utc>,
    pub last_transition_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct LatencyDistribution {
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub sample_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct ResourceFreshnessSummary {
    pub fresh: usize,
    pub stale: usize,
    pub unknown: usize,
    pub offline: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AutomationStatsSummary {
    pub total_defined: usize,
    pub enabled: usize,
    pub recent_succeeded: usize,
    pub recent_failed: usize,
    pub recent_skipped: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RuntimeErrorEntry {
    pub timestamp: DateTime<Utc>,
    pub source: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RuntimeIntrospection {
    pub schema_version: u32,
    pub version: String,
    pub uptime_seconds: u64,
    pub current_sequence: u64,
    pub active_ws_connections: usize,
    pub active_subscriptions: usize,
    pub event_throughput_total: u64,
    pub command_throughput_total: u64,
    pub dropped_messages_total: u64,
    pub outbound_queue_depth: usize,
    pub command_latency: LatencyDistribution,
    pub memory_rss_bytes: u64,
    pub supervised_tasks: Vec<SupervisedTaskInfo>,
    pub resource_freshness: ResourceFreshnessSummary,
    pub automation_stats: AutomationStatsSummary,
    pub recent_errors: Vec<RuntimeErrorEntry>,
}

/// Selective subscription filter so clients never receive unrelated household noise.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct SubscriptionFilter {
    #[serde(default)]
    pub resource_ids: Vec<ResourceId>,
    #[serde(default)]
    pub capabilities: Vec<CapabilityKind>,
    #[serde(default)]
    pub integration_ids: Vec<IntegrationInstanceId>,
    #[serde(default)]
    pub event_types: Vec<String>,
    #[serde(default)]
    pub space_ids: Vec<SpaceId>,
    #[serde(default)]
    pub include_runtime_health: bool,
    #[serde(default = "default_true")]
    pub include_command_progress: bool,
    #[serde(default)]
    pub include_automations: bool,
}

fn default_true() -> bool {
    true
}

/// Versioned bidirectional WebSocket protocol: Client -> Sentinel Runtime.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsClientMessage {
    Ping {
        ts: i64,
    },
    Subscribe {
        subscription_id: String,
        #[serde(default)]
        filter: SubscriptionFilter,
        last_sequence: Option<u64>,
    },
    Unsubscribe {
        subscription_id: String,
    },
    ExecuteCommand {
        request_id: String,
        command: CommandRequest,
    },
    CancelCommand {
        request_id: String,
        execution_id: CommandExecutionId,
    },
    RequestSnapshot {
        request_id: String,
        #[serde(default)]
        resource_ids: Vec<ResourceId>,
    },
    RequestRuntimeIntrospection {
        request_id: String,
    },
    DevicePresence {
        device_id: String,
        device_name: String,
        device_kind: String,
        #[serde(default)]
        platform: Option<String>,
        #[serde(default)]
        browser: Option<String>,
        #[serde(default)]
        is_pwa: bool,
        #[serde(default)]
        current_route: String,
        #[serde(default)]
        visibility: String,
        #[serde(default)]
        kiosk_mode: bool,
    },
}

fn default_trust_status() -> String {
    "approved".to_string()
}

/// Summary of a user's linked client device (iPhone, iPad, Mac, browser) combining
/// durable profile metadata with live WebSocket presence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct LinkedDeviceSummary {
    pub id: String,
    pub user_id: ActorId,
    pub user_label: String,
    pub device_name: String,
    pub device_kind: String,
    pub platform: Option<String>,
    pub browser: Option<String>,
    pub is_pwa: bool,
    pub last_ip: Option<String>,
    pub push_muted: bool,
    pub default_route: Option<String>,
    pub room_context: Option<String>,
    #[serde(default)]
    pub wall_config: serde_json::Value,
    #[serde(default = "default_trust_status")]
    pub trust_status: String,
    #[serde(default)]
    pub trust_expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub lan_only: bool,
    pub online: bool,
    pub visibility: Option<String>,
    pub current_route: Option<String>,
    pub kiosk_mode: bool,
    pub active_connections: usize,
    pub connected_at: Option<DateTime<Utc>>,
    pub last_seen_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

/// Versioned bidirectional WebSocket protocol: Sentinel Runtime -> Client.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsServerMessage {
    Hello {
        protocol_version: u32,
        server_version: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        build_sha: Option<String>,
        current_sequence: u64,
        actor_label: String,
        timestamp: DateTime<Utc>,
    },
    Pong {
        ts: i64,
        server_ts: i64,
    },
    Subscribed {
        subscription_id: String,
        current_sequence: u64,
        replayed_count: usize,
        reconciliation_required: bool,
    },
    Unsubscribed {
        subscription_id: String,
    },
    Snapshot {
        request_id: Option<String>,
        current_sequence: u64,
        live_states: Vec<LiveResourceState>,
        timestamp: DateTime<Utc>,
    },
    StateUpdate {
        sequence: u64,
        resource_id: ResourceId,
        live_state: LiveResourceState,
        correlation_id: Option<CorrelationId>,
        timestamp: DateTime<Utc>,
    },
    Event {
        sequence: u64,
        event: DomainEvent,
    },
    CommandProgress {
        sequence: u64,
        request_id: Option<String>,
        execution: CommandExecution,
        timestamp: DateTime<Utc>,
    },
    IntegrationLifecycle {
        sequence: u64,
        integration_id: IntegrationInstanceId,
        status: IntegrationHealthStatus,
        reconnect_attempts: u32,
        last_error: Option<String>,
        timestamp: DateTime<Utc>,
    },
    RuntimeHealth {
        sequence: u64,
        request_id: Option<String>,
        introspection: RuntimeIntrospection,
        timestamp: DateTime<Utc>,
    },
    DeviceCommand {
        target_device_id: String,
        action: String,
        payload: Value,
        from_device_name: Option<String>,
        timestamp: DateTime<Utc>,
    },
    TelemetrySample {
        sample: TelemetrySample,
    },
    Error {
        request_id: Option<String>,
        code: String,
        message: String,
        confirmation_token: Option<String>,
        reason: Option<String>,
        timestamp: DateTime<Utc>,
    },
}
