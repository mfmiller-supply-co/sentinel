pub mod ai_context;
pub mod auth;
pub mod automation;
pub mod command;
pub mod error;
pub mod event;
pub mod house;
pub mod id;
pub mod integration;
pub mod launcher;
pub mod media;
pub mod resource;
pub mod runtime;
pub mod telemetry;

pub use ai_context::{AppContextEntity, AppContextEntityKind, AppContextPayload};
pub use auth::{
    ALL_ROLE_SECTIONS, AccessTokenSummary, ActorContext, PermissionScope, RoleDefinition,
    TransportKind,
};
pub use automation::{
    AutomationAction, AutomationCondition, AutomationDefinition, AutomationRun,
    AutomationRunStatus, AutomationTrigger, CompareOp, DryRunIssue, DryRunResult, ExecutionPolicy,
    FailurePolicy,
};
pub use command::{CommandDescriptor, CommandExecution, CommandRequest, CommandStatus};
pub use error::{DomainError, DomainResult};
pub use event::{DetectionKind, DomainEvent, EventSeverity};
pub use house::{
    HouseAsset, HouseAssetAttachmentLink, HouseAssetDetail, HouseAssetSpecification,
    HouseAttachment, HouseAttachmentCandidate, HouseCircuit, HouseDocument, HouseDocumentPageHit,
    HouseFieldConflict, HouseImportRunSummary, HouseLocation, HouseMaintenanceEntry,
    HouseMaintenanceTask, HouseObservation, HouseOverview, HouseRelationship, HouseSearchResult,
    HouseStorageRoot, HouseSystem, HouseSystemSummary, HouseVerificationQuestion,
};
pub use id::{
    ActorId, AutomationId, CommandExecutionId, CorrelationId, EventId, IntegrationInstanceId,
    RelationshipId, ResourceId, SpaceId, TokenId,
};
pub use integration::{
    DiscoveredNetworkDevice, ExecutionLocality, IntegrationDescriptor, IntegrationHealthStatus,
    IntegrationInstance, NativeAppleHomeSupport, NetworkRequirement, SetupFlowDescriptor,
};
pub use launcher::{
    AppHealthConfig, AppHealthHistoryPoint, AppHealthState, AppHealthStatus, AppOpenMode,
    CachedAssetRecord, CustomThemeRecord, FeedArticle, FeedSubscription, HealthCheckKind, IconRef,
    LauncherApp, LauncherDiscoverySuggestion, SentinelConfigBundle, WidgetInstance, Workspace,
    WorkspaceSection,
};
pub use media::{
    CameraClipExport, CameraTimelineEvent, DetectedObjectBox, StreamEndpoint, StreamSource,
};
pub use resource::{
    AppleHomeMode, Capability, CapabilityKind, Relationship, RelationshipKind, Resource,
    ResourceHealth, ResourceKind, Space, SpaceKind, TrustState,
};
pub use runtime::{
    AutomationStatsSummary, LatencyDistribution, LinkedDeviceSummary, LiveResourceState,
    ResourceFreshnessSummary, RuntimeErrorEntry, RuntimeIntrospection, StateFreshness,
    SubscriptionFilter, SupervisedTaskInfo, TaskLifecycleState, WsClientMessage, WsServerMessage,
};
pub use telemetry::{
    MetricValue, NormalizedLanClient, TelemetrySample, canonicalize_metric_name, metrics,
};
