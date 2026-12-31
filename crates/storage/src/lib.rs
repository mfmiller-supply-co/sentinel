pub mod agent_ops_repo;
pub mod ai_repo;
pub mod crypto;
pub mod fts_repo;
pub mod house_repo;
pub mod intelligence_repo;
pub mod launcher_repo;
pub mod policy_repo;
pub mod pool;
pub mod repositories;
pub mod schema;
pub mod stats_repo;
pub mod tv_repo;
pub mod uptime_repo;
pub mod vector_repo;

pub use agent_ops_repo::{
    AiActorPreferenceRecord, AiPendingActionRecord, AiRoutineRecord, AiRoutineStep,
    AiRunbookPatchRevisionRecord, AiScheduledTimerRecord, AiTriageBriefRecord, NewAiPendingAction,
    NewAiRoutine, NewAiRunbookPatchRevision, NewAiScheduledTimer, NewAiTriageBrief,
    RetentionPruneReport,
};
pub use ai_repo::{
    AiChatMessageRecord, AiChatSearchHit, AiChatSessionRecord, AiMemoryModuleRecord,
    AiMemoryRecord, AiModelProfileRecord, ArticleHighlight, ArticleNoteRecord,
    CameraEventCaptionRecord, NewCameraEventCaption, UpsertAiMemory, UpsertAiMemoryModule,
    UpsertAiModelProfile,
};
pub use crypto::{CryptoError, MasterKey, SecretBox, redact_json};
pub use fts_repo::FtsSearchHit;
pub use intelligence_repo::{
    CameraBookmarkRecord, GuestPassRecord, NewCameraBookmarkRecord, NewGuestPassRecord,
};
pub use policy_repo::{
    AccessPolicyRecord, AccessRequestRecord, DeviceEnrollmentRecord, NewAccessPolicyRecord,
    NewAccessRequestRecord, NewDeviceEnrollmentRecord, PolicyConditions, PolicyTimeWindow,
    UpdateAccessPolicyPatch, UpdateDeviceTrustPatch,
};
pub use pool::{
    BackupRestoreDrillResult, Database, DatabaseConfig, DatabaseDiagnostics, StorageError,
    StorageResult,
};
pub use repositories::{
    AdminUserRecord, AuditRecord, HomeKitBridgeRecord, HomeKitPairingRecord,
    HomeKitPublishedAccessory, LinkedDeviceRecord, NewVisionEventMatch, NewVisionSample,
    NewVisionSubject, PushSubscriptionRecord, SessionRecord, Store, TelemetryPointRow,
    TelemetrySeriesQuery, UpdateLinkedDevicePatch, UpsertLinkedDeviceRecord, UserPasskeyRecord,
    VisionEventMatchRecord, VisionSampleRecord, VisionSubjectRecord,
    downsample_and_prune_telemetry_sync, insert_telemetry_batch_sync, query_telemetry_series_sync,
};
pub use stats_repo::{
    ClimateStats, DailyStatPoint, DayHighlight, HourlyRhythmPoint, HouseholdStatsReport,
    LightingStats, NetworkStats, RankedEntity, SecurityStats, WrappedHighlight, WrappedSummary,
};
pub use tv_repo::{
    MAX_TV_AD_FINGERPRINTS, TV_EVENTS_RETENTION_DAYS, TvAdFingerprintRecord,
    TvClassifierModelRecord, TvEventRecord, TvFeedbackSampleRecord, TvNodeRecord,
    TvShowProfileRecord, pack_hashes_blob, unpack_hashes_blob,
};
pub use uptime_repo::{NewUptimeCheck, UptimeCheckRecord, UptimeMonitorRecord, UptimeWindowStats};
pub use vector_repo::{
    AiChatSummaryRecord, AiVectorChunkRecord, UpsertAiVectorChunk, VectorIndexStats,
    cosine_similarity_packed, pack_f32_embedding, unpack_f32_embedding,
};
