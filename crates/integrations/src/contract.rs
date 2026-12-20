use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub use sentinel_core::{
    AppleHomeMode, CameraClipExport, CameraTimelineEvent, Capability, DetectedObjectBox,
    IntegrationDescriptor, IntegrationInstanceId, MetricValue, NormalizedLanClient, Resource,
    ResourceHealth, ResourceKind, StreamEndpoint, StreamSource, TelemetrySample,
    canonicalize_metric_name, metrics,
};

#[derive(Debug, Error)]
pub enum IntegrationError {
    #[error("invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("authentication failed: {0}")]
    AuthFailed(String),
    #[error("connection failed: {0}")]
    ConnectionFailed(String),
    #[error("command not supported: {0}")]
    UnsupportedCommand(String),
    #[error("upstream error: {0}")]
    Upstream(String),
}

pub type IntegrationResult<T> = Result<T, IntegrationError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredResource {
    pub external_id: String,
    pub name: String,
    pub kind: ResourceKind,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub firmware_version: Option<String>,
    pub health: ResourceHealth,
    pub default_apple_home_mode: AppleHomeMode,
    pub capabilities: Vec<Capability>,
    pub state: Value,
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderEvent {
    pub external_resource_id: Option<String>,
    pub event_type: String,
    pub state_patch: Option<Value>,
    pub health: Option<ResourceHealth>,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderCommandResult {
    pub confirmed: bool,
    pub state_patch: Option<Value>,
    pub output: Value,
}

/// Optional Media Lane capability implemented by camera and NVR providers.
#[async_trait]
pub trait CameraMediaProvider: Send + Sync {
    async fn fetch_snapshot(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_id: &str,
        lens_id: &str,
    ) -> IntegrationResult<Vec<u8>>;

    async fn provision_stream(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_id: &str,
        lens_id: &str,
        quality: &str,
    ) -> IntegrationResult<StreamEndpoint>;

    async fn list_camera_timeline(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_id: &str,
        _start: DateTime<Utc>,
        _end: DateTime<Utc>,
    ) -> IntegrationResult<Vec<CameraTimelineEvent>> {
        Err(IntegrationError::UnsupportedCommand(
            "recorded timeline not supported by provider".to_string(),
        ))
    }

    async fn fetch_snapshot_at(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_id: &str,
        _lens_id: &str,
        _ts: DateTime<Utc>,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "historical timeline snapshots not supported by provider".to_string(),
        ))
    }

    async fn fetch_event_thumbnail(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_id: &str,
        _thumbnail_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "event thumbnails not supported by provider".to_string(),
        ))
    }

    async fn export_camera_clip(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_id: &str,
        _start: DateTime<Utc>,
        _end: DateTime<Utc>,
    ) -> IntegrationResult<CameraClipExport> {
        Err(IntegrationError::UnsupportedCommand(
            "recorded clip export not supported by provider".to_string(),
        ))
    }
}

#[async_trait]
pub trait IntegrationProvider: Send + Sync {
    fn descriptor(&self) -> IntegrationDescriptor;

    fn validate_config(&self, config: &Value) -> IntegrationResult<()>;

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>>;

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()>;

    async fn execute_command(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult>;

    /// Returns `Some(self)` when this provider exposes camera media operations on the Media Lane.
    fn as_media_provider(&self) -> Option<&dyn CameraMediaProvider> {
        None
    }

    /// Attaches the runtime Telemetry Bus sink so providers can emit `TelemetrySample`s directly.
    fn attach_telemetry_sink(&self, _tx: mpsc::Sender<TelemetrySample>) {}

    /// Hook executed during discovery sync so a provider can enrich/merge discovered resources
    /// (e.g., attaching LAN client IPs/VLANs or reconciling groups) and return `external_id`s
    /// of stale resources that should be pruned.
    fn reconcile_discovery(
        &self,
        _existing: &[Resource],
        _lan_clients: &[NormalizedLanClient],
        _discovered: &mut Vec<DiscoveredResource>,
    ) -> Vec<String> {
        Vec::new()
    }

    /// Hook executed before `execute_command` so a provider can enrich command input with
    /// sibling/group/network hints without leaking provider internals into the application layer.
    fn prepare_command_input(
        &self,
        _target: &Resource,
        _instance_resources: &[Resource],
        _lan_clients: &[NormalizedLanClient],
        _command_name: &str,
        _input: &mut Value,
    ) {
    }

    /// Extracts canonical LAN client presence records from discovered resources or cached state.
    fn extract_lan_clients(&self, _resources: &[DiscoveredResource]) -> Vec<NormalizedLanClient> {
        Vec::new()
    }

    /// Receives the latest canonical LAN client snapshot from the Main Bus so LAN-polled
    /// providers (such as cross-VLAN Wi-Fi lights) always have live client IPs without
    /// stalling on stale DHCP/VLAN addresses.
    fn observe_lan_clients(&self, _lan_clients: &[NormalizedLanClient]) {}
}

#[derive(Default, Clone)]
pub struct IntegrationRegistry {
    providers: BTreeMap<String, Arc<dyn IntegrationProvider>>,
}

impl IntegrationRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&mut self, provider: Arc<dyn IntegrationProvider>) {
        let key = provider.descriptor().provider_key;
        self.providers.insert(key, provider);
    }

    #[must_use]
    pub fn get(&self, provider_key: &str) -> Option<Arc<dyn IntegrationProvider>> {
        self.providers.get(provider_key).cloned()
    }

    #[must_use]
    pub fn descriptors(&self) -> Vec<IntegrationDescriptor> {
        self.providers.values().map(|p| p.descriptor()).collect()
    }

    /// Fans out the latest canonical LAN client snapshot to all registered providers.
    pub fn broadcast_lan_clients(&self, lan_clients: &[NormalizedLanClient]) {
        for provider in self.providers.values() {
            provider.observe_lan_clients(lan_clients);
        }
    }

    #[must_use]
    pub fn providers(&self) -> Vec<Arc<dyn IntegrationProvider>> {
        self.providers.values().cloned().collect()
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.providers.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.providers.is_empty()
    }
}
