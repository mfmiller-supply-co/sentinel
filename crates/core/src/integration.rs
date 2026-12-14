use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::id::IntegrationInstanceId;
use crate::resource::CapabilityKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NativeAppleHomeSupport {
    None,
    Partial,
    Full,
    MatterNative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionLocality {
    FullyLocal,
    LocalPreferredCloudOptional,
    CloudRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationHealthStatus {
    Initializing,
    Healthy,
    Degraded,
    Reconnecting,
    Disconnected,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct NetworkRequirement {
    pub direction: String,
    pub protocol: String,
    pub port: String,
    pub multicast: bool,
    pub target: String,
    pub purpose: String,
}

/// Declarative setup flow descriptor rendered by dynamic schema-driven UI forms.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct SetupFlowDescriptor {
    pub id: String,
    pub title: String,
    pub description: String,
    /// One of: `"form"`, `"lan_discover"`, `"qr_code"`, `"pair_button"`, `"hap_pin"`, `"wifi_migrate"`
    pub flow_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default)]
    pub input_schema: Value,
    #[serde(default)]
    pub ui_schema: Value,
}

/// Self-describing metadata for an integration provider, including Sentinel's
/// Apple Home positioning, network connectivity requirements, and vendor-app disclosures.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct IntegrationDescriptor {
    pub provider_key: String,
    pub display_name: String,
    pub description: String,
    pub config_schema: Value,
    pub supported_capabilities: Vec<CapabilityKind>,
    pub available_commands: Vec<String>,
    pub native_apple_home_compatibility: NativeAppleHomeSupport,
    pub capabilities_exposed_by_sentinel: Vec<String>,
    pub capabilities_published_to_apple_home: Vec<String>,
    pub vendor_app_dependencies: Vec<String>,
    pub execution_locality: ExecutionLocality,
    pub parity_and_limitations: Vec<String>,
    #[serde(default)]
    pub network_requirements: Vec<NetworkRequirement>,
    #[serde(default)]
    pub ui_schema: Value,
    #[serde(default)]
    pub setup_flows: Vec<SetupFlowDescriptor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct IntegrationInstance {
    pub id: IntegrationInstanceId,
    pub provider_key: String,
    pub name: String,
    pub enabled: bool,
    pub status: IntegrationHealthStatus,
    pub last_sync_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub reconnect_attempts: u32,
    pub config_redacted: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// A real device or bridge automatically discovered on the local household network
/// via mDNS/DNS-SD (`_hap._tcp`, `_hue._tcp`, `_shelly._tcp`, etc.) or local UDP broadcast.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DiscoveredNetworkDevice {
    pub id: String,
    pub provider_key: String,
    pub display_name: String,
    pub host: String,
    pub port: u16,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub protocol: String,
    pub mdns_type: Option<String>,
    pub category: String,
    pub setup_flow: String,
    pub setup_hint: String,
    pub already_configured: bool,
    /// For HomeKit (`_hap._tcp`) accessories: `Some(true)` means paired to an existing controller
    /// (`sf=0`); `Some(false)` means ready for direct HAP pairing (`sf=1`).
    pub paired_in_homekit: Option<bool>,
    #[serde(default)]
    pub txt_records: BTreeMap<String, String>,
    pub first_seen_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
}
