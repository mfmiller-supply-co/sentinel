//! Standalone Living Memory Bank library (`sentinel-memory-bank`) and `sentinel-memoryd` sidecar.
//!
//! Provides Obsidian/Git-friendly Markdown + YAML frontmatter canonical storage synchronized
//! bi-directionally with a derived SQLite WAL knowledge graph (`memory_nodes`, `memory_edges`,
//! FTS5 `memory_fts`, `memory_recall_log`, `maintenance_runs`), Ribosome/Librarian hybrid assembly,
//! auto-memory distillation with contradiction superseding, nightly sleep-cycle archiving,
//! Axum REST API (`/v1/*`), and Streamable HTTP MCP (`/mcp`).

#![forbid(unsafe_code)]

pub mod config;
pub mod embed;
pub mod http;
pub mod ingest;
pub mod librarian;
pub mod markdown;
pub mod mcp;
pub mod sleep;
pub mod store;
pub mod sync;
pub mod types;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

pub use config::{MemoryBankConfig, ResolvedVaultPath, resolve_vault_dir};
use embed::MemoryModelClient;
use markdown::ensure_vault_layout;
use store::{
    MemoryStore, build_filtered_graph, get_node_sync, list_maintenance_runs_sync,
    load_all_edges_sync, load_all_nodes_sync, query_fts_scores_sync, query_health_counts_sync,
};
pub use types::*;

/// Core Living Memory Bank engine coordinating serialized vault mutations (`vault_lock`),
/// bi-directional Markdown <-> SQLite synchronization, Librarian assembly, ingestion,
/// knowledge graph traversal, and sleep-cycle maintenance.
#[derive(Clone)]
pub struct MemoryBankEngine {
    config: MemoryBankConfig,
    vault_dir: PathBuf,
    fallback_active: bool,
    store: MemoryStore,
    models: MemoryModelClient,
    pointer_resolver: Arc<dyn PointerResolver>,
    /// Serializes all Markdown + SQLite vault mutations, syncs, and sleep cycles.
    vault_lock: Arc<Mutex<()>>,
}

impl MemoryBankEngine {
    /// Opens the Living Memory Bank engine with the default [`NoopPointerResolver`] and runs
    /// startup bi-directional vault reconciliation.
    pub async fn open(config: MemoryBankConfig) -> MemoryBankResult<Self> {
        Self::open_with_resolver(config, Arc::new(NoopPointerResolver)).await
    }

    /// Opens the Living Memory Bank engine with a custom [`PointerResolver`] and runs startup
    /// bi-directional vault reconciliation.
    pub async fn open_with_resolver(
        config: MemoryBankConfig,
        pointer_resolver: Arc<dyn PointerResolver>,
    ) -> MemoryBankResult<Self> {
        let primary = config.vault_dir.clone();
        let fallback = config.fallback_vault_dir.clone();
        let resolved =
            tokio::task::spawn_blocking(move || -> MemoryBankResult<ResolvedVaultPath> {
                let res = resolve_vault_dir(&primary, fallback.as_deref())?;
                ensure_vault_layout(&res.vault_dir)?;
                Ok(res)
            })
            .await
            .map_err(|e| MemoryBankError::Join(e.to_string()))??;

        let db_path = config.db_path.clone().unwrap_or_else(|| {
            resolved
                .vault_dir
                .join(".sentinel-memory")
                .join("index.sqlite")
        });

        let db_path_open = db_path.clone();
        let max_pool = config.max_pool_size;
        let store = tokio::task::spawn_blocking(move || MemoryStore::open(&db_path_open, max_pool))
            .await
            .map_err(|e| MemoryBankError::Join(e.to_string()))??;

        let models = MemoryModelClient::new(
            config.embed_url.clone(),
            config.embed_model.clone(),
            config.embed_api_key.clone(),
            config.llm_url.clone(),
            config.llm_model.clone(),
            config.llm_api_key.clone(),
        );

        let engine = Self {
            config,
            vault_dir: resolved.vault_dir,
            fallback_active: resolved.fallback_active,
            store,
            models,
            pointer_resolver,
            vault_lock: Arc::new(Mutex::new(())),
        };

        // Reconcile any offline Obsidian/Git edits on startup.
        let _ = engine.reindex(false).await?;
        Ok(engine)
    }

    /// Attaches a custom [`PointerResolver`] to an initialized engine.
    #[must_use]
    pub fn with_pointer_resolver(mut self, resolver: Arc<dyn PointerResolver>) -> Self {
        self.pointer_resolver = resolver;
        self
    }

    /// Returns the active resolved vault directory.
    #[must_use]
    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    /// Returns the active SQLite WAL index path.
    #[must_use]
    pub fn db_path(&self) -> &Path {
        self.store.db_path()
    }

    /// Returns true if the primary vault directory was unavailable and local fallback is active.
    #[must_use]
    pub const fn fallback_active(&self) -> bool {
        self.fallback_active
    }

    /// Returns true if Bearer authentication is enabled (`SENTINEL_MEMORY_TOKEN` non-empty).
    #[must_use]
    pub fn auth_required(&self) -> bool {
        self.config
            .auth_token
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty())
    }

    /// Returns the active configuration.
    #[must_use]
    pub const fn config(&self) -> &MemoryBankConfig {
        &self.config
    }

    /// Returns health and count telemetry for `/v1/health`.
    pub async fn health(&self) -> MemoryBankResult<HealthResponse> {
        let counts = self.store.run(query_health_counts_sync).await?;
        Ok(HealthResponse {
            ok: true,
            version: env!("CARGO_PKG_VERSION").to_string(),
            vault_dir: self.vault_dir.to_string_lossy().to_string(),
            fallback_active: self.fallback_active,
            auth_required: self.auth_required(),
            active_count: counts.active_count,
            pinned_count: counts.pinned_count,
            archived_count: counts.archived_count,
            superseded_count: counts.superseded_count,
            edge_count: counts.edge_count,
            last_sleep_cycle_at: counts.last_sleep_cycle_at,
        })
    }

    /// Executes Ribosome / Librarian hybrid context assembly (`POST /v1/assemble`).
    pub async fn assemble(&self, req: &AssembleRequest) -> MemoryBankResult<AssembleResponse> {
        librarian::assemble_context(
            &self.vault_dir,
            &self.store,
            &self.models,
            self.pointer_resolver.as_ref(),
            &self.vault_lock,
            req,
        )
        .await
    }

    /// Distills and ingests durable memories (`POST /v1/ingest`).
    pub async fn ingest(&self, req: &IngestRequest) -> MemoryBankResult<IngestResponse> {
        ingest::ingest_memories(
            &self.vault_dir,
            &self.store,
            &self.models,
            &self.vault_lock,
            req,
        )
        .await
    }

    /// Lists memory note summaries with optional status, kind, query, scope, and limit filters.
    pub async fn list_memories(
        &self,
        query: &MemoryListQuery,
    ) -> MemoryBankResult<MemoryListResponse> {
        self.search_memories(query, false).await
    }

    /// Searches memory note summaries with optional `active_only` (`active` + `pinned`) pre-filtering
    /// before `limit` truncation so archived/superseded notes cannot starve active search results.
    pub async fn search_memories(
        &self,
        query: &MemoryListQuery,
        active_only: bool,
    ) -> MemoryBankResult<MemoryListResponse> {
        let limit = query.limit.unwrap_or(50).clamp(1, 200);
        let q_opt = query
            .q
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let q_clone = q_opt.clone();
        let status_is_none = query.status.is_none();
        let (rows, fts_scores) = self
            .store
            .run(move |conn| {
                let rows = if active_only && status_is_none {
                    store::load_active_nodes_sync(conn)?
                } else {
                    load_all_nodes_sync(conn)?
                };
                let fts = if let Some(q_str) = q_clone {
                    query_fts_scores_sync(conn, &q_str, 150)?
                } else {
                    HashMap::new()
                };
                Ok((rows, fts))
            })
            .await?;

        let caller_scope = query.scope.as_deref();
        let q_lower = q_opt.as_deref().map(str::to_ascii_lowercase);

        let mut scored: Vec<(f64, MemoryNoteSummary)> = rows
            .into_iter()
            .filter(|n| scope_allows(&n.scope, caller_scope))
            .filter(|n| query.status.is_none_or(|s| n.status == s))
            .filter(|n| !active_only || n.status.is_active_for_recall())
            .filter(|n| query.kind.is_none_or(|k| n.kind == k))
            .filter_map(|n| {
                if let Some(ref ql) = q_lower {
                    let fts = fts_scores.get(&n.id).copied().unwrap_or(0.0);
                    let text_hit = n.title.to_ascii_lowercase().contains(ql)
                        || n.body.to_ascii_lowercase().contains(ql)
                        || n.tags.iter().any(|t| t.to_ascii_lowercase().contains(ql))
                        || n.entities
                            .iter()
                            .any(|e| e.to_ascii_lowercase().contains(ql))
                        || n.pointer_uri
                            .as_deref()
                            .is_some_and(|p| p.to_ascii_lowercase().contains(ql));
                    if fts <= 0.0 && !text_hit {
                        return None;
                    }
                    let rank = fts + if text_hit { 0.5 } else { 0.0 } + n.salience * 0.25;
                    Some((rank, n.to_summary()))
                } else {
                    Some((n.salience, n.to_summary()))
                }
            })
            .collect();

        scored.sort_by(|a, b| {
            b.0.partial_cmp(&a.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.1.updated_at.cmp(&a.1.updated_at))
                .then_with(|| a.1.id.cmp(&b.1.id))
        });

        let total = scored.len();
        let memories = scored.into_iter().take(limit).map(|(_, s)| s).collect();

        Ok(MemoryListResponse { memories, total })
    }

    /// Loads a full [`MemoryNote`] by ID while enforcing caller scope visibility.
    pub async fn get_memory(
        &self,
        id: &str,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<MemoryNote> {
        let note = sync::load_full_note(&self.vault_dir, &self.store, id)
            .await?
            .ok_or_else(|| MemoryBankError::NotFound(id.to_string()))?;

        if !scope_allows(&note.scope, caller_scope) {
            return Err(MemoryBankError::Forbidden(format!(
                "scope cannot access '{id}'"
            )));
        }
        Ok(note)
    }

    /// Pins or unpins a note (restoring from archive first if pinning an archived note).
    pub async fn pin_memory(
        &self,
        id: &str,
        pinned: bool,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<MemoryNote> {
        sleep::pin_note(
            &self.vault_dir,
            &self.store,
            &self.vault_lock,
            id,
            pinned,
            caller_scope,
        )
        .await
    }

    /// Restores an archived (or superseded) note back to active (or pinned) retrieval.
    pub async fn restore_memory(
        &self,
        id: &str,
        pin: bool,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<MemoryNote> {
        sleep::restore_note(
            &self.vault_dir,
            &self.store,
            &self.vault_lock,
            id,
            pin,
            caller_scope,
        )
        .await
    }

    /// Lists archived notes visible to `caller_scope`, ordered newest-archived first.
    pub async fn list_archive(
        &self,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<ArchiveListResponse> {
        let rows = self.store.run(load_all_nodes_sync).await?;
        let mut items: Vec<MemoryNoteSummary> = rows
            .into_iter()
            .filter(|n| n.status == MemoryStatus::Archived && scope_allows(&n.scope, caller_scope))
            .map(|n| n.to_summary())
            .collect();

        items.sort_by(|a, b| {
            b.archived_at
                .cmp(&a.archived_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        let total = items.len();
        Ok(ArchiveListResponse { items, total })
    }

    /// Returns visible knowledge graph nodes and edges (`GET /v1/graph`).
    pub async fn graph(
        &self,
        include_archived: bool,
        caller_scope: Option<&str>,
        limit: usize,
    ) -> MemoryBankResult<GraphResponse> {
        let (nodes, edges) = self
            .store
            .run(|conn| Ok((load_all_nodes_sync(conn)?, load_all_edges_sync(conn)?)))
            .await?;

        let (vis_nodes, vis_edges) =
            build_filtered_graph(nodes, edges, include_archived, caller_scope, limit);
        Ok(GraphResponse {
            nodes: vis_nodes,
            edges: vis_edges,
        })
    }

    /// Returns the 1–2 hop graph neighborhood centered on `center_id` (`GET /v1/graph/neighborhood/{id}`).
    pub async fn graph_neighborhood(
        &self,
        center_id: &str,
        hops: u8,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<NeighborhoodResponse> {
        let max_hops = hops.clamp(1, 2);
        let center_key = center_id.to_string();
        let (center_opt, all_nodes, all_edges) = self
            .store
            .run(move |conn| {
                let center = get_node_sync(conn, &center_key)?;
                let nodes = load_all_nodes_sync(conn)?;
                let edges = load_all_edges_sync(conn)?;
                Ok((center, nodes, edges))
            })
            .await?;

        let center = center_opt.ok_or_else(|| MemoryBankError::NotFound(center_id.to_string()))?;
        if !scope_allows(&center.scope, caller_scope) {
            return Err(MemoryBankError::Forbidden(format!(
                "scope cannot access neighborhood for '{center_id}'"
            )));
        }

        let node_map: HashMap<String, store::StoredNodeRow> = all_nodes
            .into_iter()
            .filter(|n| scope_allows(&n.scope, caller_scope))
            .map(|n| (n.id.clone(), n))
            .collect();

        let mut visited: HashSet<String> = HashSet::new();
        visited.insert(center.id.clone());
        let mut queue: VecDeque<(String, u8)> = VecDeque::new();
        queue.push_back((center.id.clone(), 0));

        while let Some((curr, depth)) = queue.pop_front() {
            if depth >= max_hops {
                continue;
            }
            for edge in &all_edges {
                let nbr = if edge.source_id == curr {
                    &edge.target_id
                } else if edge.target_id == curr {
                    &edge.source_id
                } else {
                    continue;
                };
                if node_map.contains_key(nbr) && visited.insert(nbr.clone()) {
                    queue.push_back((nbr.clone(), depth + 1));
                }
            }
        }

        let mut nodes: Vec<GraphNode> = visited
            .iter()
            .filter_map(|id| node_map.get(id).map(store::StoredNodeRow::to_graph_node))
            .collect();
        nodes.sort_by(|a, b| {
            (a.id != center.id)
                .cmp(&(b.id != center.id))
                .then_with(|| a.id.cmp(&b.id))
        });

        let edges: Vec<MemoryEdge> = all_edges
            .into_iter()
            .filter(|e| visited.contains(&e.source_id) && visited.contains(&e.target_id))
            .collect();

        Ok(NeighborhoodResponse {
            center_id: center.id,
            nodes,
            edges,
        })
    }

    /// Executes the sleep-cycle maintenance pass (`POST /v1/maintenance/sleep-cycle`).
    pub async fn sleep_cycle(&self, req: &SleepCycleRequest) -> MemoryBankResult<SleepCycleReport> {
        sleep::run_sleep_cycle(&self.vault_dir, &self.store, &self.vault_lock, req).await
    }

    /// Lists recorded sleep-cycle maintenance runs (`GET /v1/maintenance/runs`).
    pub async fn maintenance_runs(
        &self,
        limit: usize,
    ) -> MemoryBankResult<MaintenanceRunsResponse> {
        let runs = self
            .store
            .run(move |conn| list_maintenance_runs_sync(conn, limit))
            .await?;
        Ok(MaintenanceRunsResponse { runs })
    }

    /// Runs bi-directional Markdown <-> SQLite vault reconciliation (`POST /v1/reindex`).
    pub async fn reindex(&self, force: bool) -> MemoryBankResult<ReindexReport> {
        let _guard = self.vault_lock.lock().await;
        sync::sync_vault_to_sqlite(&self.vault_dir, &self.store, &self.models, force).await
    }

    /// Resolves a `pointer://...` smart pointer against the configured [`PointerResolver`]
    /// and/or backing pointer note visible to `caller_scope`.
    pub async fn resolve_pointer(
        &self,
        uri: &str,
        caller_scope: Option<&str>,
    ) -> MemoryBankResult<SmartPointer> {
        let uri_trimmed = uri.trim();
        if uri_trimmed.is_empty() {
            return Err(MemoryBankError::InvalidInput(
                "pointer uri must not be empty".to_string(),
            ));
        }
        let rows = self.store.run(load_all_nodes_sync).await?;
        let matching_note = rows.into_iter().find(|n| {
            n.pointer_uri.as_deref() == Some(uri_trimmed) && scope_allows(&n.scope, caller_scope)
        });

        let resolved = self.pointer_resolver.resolve(uri_trimmed).await;
        match (matching_note, resolved) {
            (Some(note), Some(res)) => Ok(SmartPointer {
                uri: uri_trimmed.to_string(),
                note_id: note.id,
                title: res.title,
                rel_path: note.rel_path,
                resolved_summary: Some(res.summary),
                resolved_route: res.route.or_else(|| note.routes.into_iter().next()),
                metadata: res.metadata,
            }),
            (Some(note), None) => Ok(SmartPointer {
                uri: uri_trimmed.to_string(),
                note_id: note.id,
                title: note.title,
                rel_path: note.rel_path,
                resolved_summary: Some(truncate_chars(&note.body, 240)),
                resolved_route: note.routes.into_iter().next(),
                metadata: Default::default(),
            }),
            (None, Some(res)) => Ok(SmartPointer {
                uri: uri_trimmed.to_string(),
                note_id: format!("pointer:{}", markdown::sanitize_slug(uri_trimmed)),
                title: res.title,
                rel_path: String::new(),
                resolved_summary: Some(res.summary),
                resolved_route: res.route,
                metadata: res.metadata,
            }),
            (None, None) => Err(MemoryBankError::NotFound(format!(
                "pointer '{uri_trimmed}' not found"
            ))),
        }
    }

    /// Spawns the nightly `3:15 AM` background sleep-cycle scheduler task.
    #[must_use]
    pub fn spawn_scheduler(&self, shutdown: CancellationToken) -> tokio::task::JoinHandle<()> {
        sleep::spawn_sleep_scheduler(
            self.vault_dir.clone(),
            self.store.clone(),
            self.vault_lock.clone(),
            self.config.sleep_time.clone(),
            shutdown,
        )
    }
}
