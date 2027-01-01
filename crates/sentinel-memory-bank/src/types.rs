//! Domain types, DTOs, pointer resolver trait, and error definitions for `sentinel-memory-bank`.

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use async_trait::async_trait;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use utoipa::ToSchema;

/// Result alias for operations in `sentinel-memory-bank`.
pub type MemoryBankResult<T> = Result<T, MemoryBankError>;

/// Errors returned by the Living Memory Bank engine and sidecar.
#[derive(Debug, Error)]
pub enum MemoryBankError {
    /// Filesystem I/O failure.
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    /// SQLite connection pool or initialization failure.
    #[error("database pool error: {0}")]
    Database(String),
    /// Diesel query execution failure.
    #[error("diesel query error: {0}")]
    Diesel(#[from] diesel::result::Error),
    /// YAML frontmatter parsing or serialization failure.
    #[error("yaml frontmatter error: {0}")]
    Yaml(#[from] serde_yaml_ng::Error),
    /// JSON serialization failure.
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    /// Path traversal, invalid slug, or vault boundary violation.
    #[error("invalid vault path or slug: {0}")]
    InvalidPath(String),
    /// Caller supplied invalid request parameters.
    #[error("invalid input: {0}")]
    InvalidInput(String),
    /// Requested memory note or resource does not exist.
    #[error("memory note not found: {0}")]
    NotFound(String),
    /// Caller scope is not permitted to access or mutate the target note.
    #[error("forbidden for caller scope: {0}")]
    Forbidden(String),
    /// External HTTP embedder/LLM client error.
    #[error("http client error: {0}")]
    Http(String),
    /// Blocking Tokio task panicked or was cancelled.
    #[error("blocking task join error: {0}")]
    Join(String),
}

/// Classification of a memory note in the Living Memory Bank.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    /// Durable factual assertion (specs, measurements, schedules).
    #[default]
    Fact,
    /// Named physical or logical entity (device, room, subsystem, person).
    Entity,
    /// Actionable runbook procedure or troubleshooting steps.
    Procedure,
    /// Time-bound incident, conversation episode, or observation log.
    Episode,
    /// Smart pointer linking to a live Sentinel subsystem entity or view.
    Pointer,
}

impl MemoryKind {
    /// Returns the vault subdirectory name for this memory kind.
    #[must_use]
    pub const fn dir_name(self) -> &'static str {
        match self {
            Self::Fact => "facts",
            Self::Entity => "entities",
            Self::Procedure => "procedures",
            Self::Episode => "episodes",
            Self::Pointer => "pointers",
        }
    }

    /// Returns the canonical ID prefix for this memory kind.
    #[must_use]
    pub const fn id_prefix(self) -> &'static str {
        match self {
            Self::Fact => "fact",
            Self::Entity => "entity",
            Self::Procedure => "procedure",
            Self::Episode => "episode",
            Self::Pointer => "pointer",
        }
    }

    /// Returns the canonical snake_case string name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        self.id_prefix()
    }

    /// Infers a memory kind from a relative vault path directory prefix.
    #[must_use]
    pub fn from_rel_path(rel_path: &str) -> Option<Self> {
        let first = rel_path.split('/').next()?;
        match first {
            "facts" => Some(Self::Fact),
            "entities" => Some(Self::Entity),
            "procedures" => Some(Self::Procedure),
            "episodes" => Some(Self::Episode),
            "pointers" => Some(Self::Pointer),
            _ => None,
        }
    }
}

impl fmt::Display for MemoryKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for MemoryKind {
    type Err = MemoryBankError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "fact" | "facts" => Ok(Self::Fact),
            "entity" | "entities" => Ok(Self::Entity),
            "procedure" | "procedures" => Ok(Self::Procedure),
            "episode" | "episodes" => Ok(Self::Episode),
            "pointer" | "pointers" => Ok(Self::Pointer),
            other => Err(MemoryBankError::InvalidInput(format!(
                "unknown memory kind '{other}'"
            ))),
        }
    }
}

/// Lifecycle status of a memory note.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum MemoryStatus {
    /// Active and eligible for Librarian assembly and FTS5 recall.
    #[default]
    Active,
    /// Pinned active note, immune to sleep-cycle decay and archiving.
    Pinned,
    /// Moved to `archive/YYYY-MM/` during sleep-cycle maintenance; excluded from active recall.
    Archived,
    /// Contradicted and replaced by a newer memory note (`superseded_by`).
    Superseded,
}

impl MemoryStatus {
    /// Returns true if this status participates in active retrieval and FTS5 indexing.
    #[must_use]
    pub const fn is_active_for_recall(self) -> bool {
        matches!(self, Self::Active | Self::Pinned)
    }

    /// Returns the canonical snake_case string name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Pinned => "pinned",
            Self::Archived => "archived",
            Self::Superseded => "superseded",
        }
    }
}

impl fmt::Display for MemoryStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for MemoryStatus {
    type Err = MemoryBankError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "active" => Ok(Self::Active),
            "pinned" => Ok(Self::Pinned),
            "archived" => Ok(Self::Archived),
            "superseded" => Ok(Self::Superseded),
            other => Err(MemoryBankError::InvalidInput(format!(
                "unknown memory status '{other}'"
            ))),
        }
    }
}

/// Epistemic provenance and confidence weight tier for a memory note.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum TrustTier {
    /// Explicit human-confirmed or authoritative system-of-record entry (immune to auto-supersede and decay).
    Authoritative,
    /// Confirmed via observation, documentation, or explicit user confirmation.
    Verified,
    /// Directly observed during operation or telemetry inspection.
    #[default]
    Observed,
    /// Automatically distilled by an agent awaiting confirmation.
    AgentDraft,
    /// Unconfirmed heuristic or noisy fragment.
    Unverified,
}

impl TrustTier {
    /// Multiplier applied during Ribosome / Librarian hybrid ranking.
    #[must_use]
    pub const fn weight(self) -> f64 {
        match self {
            Self::Authoritative => 1.25,
            Self::Verified => 1.10,
            Self::Observed => 1.00,
            Self::AgentDraft => 0.85,
            Self::Unverified => 0.70,
        }
    }

    /// Returns the canonical snake_case string name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Authoritative => "authoritative",
            Self::Verified => "verified",
            Self::Observed => "observed",
            Self::AgentDraft => "agent_draft",
            Self::Unverified => "unverified",
        }
    }
}

impl fmt::Display for TrustTier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TrustTier {
    type Err = MemoryBankError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "authoritative" => Ok(Self::Authoritative),
            "verified" => Ok(Self::Verified),
            "observed" => Ok(Self::Observed),
            "agent_draft" => Ok(Self::AgentDraft),
            "unverified" => Ok(Self::Unverified),
            other => Err(MemoryBankError::InvalidInput(format!(
                "unknown trust tier '{other}'"
            ))),
        }
    }
}

/// Typed relationship between two nodes in the Memory Bank knowledge graph.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum EdgeRelation {
    /// Note references an entity, device, or concept.
    #[default]
    Mentions,
    /// Note belongs to a room, subsystem, or parent entity.
    BelongsTo,
    /// User or actor prefers a configuration or behavior.
    Prefers,
    /// Node resolves to or links a smart pointer URI.
    PointsTo,
    /// Nodes repeatedly recalled together during Librarian assembly.
    CoRecalledWith,
    /// Newer note contradicts and replaces an older note.
    Supersedes,
    /// Episode or issue was resolved by a documented procedure/fix.
    FixedBy,
}

impl EdgeRelation {
    /// Returns the canonical snake_case string name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Mentions => "mentions",
            Self::BelongsTo => "belongs_to",
            Self::Prefers => "prefers",
            Self::PointsTo => "points_to",
            Self::CoRecalledWith => "co_recalled_with",
            Self::Supersedes => "supersedes",
            Self::FixedBy => "fixed_by",
        }
    }
}

impl fmt::Display for EdgeRelation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for EdgeRelation {
    type Err = MemoryBankError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "mentions" => Ok(Self::Mentions),
            "belongs_to" => Ok(Self::BelongsTo),
            "prefers" => Ok(Self::Prefers),
            "points_to" => Ok(Self::PointsTo),
            "co_recalled_with" => Ok(Self::CoRecalledWith),
            "supersedes" => Ok(Self::Supersedes),
            "fixed_by" => Ok(Self::FixedBy),
            other => Err(MemoryBankError::InvalidInput(format!(
                "unknown edge relation '{other}'"
            ))),
        }
    }
}

/// Outgoing weighted edge declaration stored in YAML frontmatter `links`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct NoteLink {
    /// Target memory note ID (e.g. `"entity:furnace"`).
    pub target: String,
    /// Semantic edge relation.
    #[serde(default)]
    pub rel: EdgeRelation,
    /// Edge weight (typically `0.1..=5.0`).
    #[serde(default = "default_link_weight")]
    pub weight: f64,
}

const fn default_link_weight() -> f64 {
    1.0
}

/// Full canonical memory note combining YAML frontmatter, Markdown body, and preserved custom keys.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemoryNote {
    /// Stable canonical identifier (e.g. `"fact:furnace-air-filter"`).
    pub id: String,
    /// Relative path inside the vault directory (e.g. `"facts/furnace-air-filter.md"`).
    pub rel_path: String,
    /// Human-readable title.
    pub title: String,
    /// Classification kind.
    pub kind: MemoryKind,
    /// Lifecycle status.
    pub status: MemoryStatus,
    /// Trust/provenance tier.
    pub trust_tier: TrustTier,
    /// Current salience score in `[0.0, 1.0]`.
    pub salience: f64,
    /// Confidence score in `[0.0, 1.0]`.
    pub confidence: f64,
    /// Number of times assembled into context.
    pub access_count: i64,
    /// Whether this note is pinned against decay and archiving.
    pub pinned: bool,
    /// Whether this note is authoritative (immune to auto-supersede and decay).
    pub authoritative: bool,
    /// Visibility scope (`"household"` or `"actor:<uuid>"`).
    pub scope: String,
    /// Topic tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Associated entity identifiers or labels.
    #[serde(default)]
    pub entities: Vec<String>,
    /// Associated dashboard routes (e.g. `"/house/assets/hvac-1"`).
    #[serde(default)]
    pub routes: Vec<String>,
    /// Smart pointer URI when `kind == Pointer` or linked to a live target.
    #[serde(default)]
    pub pointer_uri: Option<String>,
    /// ID of newer note that superseded this note, if any.
    #[serde(default)]
    pub superseded_by: Option<String>,
    /// Exact archive reason recorded when moved to `archive/YYYY-MM/`.
    #[serde(default)]
    pub archive_reason: Option<String>,
    /// RFC3339 timestamp when archived.
    #[serde(default)]
    pub archived_at: Option<String>,
    /// RFC3339 timestamp of last Librarian recall.
    #[serde(default)]
    pub last_accessed_at: Option<String>,
    /// RFC3339 timestamp of last sleep-cycle decay pass.
    #[serde(default)]
    pub last_decayed_at: Option<String>,
    /// RFC3339 creation timestamp.
    pub created_at: String,
    /// RFC3339 last-updated timestamp.
    pub updated_at: String,
    /// Explicit outgoing graph links.
    #[serde(default)]
    pub links: Vec<NoteLink>,
    /// Markdown body content (below YAML frontmatter).
    pub body: String,
    /// Unknown custom YAML frontmatter keys preserved across roundtrips (e.g. Obsidian properties).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[schema(value_type = std::collections::BTreeMap<String, serde_json::Value>)]
    pub extra: BTreeMap<String, serde_yaml_ng::Value>,
}

/// Compact summary of a memory note for list and archive review responses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemoryNoteSummary {
    /// Stable canonical identifier.
    pub id: String,
    /// Relative path inside the vault directory.
    pub rel_path: String,
    /// Human-readable title.
    pub title: String,
    /// Classification kind.
    pub kind: MemoryKind,
    /// Lifecycle status.
    pub status: MemoryStatus,
    /// Trust/provenance tier.
    pub trust_tier: TrustTier,
    /// Current salience score in `[0.0, 1.0]`.
    pub salience: f64,
    /// Confidence score in `[0.0, 1.0]`.
    pub confidence: f64,
    /// Recall count.
    pub access_count: i64,
    /// Pinned flag.
    pub pinned: bool,
    /// Authoritative flag.
    pub authoritative: bool,
    /// Visibility scope.
    pub scope: String,
    /// Topic tags.
    pub tags: Vec<String>,
    /// Associated entities.
    pub entities: Vec<String>,
    /// Associated UI routes.
    pub routes: Vec<String>,
    /// Optional smart pointer URI.
    pub pointer_uri: Option<String>,
    /// Superseding note ID if superseded.
    pub superseded_by: Option<String>,
    /// Exact archive reason if archived.
    pub archive_reason: Option<String>,
    /// RFC3339 archive timestamp if archived.
    pub archived_at: Option<String>,
    /// RFC3339 last accessed timestamp.
    pub last_accessed_at: Option<String>,
    /// RFC3339 last updated timestamp.
    pub updated_at: String,
    /// Short body preview snippet.
    pub body_preview: String,
}

impl From<&MemoryNote> for MemoryNoteSummary {
    fn from(note: &MemoryNote) -> Self {
        let preview = truncate_chars(&note.body, 220);
        Self {
            id: note.id.clone(),
            rel_path: note.rel_path.clone(),
            title: note.title.clone(),
            kind: note.kind,
            status: note.status,
            trust_tier: note.trust_tier,
            salience: note.salience,
            confidence: note.confidence,
            access_count: note.access_count,
            pinned: note.pinned,
            authoritative: note.authoritative,
            scope: note.scope.clone(),
            tags: note.tags.clone(),
            entities: note.entities.clone(),
            routes: note.routes.clone(),
            pointer_uri: note.pointer_uri.clone(),
            superseded_by: note.superseded_by.clone(),
            archive_reason: note.archive_reason.clone(),
            archived_at: note.archived_at.clone(),
            last_accessed_at: note.last_accessed_at.clone(),
            updated_at: note.updated_at.clone(),
            body_preview: preview,
        }
    }
}

/// Directed weighted edge stored in the SQLite knowledge graph.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemoryEdge {
    /// Edge row identifier.
    pub id: String,
    /// Source memory note ID.
    pub source_id: String,
    /// Target memory note ID.
    pub target_id: String,
    /// Semantic edge relation.
    pub relation: EdgeRelation,
    /// Edge weight.
    pub weight: f64,
    /// Number of corroborating observations / co-recalls.
    pub evidence_count: i64,
    /// Provenance (`"explicit"`, `"co_recall"`, `"ingest"`, `"contradiction"`).
    pub provenance: String,
    /// RFC3339 update timestamp.
    pub updated_at: String,
}

/// Lightweight graph node representation for graph inspection endpoints.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct GraphNode {
    /// Canonical note ID.
    pub id: String,
    /// Display title.
    pub title: String,
    /// Node kind.
    pub kind: MemoryKind,
    /// Lifecycle status.
    pub status: MemoryStatus,
    /// Trust tier.
    pub trust_tier: TrustTier,
    /// Salience score in `[0.0, 1.0]`.
    pub salience: f64,
    /// Pinned flag.
    pub pinned: bool,
    /// Authoritative flag.
    pub authoritative: bool,
    /// Visibility scope.
    pub scope: String,
    /// Optional smart pointer URI.
    pub pointer_uri: Option<String>,
    /// Relative path in vault.
    pub rel_path: String,
}

/// Resolved smart pointer entry returned by Librarian assembly or pointer resolution.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SmartPointer {
    /// Smart pointer URI (`pointer://runbook/...`, `pointer://house/asset/...`, `pointer://telemetry/...`).
    pub uri: String,
    /// Backing memory note ID.
    pub note_id: String,
    /// Display title.
    pub title: String,
    /// Backing Markdown path.
    pub rel_path: String,
    /// Resolved live summary from the pointer resolver, if available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_summary: Option<String>,
    /// Resolved application route, if available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_route: Option<String>,
    /// Additional structured metadata from live resolution.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, serde_json::Value>,
}

/// Output produced by a [`PointerResolver`] implementation for a `pointer://...` URI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ResolvedPointer {
    /// Canonical URI.
    pub uri: String,
    /// Human-readable title of the live target.
    pub title: String,
    /// Concise live status/summary text.
    pub summary: String,
    /// Optional UI route in Sentinel.
    #[serde(default)]
    pub route: Option<String>,
    /// Optional structured metadata.
    #[serde(default)]
    pub metadata: BTreeMap<String, serde_json::Value>,
}

/// Trait implemented by host applications (or standalone HTTP callbacks) to resolve `pointer://...` URIs.
#[async_trait]
pub trait PointerResolver: Send + Sync {
    /// Resolves a smart pointer URI to live metadata/summary, or returns `None` if unknown.
    async fn resolve(&self, uri: &str) -> Option<ResolvedPointer>;
}

/// Default standalone [`PointerResolver`] returning `None` so note metadata is used directly.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopPointerResolver;

#[async_trait]
impl PointerResolver for NoopPointerResolver {
    async fn resolve(&self, _uri: &str) -> Option<ResolvedPointer> {
        None
    }
}

/// Active entity hint inside [`AppContextHint`], compatible with `sentinel_core::AppContextEntity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppContextEntityHint {
    /// Entity kind (`"room"`, `"device"`, `"camera"`, `"telemetry_section"`, `"house_asset"`, `"runbook_page"`, `"space"`).
    pub kind: String,
    /// Canonical entity identifier.
    pub id: String,
    /// Display label.
    pub label: String,
    /// Optional subtitle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    /// Optional key-value metadata.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, String>,
}

/// Spatial context hint describing the active UI page and inspected entity, compatible with `sentinel_core::AppContextPayload`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppContextHint {
    /// Active UI route path (e.g. `"/house/assets/hvac-1"`).
    pub route: String,
    /// Human-readable page label.
    pub page_label: String,
    /// Active inspected entity, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entity: Option<AppContextEntityHint>,
}

/// Request payload for Ribosome / Librarian context assembly (`POST /v1/assemble`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AssembleRequest {
    /// User prompt or semantic query.
    pub query: String,
    /// Optional spatial UI context hint.
    #[serde(default)]
    pub app_context: Option<AppContextHint>,
    /// Explicit entity IDs or labels active in the current turn.
    #[serde(default)]
    pub active_entities: Vec<String>,
    /// Optional caller isolation scope (`Some("actor:<id>")` or `None` for unscoped).
    #[serde(default)]
    pub scope: Option<String>,
    /// Maximum token budget for the folded `<memory_bank>` dossier (default `1200`, clamped `200..=6000`).
    #[serde(default)]
    pub token_budget: Option<usize>,
    /// Maximum graph traversal hops from top seeds (default `2`, clamped `1..=2`).
    #[serde(default)]
    pub max_hops: Option<u8>,
    /// Maximum memory items to consider/fold (default `12`, clamped `1..=30`).
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Citation metadata for a single memory assembled into a `<memory_bank>` dossier.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AssembledCitation {
    /// Canonical note ID.
    pub id: String,
    /// Note title.
    pub title: String,
    /// Memory kind.
    pub kind: MemoryKind,
    /// Memory status (`active` or `pinned`).
    pub status: MemoryStatus,
    /// Trust tier.
    pub trust_tier: TrustTier,
    /// Relative path in the Markdown vault.
    pub rel_path: String,
    /// Optional smart pointer URI.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer_uri: Option<String>,
    /// Final hybrid ranking score.
    pub score: f64,
    /// Folded snippet included in the dossier.
    pub snippet: String,
    /// Graph distance (`0` for direct hit, `1..=2` for graph neighbor).
    pub hop: u8,
}

/// Response from Ribosome / Librarian assembly (`POST /v1/assemble`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AssembleResponse {
    /// Token-budgeted `<memory_bank>...</memory_bank>` XML dossier.
    pub dossier: String,
    /// Citations of included memories.
    pub items: Vec<AssembledCitation>,
    /// Resolved smart pointers referenced during assembly.
    pub pointers: Vec<SmartPointer>,
    /// Estimated tokens used by `dossier`.
    pub tokens_used: usize,
    /// Effective clamped token budget.
    pub token_budget: usize,
    /// Recall log entry ID recorded for sleep-cycle reinforcement.
    pub recall_log_id: String,
}

/// Pre-structured candidate item for direct ingestion via `POST /v1/ingest` or MCP `memory_remember`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct IngestCandidate {
    /// Optional explicit note ID (otherwise derived from `kind` + `title`).
    #[serde(default)]
    pub id: Option<String>,
    /// Title of the memory note.
    pub title: String,
    /// Body content of the memory note.
    pub content: String,
    /// Memory classification kind.
    #[serde(default)]
    pub kind: MemoryKind,
    /// Trust tier (defaults to `Observed` or `Verified` for explicit calls).
    #[serde(default)]
    pub trust_tier: Option<TrustTier>,
    /// Initial salience in `[0.0, 1.0]`.
    #[serde(default)]
    pub salience: Option<f64>,
    /// Initial confidence in `[0.0, 1.0]`.
    #[serde(default)]
    pub confidence: Option<f64>,
    /// Pin immediately against decay and archiving.
    #[serde(default)]
    pub pinned: Option<bool>,
    /// Mark as authoritative.
    #[serde(default)]
    pub authoritative: Option<bool>,
    /// Visibility scope (`"household"` or `"actor:<id>"`).
    #[serde(default)]
    pub scope: Option<String>,
    /// Topic tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Referenced entities.
    #[serde(default)]
    pub entities: Vec<String>,
    /// Associated UI routes.
    #[serde(default)]
    pub routes: Vec<String>,
    /// Smart pointer URI if applicable.
    #[serde(default)]
    pub pointer_uri: Option<String>,
    /// Explicit outgoing graph links.
    #[serde(default)]
    pub links: Vec<NoteLink>,
}

/// Request payload for auto-memory distillation and ingestion (`POST /v1/ingest`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct IngestRequest {
    /// User message or note text.
    pub user_text: String,
    /// Optional assistant reply text for additional context/facts.
    #[serde(default)]
    pub assistant_text: Option<String>,
    /// Optional spatial UI context hint.
    #[serde(default)]
    pub app_context: Option<AppContextHint>,
    /// Default scope for created notes (defaults to `"household"`).
    #[serde(default)]
    pub scope: Option<String>,
    /// Optional pre-structured candidate memories (skips text distillation when non-empty).
    #[serde(default)]
    pub explicit_items: Vec<IngestCandidate>,
    /// Source descriptor (e.g. `"chat_turn"`, `"mcp"`, `"explicit"`).
    #[serde(default)]
    pub source: Option<String>,
}

/// Response from auto-memory ingestion (`POST /v1/ingest`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct IngestResponse {
    /// Newly created note IDs.
    pub created: Vec<String>,
    /// Existing note IDs merged/reinforced instead of duplicated.
    pub updated: Vec<String>,
    /// Existing note IDs marked `superseded` due to contradictions.
    pub superseded: Vec<String>,
    /// Number of graph edges created or updated.
    pub edges_added: usize,
}

/// Request payload for triggering a sleep-cycle maintenance pass (`POST /v1/maintenance/sleep-cycle`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SleepCycleRequest {
    /// When true, computes the projected report without any DB or file mutations.
    #[serde(default)]
    pub dry_run: Option<bool>,
    /// Trigger label (`"manual"` or `"scheduler"`).
    #[serde(default)]
    pub trigger_source: Option<String>,
}

/// Summary of a note archived during a sleep cycle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchivedItemSummary {
    /// Note ID.
    pub id: String,
    /// Note title.
    pub title: String,
    /// Note kind.
    pub kind: MemoryKind,
    /// Salience at time of archiving.
    pub salience: f64,
    /// Exact archive reason (`low_salience_decay`, `superseded_by:...`, `stale_episode`, `noise_low_signal`).
    pub archive_reason: String,
    /// RFC3339 archive timestamp.
    pub archived_at: String,
    /// Target relative path under `archive/YYYY-MM/`.
    pub rel_path: String,
}

/// Report returned by a sleep-cycle execution (`POST /v1/maintenance/sleep-cycle`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SleepCycleReport {
    /// Maintenance run ID.
    pub run_id: String,
    /// Local calendar run date (`YYYY-MM-DD`).
    pub run_date: String,
    /// Trigger source (`"manual"` or `"scheduler"`).
    pub trigger_source: String,
    /// Whether this execution was a dry run.
    pub dry_run: bool,
    /// Number of active/superseded notes reviewed.
    pub reviewed_count: usize,
    /// Number of hot recalled notes strengthened.
    pub strengthened_count: usize,
    /// Number of notes whose salience decayed in this pass.
    pub decayed_count: usize,
    /// Number of notes safely archived to `archive/YYYY-MM/`.
    pub archived_count: usize,
    /// Number of `co_recalled_with` edges created or reinforced.
    pub edges_reinforced: usize,
    /// Relative path to the maintenance Markdown digest.
    pub digest_rel_path: String,
    /// Rendered Markdown digest content.
    pub summary_markdown: String,
    /// Notes archived in this run (or projected for archive in dry-run mode).
    pub archived_items: Vec<ArchivedItemSummary>,
}

/// Persisted historical sleep-cycle record (`GET /v1/maintenance/runs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MaintenanceRunRecord {
    /// Run ID.
    pub id: String,
    /// Run date (`YYYY-MM-DD`).
    pub run_date: String,
    /// Trigger source (`"scheduler"` or `"manual"`).
    pub trigger_source: String,
    /// Number of reviewed notes.
    pub reviewed_count: usize,
    /// Number of strengthened notes.
    pub strengthened_count: usize,
    /// Number of decayed notes.
    pub decayed_count: usize,
    /// Number of archived notes.
    pub archived_count: usize,
    /// Number of reinforced co-occurrence edges.
    pub edges_reinforced: usize,
    /// Relative path to the Markdown digest.
    pub digest_rel_path: String,
    /// Rendered Markdown digest summary.
    pub summary_markdown: String,
    /// IDs of notes archived during this run.
    pub archived_ids: Vec<String>,
    /// RFC3339 creation timestamp.
    pub created_at: String,
}

/// Full or filtered knowledge graph response (`GET /v1/graph`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct GraphResponse {
    /// Visible graph nodes.
    pub nodes: Vec<GraphNode>,
    /// Edges whose endpoints are both in `nodes`.
    pub edges: Vec<MemoryEdge>,
}

/// Local neighborhood graph around a center note (`GET /v1/graph/neighborhood/{id}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct NeighborhoodResponse {
    /// Center node ID.
    pub center_id: String,
    /// Center and neighbor nodes within requested hops.
    pub nodes: Vec<GraphNode>,
    /// Edges connecting the returned nodes.
    pub edges: Vec<MemoryEdge>,
}

/// Request payload for `POST /v1/reindex`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReindexRequest {
    /// When true, re-parses and re-embeds all Markdown files regardless of cached content hash.
    #[serde(default)]
    pub force: Option<bool>,
}

/// Report returned by bi-directional vault sync (`POST /v1/reindex`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReindexReport {
    /// Total `.md` files scanned in note directories and `archive/`.
    pub scanned_files: usize,
    /// Newly discovered Markdown files inserted into SQLite.
    pub inserted: usize,
    /// Existing notes whose Markdown changed externally and updated SQLite.
    pub updated: usize,
    /// Notes whose relative path changed (e.g., moved into/out of `archive/`).
    pub moved: usize,
    /// SQLite rows pruned because their `.md` file no longer exists on disk.
    pub pruned: usize,
    /// Notes unchanged on disk.
    pub unchanged: usize,
    /// Sync duration in milliseconds.
    pub duration_ms: u64,
}

/// Health and statistics response (`GET /v1/health`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct HealthResponse {
    /// Service health indicator.
    pub ok: bool,
    /// Crate version.
    pub version: String,
    /// Active resolved vault directory path.
    pub vault_dir: String,
    /// True when primary vault directory was unavailable and fallback directory is active.
    pub fallback_active: bool,
    /// True when `SENTINEL_MEMORY_TOKEN` bearer authentication is enabled.
    pub auth_required: bool,
    /// Count of active notes (`status = 'active'`).
    pub active_count: usize,
    /// Count of pinned notes (`status = 'pinned'`).
    pub pinned_count: usize,
    /// Count of archived notes (`status = 'archived'`).
    pub archived_count: usize,
    /// Count of superseded notes (`status = 'superseded'`).
    pub superseded_count: usize,
    /// Total edges in `memory_edges`.
    pub edge_count: usize,
    /// RFC3339 timestamp of the latest recorded sleep cycle, if any.
    pub last_sleep_cycle_at: Option<String>,
}

/// Request payload for `POST /v1/memories/{id}/pin`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PinRequest {
    /// Desired pinned state.
    pub pinned: bool,
    /// Optional caller scope (`Some("actor:<id>")` or `None` for admin).
    #[serde(default)]
    pub caller_scope: Option<String>,
}

/// Request payload for `POST /v1/memories/{id}/restore`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct RestoreRequest {
    /// Optionally pin the restored note immediately.
    #[serde(default)]
    pub pin: Option<bool>,
    /// Optional caller scope (`Some("actor:<id>")` or `None` for admin).
    #[serde(default)]
    pub caller_scope: Option<String>,
}

/// Query parameters for `GET /v1/memories`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MemoryListQuery {
    /// Optional status filter.
    #[serde(default)]
    pub status: Option<MemoryStatus>,
    /// Optional kind filter.
    #[serde(default)]
    pub kind: Option<MemoryKind>,
    /// Optional search substring or FTS query.
    #[serde(default)]
    pub q: Option<String>,
    /// Optional caller scope filter.
    #[serde(default)]
    pub scope: Option<String>,
    /// Maximum rows to return (default `50`, clamped `1..=200`).
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Response for `GET /v1/memories`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemoryListResponse {
    /// Matching memory summaries.
    pub memories: Vec<MemoryNoteSummary>,
    /// Total matching count.
    pub total: usize,
}

/// Response for `GET /v1/archive`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchiveListResponse {
    /// Archived memory summaries.
    pub items: Vec<MemoryNoteSummary>,
    /// Total archived items visible to caller scope.
    pub total: usize,
}

/// Response for `GET /v1/maintenance/runs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MaintenanceRunsResponse {
    /// Recent maintenance runs ordered newest-first.
    pub runs: Vec<MaintenanceRunRecord>,
}

/// Returns true if a note with `note_scope` is visible to `caller_scope`.
///
/// `caller_scope == None` represents unscoped Admin/local CLI access and sees all scopes.
/// `caller_scope == Some(actor)` sees `"household"` notes plus notes owned by `actor`.
#[must_use]
pub fn scope_allows(note_scope: &str, caller_scope: Option<&str>) -> bool {
    match caller_scope.map(str::trim).filter(|s| !s.is_empty()) {
        None => true,
        Some(scope) => note_scope == "household" || note_scope == scope,
    }
}

/// Truncates a string to at most `max_chars` Unicode scalar values, appending `"…"` if truncated.
#[must_use]
pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}
