pub mod agent_ops;
pub mod ai_agent;
pub mod ai_guardrails;
pub mod ai_memory;
pub mod ai_memory_modules;
pub mod ai_tools_ext;
pub mod ai_uploads;
pub mod ai_vector;
pub mod demo_seed;
pub mod devices_service;
pub mod homelab_pulse;
pub mod house_api;
pub mod house_files;
pub mod infra_ops;
pub mod launcher_api;
pub mod launcher_services;
pub mod lighting_engine;
pub mod memory_bank_client;
pub mod nas_backup;
pub mod policy_engine;
pub mod pwa_service;
pub mod runbook;
pub mod runtime_state;
pub mod schema_validate;
pub mod service;
pub mod telemetry_obs;
pub mod tv;
pub mod uptime;
pub mod vision_recognition;
pub mod watchdog;

pub use agent_ops::{
    ActorPersonaResponse, ConversationalBriefingConfig, DenyPendingActionRequest,
    LokiVolumeAnomaliesResult, LokiVolumeStreamAnomaly, PromptShortcut, RoutineSuggestion,
    RunbookPatchEdit, TimelineEventItem, TimelineSynthesisResult, UnifiedDiffSummary,
    UpdateActorPersonaRequest, UpdateTriageBriefStatusRequest,
};
pub use ai_agent::{
    AI_CONFIG_PREF_KEY, AgentChatTurnResponse, AiConfigView, AiProviderTestResult,
    AudioTranscriptionResult, CompileNaturalLanguageAutomationRequest, CompiledAutomationResponse,
    DailyBriefAiNarrative, ExecuteAgentActionRequest, ProactiveInsight, ProactiveInsightAction,
    ProactiveInsightCounts, ProactiveInsightsResponse, UpdateAiConfigRequest,
    strip_markdown_for_speech,
};
pub use ai_guardrails::{
    GroundingAuditReport, ToolExecutionTier, ToolRiskClass, TurnExecutionGuard, tool_execution_tier,
};
pub use ai_memory::{
    AgentStreamEvent, AiModelProfileView, MemoryBankCitation, SaveAiMemoryRequest,
    SaveAiModelProfileRequest,
};
pub use ai_memory_modules::{
    ImportMarkdownModuleRequest, LoadedModuleBadge, ResolvedMemoryModules, SaveMemoryModuleRequest,
};
pub use ai_uploads::ChatUploadMeta;
pub use ai_vector::{
    AiUsageSnapshot, SystemPromptPreviewResponse, SystemPromptSectionPreview, VectorReindexReport,
    VectorSearchHit,
};
pub use memory_bank_client::{MemoryBankService, SentinelPointerResolver};

pub use lighting_engine::{
    ADAPTIVE_LIGHTING_PREF_KEY, AdaptiveLightingConfig, AdaptiveLightingStatus, AdaptivePassReport,
    CircadianPoint, CircadianTarget, UNIFIED_SCENES_PREF_KEY, UnifiedScene, UnifiedSceneAction,
    UnifiedSceneActivationReport, clear_adaptive_manual_override, compute_24h_curve,
    compute_circadian_target, mark_adaptive_manual_override,
};

pub use demo_seed::{
    DEMO_DISPLAY_NAME, DEMO_USERNAME, DemoSeedReport, install_stwin_bundle_into_data_dir,
    resolve_demo_cameras_dir, resolve_demo_stwin_dir,
};
pub use devices_service::{
    DevicePresenceInput, SendDeviceCommandRequest, SendDeviceCommandResponse,
    UpdateLinkedDeviceRequest, hash_session_token,
};

pub use homelab_pulse::{
    HOMELAB_PULSE_PREF_KEY, HomelabPulseConfig, HomelabPulseResponse, NutUpsReadingView,
    NutUpsTarget, PoeSwitchPortView, PowerCyclePoeRequest, PowerCyclePoeResponse, ProxmoxPulseView,
    UptimeKumaProbeView, UptimeKumaPulseView,
};
pub use house_api::{
    CompleteMaintenanceTaskInput, CompleteMaintenanceTaskResult, CreateHouseCircuitInput,
    CreateMaintenanceEntryInput, ImportManualUrlInput, RecordObservationInput,
    ResolveAttachmentInput, ResolveQuestionInput, StageImportPreview, UpdateHouseAssetInput,
    UpdateHouseCircuitInput, UpsertHouseRelationshipInput, UpsertHouseSpecInput,
    UpsertMaintenanceTaskInput, default_house_storage_from_data_dir,
};
pub use house_files::HouseStorageConfig;
pub use infra_ops::{InfraLogQueryResult, LokiLogEntry};
pub use nas_backup::{
    NasBackupConfigView, NasBackupMode, NasBackupRunResult, NasBackupTestResult,
    NasManualsSyncResult, SaveNasBackupRequest,
};
pub use policy_engine::{
    AccessMatrixServiceEntry, AccessMatrixSummary, ActionApprovalRecord, CurrentDeviceTrustStatus,
    EnrollmentPublicInfo, FirewallFlowEntry, ForwardAuthResult, PolicyDecision, PolicyEvalInput,
    PolicyTraceEntry, RedeemEnrollmentResult,
};
pub use pwa_service::{
    FinishPasskeyLoginRequest, FinishPasskeyRegisterRequest, PasskeyChallengeResponse,
    PasskeySummary, PushDispatchReport, PushNotificationAction, PushNotificationPayload,
    PushSubscriptionSummary, StartPasskeyLoginRequest, SubscribePushRequest,
    VapidPublicKeyResponse,
};
pub use runbook::{
    DEFAULT_RUNBOOK_DIR, RunbookCategoryGroup, RunbookHeading, RunbookListResponse,
    RunbookPageDetail, RunbookPageSummary, RunbookUploadItem, RunbookUploadResponse,
    RunbookUploadedAsset, UpsertRunbookPageRequest, resolve_default_runbook_dir,
};
pub use runtime_state::{
    AggregatedLiveDevice, ArchitectureBusLane, ArchitectureConsumerNode, ArchitectureEdge,
    ArchitectureMetricSummary, ArchitectureProviderNode, ArchitectureTopology, LiveDeviceSession,
    RuntimeHub, RuntimeSignal, TargetedDeviceCommand,
};
pub use schema_validate::validate_json_schema;
pub use sentinel_integrations::{
    CameraClipExport, CameraTimelineEvent, DiscoveredGoveeLight, DiscoveredLifxBulb,
    LocalWeatherStationReading, ParsedMatterQr, PersistedLocalStation, RadarFieldPoint,
    RadarFieldResponse, RadarFrame, StreamEndpoint, StreamSource, WeatherAirQuality,
    WeatherAlertItem, WeatherCurrentConditions, WeatherDailyPoint, WeatherForecastResponse,
    WeatherHourlyPoint, WeatherMinutelyPoint, WeatherProvider, WeatherRadarMetaResponse,
    parse_matter_qr_payload,
};
pub use sentinel_storage::{TelemetryPointRow, TelemetrySeriesQuery};
pub use service::{
    AppService, AuthSessionInfo, CreatedToken, DatabaseHealthSummary, EventBus,
    HouseholdMemberSummary, RoleSummary, SaveHouseholdMemberRequest, SaveRoleRequest,
    SecurityPosture, SystemDiagnostics, UpdateResourceAssignmentRequest, UpdateUserProfileRequest,
    UserAccountSummary, extract_resource_telemetry_samples,
};
pub use telemetry_obs::{
    AccessPointTelemetry, GrafanaDashboardLinks, HostTelemetrySummary, NetworkTelemetrySummary,
    OBSERVABILITY_PREF_KEY, PoePortTelemetry, PrometheusTargetView, ScraperHealthSummary,
    TelemetryObsConfig, TelemetryOverviewResponse, TimeSeriesSample, UpsTelemetrySummary,
    WifiBandTelemetry,
};
pub use tv::{
    GolfLeaderboardView, GolfPlayerRow, LeagueTickerItem, SaveTvShowProfileRequest,
    SportsFeedEngine, SportsGameView, TvCameraMotionCard, TvCanvasPayload, TvCanvasWeatherSummary,
    TvOrchestrator, TvRoomSummary, TvSignalWeightView, TvSwitchActivityItem, TvTrainingSummary,
    parse_espn_golf_leaderboard, parse_espn_team_scoreboard, resolve_program_and_profile,
};
pub use uptime::{
    CreateUptimeMonitorRequest, CreateUptimeMonitorResponse, PublicStatusGroup, PublicStatusItem,
    PublicStatusResponse, PublicStatusTick, PushHeartbeatResult, RotatePushTokenResponse,
    UPTIME_ALERTS_PREF_KEY, UpdateUptimeMonitorRequest, UptimeAlertsConfig, UptimeGroupSummary,
    UptimeMonitorView, UptimeSummaryResponse, UptimeTickView, generate_push_token, hash_push_token,
};
pub use vision_recognition::{
    BUILTIN_EMBEDDER_ID, DEFAULT_VISION_SIDECAR_URL, NormalizedCropBox, SaveVisionSubjectRequest,
    TagVisionEventRequest, VisionEventMatchView, VisionRecognitionOutcome, VisionReindexReport,
    VisionSampleView, VisionStatusResponse, VisionSubjectView,
};
pub use watchdog::{
    BACKUP_RESTORE_DRILL_PREF_KEY, BackupRestoreDrillReport, WatchdogCheck,
    WatchdogHealActionResult, WatchdogHealRequest, WatchdogHealResponse, WatchdogStatusResponse,
};
