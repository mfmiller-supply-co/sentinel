//! Built-in Streamable HTTP MCP server (`/mcp`) exposing the 6 Living Memory Bank tools.

use std::sync::Arc;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, ServerCapabilities, ServerConfig};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use rmcp::{ErrorData as McpError, ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::MemoryBankEngine;
use crate::types::{
    AppContextEntityHint, AppContextHint, AssembleRequest, IngestCandidate, IngestRequest,
    MemoryBankError, MemoryKind, MemoryListQuery, MemoryStatus, TrustTier,
};

/// Parameters for `memory_assemble`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemoryAssembleArgs {
    /// Natural-language query or prompt context.
    pub query: String,
    /// Optional active UI route (e.g. `"/house/assets/hvac-1"`).
    pub route: Option<String>,
    /// Optional active entity ID (e.g. `"hvac-1"`).
    pub entity_id: Option<String>,
    /// Optional active entity label (e.g. `"Main Furnace"`).
    pub entity_label: Option<String>,
    /// Additional active entity IDs or labels.
    #[serde(default)]
    pub active_entities: Vec<String>,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
    /// Token budget for `<memory_bank>` XML dossier (`200..=6000`, default `1200`).
    pub token_budget: Option<usize>,
    /// Graph traversal hop limit (`1..=2`, default `2`).
    pub max_hops: Option<u8>,
}

/// Parameters for `memory_remember`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemoryRememberArgs {
    /// Concise note title.
    pub title: String,
    /// Durable fact, entity, procedure, episode, or pointer description.
    pub content: String,
    /// Memory kind (`"fact"`, `"entity"`, `"procedure"`, `"episode"`, `"pointer"`).
    pub kind: Option<String>,
    /// Optional topic tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Optional associated entity IDs or labels.
    #[serde(default)]
    pub entities: Vec<String>,
    /// Optional associated dashboard routes.
    #[serde(default)]
    pub routes: Vec<String>,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
    /// Pin immediately against decay and archiving.
    pub pinned: Option<bool>,
    /// Optional smart pointer URI (`pointer://runbook/...`, `pointer://house/asset/...`, `pointer://telemetry/...`).
    pub pointer_uri: Option<String>,
}

/// Parameters for `memory_search`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemorySearchArgs {
    /// Search query string.
    pub query: Option<String>,
    /// Optional memory kind filter (`fact`, `entity`, `procedure`, `episode`, `pointer`).
    pub kind: Option<String>,
    /// Include archived notes in results (default `false`).
    #[serde(default)]
    pub include_archived: bool,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
    /// Maximum results (`1..=200`, default `20`).
    pub limit: Option<usize>,
}

/// Parameters for `memory_resolve_pointer`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemoryResolvePointerArgs {
    /// Smart pointer URI (`pointer://...`).
    pub uri: String,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
}

/// Parameters for `memory_review_archive`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemoryReviewArchiveArgs {
    /// Maximum archived entries to return (default `50`, max `200`).
    pub limit: Option<usize>,
    /// Optional exact or substring `archive_reason` filter.
    pub archive_reason: Option<String>,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
}

/// Parameters for `memory_restore`.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct MemoryRestoreArgs {
    /// Canonical note ID to restore from archive.
    pub id: String,
    /// Optionally pin the restored note immediately.
    pub pin: Option<bool>,
    /// Optional isolation scope (`"household"` or `"actor:<id>"`).
    pub scope: Option<String>,
}

/// MCP server handler exposing the Living Memory Bank over Streamable HTTP.
#[derive(Clone)]
pub struct MemoryMcpServer {
    engine: MemoryBankEngine,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
}

#[tool_router]
impl MemoryMcpServer {
    /// Creates a new MCP server handler backed by `engine`.
    #[must_use]
    pub fn new(engine: MemoryBankEngine) -> Self {
        Self {
            engine,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(
        description = "Assemble a token-budgeted <memory_bank> context dossier using hybrid vector + FTS5 + spatial ranking and 1-2 hop knowledge graph traversal."
    )]
    async fn memory_assemble(
        &self,
        Parameters(args): Parameters<MemoryAssembleArgs>,
    ) -> Result<CallToolResult, McpError> {
        let app_context =
            if args.route.is_some() || args.entity_id.is_some() || args.entity_label.is_some() {
                let entity = if args.entity_id.is_some() || args.entity_label.is_some() {
                    let id = args.entity_id.unwrap_or_default();
                    let label = args.entity_label.unwrap_or_else(|| id.clone());
                    Some(AppContextEntityHint {
                        kind: "entity".to_string(),
                        id,
                        label,
                        subtitle: None,
                        metadata: Default::default(),
                    })
                } else {
                    None
                };
                Some(AppContextHint {
                    route: args.route.unwrap_or_default(),
                    page_label: String::new(),
                    entity,
                })
            } else {
                None
            };

        let req = AssembleRequest {
            query: args.query,
            app_context,
            active_entities: args.active_entities,
            scope: args.scope,
            token_budget: args.token_budget,
            max_hops: args.max_hops,
            limit: None,
        };
        let resp = self.engine.assemble(&req).await.map_err(bank_err_to_mcp)?;
        json_tool_result(&resp)
    }

    #[tool(
        description = "Persist or reinforce a durable memory note (fact, entity, procedure, episode, or smart pointer) in the Markdown vault and SQLite knowledge graph, handling merges and contradictions automatically."
    )]
    async fn memory_remember(
        &self,
        Parameters(args): Parameters<MemoryRememberArgs>,
    ) -> Result<CallToolResult, McpError> {
        let kind = args
            .kind
            .as_deref()
            .map(str::parse::<MemoryKind>)
            .transpose()
            .map_err(bank_err_to_mcp)?
            .unwrap_or_else(|| {
                if args.pointer_uri.is_some() {
                    MemoryKind::Pointer
                } else {
                    MemoryKind::Fact
                }
            });

        let candidate = IngestCandidate {
            id: None,
            title: args.title,
            content: args.content,
            kind,
            trust_tier: Some(TrustTier::Verified),
            salience: None,
            confidence: None,
            pinned: args.pinned,
            authoritative: None,
            scope: args.scope.clone(),
            tags: args.tags,
            entities: args.entities,
            routes: args.routes,
            pointer_uri: args.pointer_uri,
            links: Vec::new(),
        };
        let req = IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: args.scope,
            explicit_items: vec![candidate],
            source: Some("mcp".to_string()),
        };
        let resp = self.engine.ingest(&req).await.map_err(bank_err_to_mcp)?;
        json_tool_result(&resp)
    }

    #[tool(
        description = "Search memory notes by query, kind, and caller scope. Excludes archived notes unless include_archived=true."
    )]
    async fn memory_search(
        &self,
        Parameters(args): Parameters<MemorySearchArgs>,
    ) -> Result<CallToolResult, McpError> {
        let kind = args
            .kind
            .as_deref()
            .map(str::parse::<MemoryKind>)
            .transpose()
            .map_err(bank_err_to_mcp)?;
        let limit = args.limit.unwrap_or(20).clamp(1, 200);

        let mut list = self
            .engine
            .search_memories(
                &MemoryListQuery {
                    status: None,
                    kind,
                    q: args.query,
                    scope: args.scope,
                    limit: Some(limit),
                },
                !args.include_archived,
            )
            .await
            .map_err(bank_err_to_mcp)?;

        if args.include_archived {
            list.memories
                .retain(|m| m.status != MemoryStatus::Superseded);
        }
        list.total = list.memories.len();
        list.memories.truncate(limit);
        json_tool_result(&list)
    }

    #[tool(
        description = "Resolve a smart pointer URI (pointer://runbook/..., pointer://house/asset/..., pointer://telemetry/...) into structured metadata and route hints."
    )]
    async fn memory_resolve_pointer(
        &self,
        Parameters(args): Parameters<MemoryResolvePointerArgs>,
    ) -> Result<CallToolResult, McpError> {
        let ptr = self
            .engine
            .resolve_pointer(&args.uri, args.scope.as_deref())
            .await
            .map_err(bank_err_to_mcp)?;
        json_tool_result(&ptr)
    }

    #[tool(
        description = "Review safely archived memories with their exact archive_reason, archived_at timestamp, and salience."
    )]
    async fn memory_review_archive(
        &self,
        Parameters(args): Parameters<MemoryReviewArchiveArgs>,
    ) -> Result<CallToolResult, McpError> {
        let mut resp = self
            .engine
            .list_archive(args.scope.as_deref())
            .await
            .map_err(bank_err_to_mcp)?;

        if let Some(reason) = args
            .archive_reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let needle = reason.to_ascii_lowercase();
            resp.items.retain(|item| {
                item.archive_reason
                    .as_deref()
                    .is_some_and(|r| r.to_ascii_lowercase().contains(&needle))
            });
        }
        resp.total = resp.items.len();
        let limit = args.limit.unwrap_or(50).clamp(1, 200);
        resp.items.truncate(limit);
        json_tool_result(&resp)
    }

    #[tool(
        description = "Restore an archived memory note back to active retrieval (optionally pinning it forever)."
    )]
    async fn memory_restore(
        &self,
        Parameters(args): Parameters<MemoryRestoreArgs>,
    ) -> Result<CallToolResult, McpError> {
        let restored = self
            .engine
            .restore_memory(&args.id, args.pin.unwrap_or(false), args.scope.as_deref())
            .await
            .map_err(bank_err_to_mcp)?;
        json_tool_result(&restored)
    }
}

#[tool_handler]
impl ServerHandler for MemoryMcpServer {
    fn get_info(&self) -> ServerConfig {
        let mut cfg = ServerConfig::default();
        cfg.capabilities = ServerCapabilities::builder().enable_tools().build();
        cfg.instructions = Some(
            "Sentinel Living Memory Bank MCP server. Use memory_assemble before answering context-dependent questions, memory_remember to record durable facts/procedures, and memory_review_archive / memory_restore for archive maintenance."
                .into(),
        );
        cfg
    }
}

/// Builds `rmcp` Streamable HTTP allowed hosts from loopback defaults plus optional
/// `SENTINEL_MEMORY_ALLOWED_HOSTS` / `SENTINEL_MCP_ALLOWED_HOSTS` / `SENTINEL_VAPID_SUBJECT`.
fn resolve_mcp_allowed_hosts() -> Vec<String> {
    let mut hosts = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "[::1]".to_string(),
    ];
    for env_key in ["SENTINEL_MEMORY_ALLOWED_HOSTS", "SENTINEL_MCP_ALLOWED_HOSTS"] {
        if let Ok(raw) = std::env::var(env_key) {
            for item in raw.split(',') {
                let clean = item.trim();
                if !clean.is_empty() && !hosts.iter().any(|h| h.eq_ignore_ascii_case(clean)) {
                    hosts.push(clean.to_string());
                }
            }
        }
    }
    if let Ok(subject) = std::env::var("SENTINEL_VAPID_SUBJECT") {
        let stripped = subject
            .trim()
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap_or("")
            .trim();
        if !stripped.is_empty() && !hosts.iter().any(|h| h.eq_ignore_ascii_case(stripped)) {
            hosts.push(stripped.to_string());
        }
    }
    hosts
}

/// Instantiates a single shared [`StreamableHttpService`] backed by a persistent [`LocalSessionManager`].
#[must_use]
pub fn build_streamable_mcp_service(
    engine: MemoryBankEngine,
) -> StreamableHttpService<MemoryMcpServer, LocalSessionManager> {
    let session_manager = Arc::new(LocalSessionManager::default());
    let mut cfg = StreamableHttpServerConfig::default();
    cfg.allowed_hosts = resolve_mcp_allowed_hosts();
    cfg.json_response = true;
    StreamableHttpService::new(
        move || Ok(MemoryMcpServer::new(engine.clone())),
        session_manager,
        cfg,
    )
}

fn json_tool_result<T: serde::Serialize>(value: &T) -> Result<CallToolResult, McpError> {
    let text = serde_json::to_string_pretty(value)
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;
    Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
}

fn bank_err_to_mcp(err: MemoryBankError) -> McpError {
    match err {
        MemoryBankError::InvalidInput(m) | MemoryBankError::InvalidPath(m) => {
            McpError::invalid_params(m, None)
        }
        MemoryBankError::NotFound(m) => McpError::resource_not_found(m, None),
        MemoryBankError::Forbidden(m) => McpError::invalid_request(m, None),
        other => McpError::internal_error(other.to_string(), None),
    }
}
