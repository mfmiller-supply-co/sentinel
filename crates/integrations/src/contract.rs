use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, IntegrationDescriptor, IntegrationInstanceId, ResourceHealth,
    ResourceKind,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamEndpoint {
    pub rtsp_url: String,
    pub codec_video: String,
    pub codec_audio: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedObjectBox {
    pub object_type: String,
    /// Normalized horizontal center in [0.0, 1.0] (left -> right)
    pub u: f32,
    /// Normalized bottom edge in [0.0, 1.0] (top -> bottom, i.e., feet / tires on ground)
    pub v_bottom: f32,
    /// Normalized width in [0.0, 1.0]
    pub w: f32,
    /// Normalized height in [0.0, 1.0]
    pub h: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraTimelineEvent {
    pub id: String,
    pub event_type: String,
    pub start_ms: i64,
    pub end_ms: Option<i64>,
    pub score: Option<u32>,
    pub smart_detect_types: Vec<String>,
    pub has_thumbnail: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub detected_boxes: Vec<DetectedObjectBox>,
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

    async fn fetch_snapshot(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "snapshots not supported by provider".to_string(),
        ))
    }

    async fn fetch_package_snapshot(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "package camera snapshots not supported by provider".to_string(),
        ))
    }

    async fn provision_stream(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
    ) -> IntegrationResult<StreamEndpoint> {
        Err(IntegrationError::UnsupportedCommand(
            "video streaming not supported by provider".to_string(),
        ))
    }

    async fn provision_package_stream(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
    ) -> IntegrationResult<StreamEndpoint> {
        Err(IntegrationError::UnsupportedCommand(
            "package camera streaming not supported by provider".to_string(),
        ))
    }

    async fn list_camera_timeline(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
        _start_ms: i64,
        _end_ms: i64,
    ) -> IntegrationResult<Vec<CameraTimelineEvent>> {
        Err(IntegrationError::UnsupportedCommand(
            "recorded timeline not supported by provider".to_string(),
        ))
    }

    async fn fetch_snapshot_at(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
        _ts_ms: i64,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "historical timeline snapshots not supported by provider".to_string(),
        ))
    }

    async fn fetch_event_thumbnail(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _event_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "event thumbnails not supported by provider".to_string(),
        ))
    }

    async fn export_camera_clip(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
        _start_ms: i64,
        _end_ms: i64,
    ) -> IntegrationResult<Vec<u8>> {
        Err(IntegrationError::UnsupportedCommand(
            "recorded clip export not supported by provider".to_string(),
        ))
    }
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
}
