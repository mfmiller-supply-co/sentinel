use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::id::{IntegrationInstanceId, RelationshipId, ResourceId, SpaceId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    PhysicalDevice,
    Camera,
    Doorbell,
    Sensor,
    Floodlight,
    Chime,
    Switch,
    Thermostat,
    Light,
    LightGroup,
    Appliance,
    Outlet,
    Lock,
    GarageDoor,
    MediaPlayer,
    Vehicle,
    NetworkDevice,
    NetworkInterface,
    VirtualMachine,
    StorageVolume,
    HouseholdService,
    Automation,
    LogicalGroup,
    SoftwareResource,
}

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
pub enum CapabilityKind {
    Switchable,
    Dimmable,
    ColorControl,
    ColorTempControl,
    SceneActivatable,
    ClimateControl,
    AirQualitySensing,
    ApplianceControl,
    Streamable,
    Recordable,
    MotionSensing,
    OccupancySensing,
    TemperatureSensing,
    HumiditySensing,
    LightSensing,
    ContactSensing,
    LeakSensing,
    LockControl,
    CoverControl,
    MediaPlayback,
    VehicleControl,
    Doorbell,
    TwoWayAudio,
    EnergyMonitoring,
    Restartable,
    HealthReporting,
    NetworkConnectivity,
    BatteryMonitoring,
    StorageMonitoring,
    Floodlight,
    Chime,
    MultiLens,
    SoundMachine,
    NetworkGateway,
    GuestWifi,
    ClimateSchedule,
    BarometricPressure,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct Capability {
    pub kind: CapabilityKind,
    pub supported_commands: Vec<String>,
    pub supported_events: Vec<String>,
    #[serde(default)]
    pub constraints: BTreeMap<String, Value>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

impl Capability {
    #[must_use]
    pub fn new(kind: CapabilityKind) -> Self {
        Self {
            kind,
            supported_commands: Vec::new(),
            supported_events: Vec::new(),
            constraints: BTreeMap::new(),
            metadata: BTreeMap::new(),
        }
    }

    #[must_use]
    pub fn with_commands(mut self, commands: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.supported_commands = commands.into_iter().map(Into::into).collect();
        self
    }

    #[must_use]
    pub fn with_events(mut self, events: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.supported_events = events.into_iter().map(Into::into).collect();
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ResourceHealth {
    Healthy,
    Degraded,
    Unreachable,
    Unknown,
}

/// How this resource relates to Apple Home, reinforcing Sentinel's positioning:
/// prefer native Apple Home / Matter integrations and only bridge what lacks native support.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AppleHomeMode {
    /// Infrastructure or service resource that does not map to an Apple Home accessory.
    NotApplicable,
    /// Device already speaks native HomeKit or Matter directly; Sentinel integrates independently without proxying.
    NativeDirect,
    /// Published to Apple Home via Sentinel's native Rust HomeKit bridge.
    BridgedBySentinel,
    /// Eligible for bridging by Sentinel, currently not published.
    EligibleNotPublished,
}

/// Explicit trust lifecycle for every household resource (default-deny).
/// Discovery never implies control authorization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TrustState {
    Discovered,
    Identified,
    Enrolled,
    Authorized,
    Restricted,
    Quarantined,
    Revoked,
}

impl TrustState {
    #[must_use]
    pub fn allows_control(&self) -> bool {
        matches!(self, Self::Authorized | Self::Restricted)
    }

    #[must_use]
    pub fn allows_observation(&self) -> bool {
        !matches!(self, Self::Revoked)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct Resource {
    pub id: ResourceId,
    pub integration_instance_id: IntegrationInstanceId,
    pub external_id: String,
    pub name: String,
    pub kind: ResourceKind,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub firmware_version: Option<String>,
    pub health: ResourceHealth,
    pub trust_state: TrustState,
    pub apple_home_mode: AppleHomeMode,
    pub capabilities: Vec<Capability>,
    pub state: Value,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Resource {
    #[must_use]
    pub fn has_capability(&self, kind: CapabilityKind) -> bool {
        self.capabilities.iter().any(|c| c.kind == kind)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpaceKind {
    Building,
    Floor,
    Room,
    Network,
    LogicalGroup,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct Space {
    pub id: SpaceId,
    pub name: String,
    pub kind: SpaceKind,
    pub parent_id: Option<SpaceId>,
    pub description: Option<String>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RelationshipKind {
    LocatedIn,
    ConnectedTo,
    DependsOn,
    ManagedBy,
    PoweredBy,
    MemberOf,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct Relationship {
    pub id: RelationshipId,
    pub source_id: String,
    pub target_id: String,
    pub kind: RelationshipKind,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
    pub created_at: DateTime<Utc>,
}
