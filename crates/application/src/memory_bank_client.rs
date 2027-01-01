//! Living Memory Bank client (`MemoryBankService`) and live Sentinel [`PointerResolver`]
//! connecting `sentinel-application` to either an external `sentinel-memoryd` sidecar
//! (`SENTINEL_MEMORY_BANK_URL`) or the embedded `sentinel-memory-bank` engine fallback.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use async_trait::async_trait;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;

use sentinel_core::{ActorContext, AppContextPayload, DomainError, DomainResult, PermissionScope};
use sentinel_memory_bank::{
    AppContextEntityHint, AppContextHint, ArchiveListResponse, AssembleRequest, AssembleResponse,
    GraphResponse, HealthResponse, IngestRequest, IngestResponse, MaintenanceRunsResponse,
    MemoryBankConfig, MemoryBankEngine, MemoryBankError, MemoryListQuery, MemoryListResponse,
    MemoryNote, NeighborhoodResponse, PinRequest, PointerResolver, ReindexReport, ReindexRequest,
    ResolvedPointer, RestoreRequest, SleepCycleReport, SleepCycleRequest, SmartPointer,
};
use sentinel_storage::Store;

use crate::telemetry_obs::OBSERVABILITY_PREF_KEY;

const ASSEMBLE_SIDECAR_TIMEOUT: Duration = Duration::from_millis(1500);
const MGMT_SIDECAR_TIMEOUT: Duration = Duration::from_secs(5);

/// Resolves `pointer://runbook/...`, `pointer://house/asset/...`, and `pointer://telemetry/...`
/// smart pointers against live Sentinel data without creating an `Arc<AppService>` cycle.
#[derive(Clone)]
pub struct SentinelPointerResolver {
    store: Store,
    runbook_dir: Arc<RwLock<PathBuf>>,
}

impl SentinelPointerResolver {
    /// Creates a new live Sentinel pointer resolver backed by `store` and a shared `runbook_dir`.
    #[must_use]
    pub fn new(store: Store, runbook_dir: Arc<RwLock<PathBuf>>) -> Self {
        Self { store, runbook_dir }
    }

    async fn resolve_runbook(&self, uri: &str, slug: &str) -> Option<ResolvedPointer> {
        let clean_slug = slug.trim().trim_matches('/');
        if clean_slug.is_empty()
            || clean_slug.contains("..")
            || clean_slug.contains('/')
            || clean_slug.contains('\\')
        {
            return None;
        }
        let root = {
            let guard = self
                .runbook_dir
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.clone()
        };
        let target_slug = clean_slug.to_string();
        tokio::task::spawn_blocking(move || read_runbook_pointer_sync(&root, &target_slug))
            .await
            .ok()
            .flatten()
            .map(|(title, summary, category, matched_slug)| {
                let mut metadata = BTreeMap::new();
                metadata.insert("slug".to_string(), json!(matched_slug));
                metadata.insert("category".to_string(), json!(category));
                ResolvedPointer {
                    uri: uri.to_string(),
                    title,
                    summary,
                    route: Some(format!("/runbook?page={matched_slug}")),
                    metadata,
                }
            })
    }

    async fn resolve_house_asset(&self, uri: &str, asset_id: &str) -> Option<ResolvedPointer> {
        let id = asset_id.trim();
        if id.is_empty() {
            return None;
        }
        let asset = self.store.get_house_asset(id).await.ok()?;
        let specs = self
            .store
            .list_house_asset_specs(id)
            .await
            .unwrap_or_default();
        let tasks = self
            .store
            .list_house_maintenance_tasks(Some(id.to_string()))
            .await
            .unwrap_or_default();

        let mut parts = vec![asset.category.clone()];
        let make_model = [
            asset.manufacturer.as_deref().unwrap_or("").trim(),
            asset.model.as_deref().unwrap_or("").trim(),
        ]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
        if !make_model.is_empty() {
            parts.push(make_model);
        }
        if let Some(loc) = asset
            .location_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            parts.push(loc.to_string());
        }
        parts.push(format!(
            "{} spec{} · {} maintenance task{}",
            specs.len(),
            if specs.len() == 1 { "" } else { "s" },
            tasks.len(),
            if tasks.len() == 1 { "" } else { "s" }
        ));

        let mut metadata = BTreeMap::new();
        metadata.insert("asset_id".to_string(), json!(asset.id));
        metadata.insert("system_id".to_string(), json!(asset.system_id));
        metadata.insert("category".to_string(), json!(asset.category));
        metadata.insert("spec_count".to_string(), json!(specs.len()));
        metadata.insert("task_count".to_string(), json!(tasks.len()));
        if let Some(mfg) = &asset.manufacturer {
            metadata.insert("manufacturer".to_string(), json!(mfg));
        }
        if let Some(model) = &asset.model {
            metadata.insert("model".to_string(), json!(model));
        }

        Some(ResolvedPointer {
            uri: uri.to_string(),
            title: asset.name,
            summary: parts.join(" · "),
            route: Some(format!("/house/assets/{id}")),
            metadata,
        })
    }

    async fn resolve_telemetry(&self, uri: &str, section: &str) -> Option<ResolvedPointer> {
        let clean_section = section.trim().trim_matches('/');
        let section_key = if clean_section.is_empty() {
            "all"
        } else {
            clean_section
        };
        let obs_val = self
            .store
            .get_preference(OBSERVABILITY_PREF_KEY)
            .await
            .ok()
            .flatten();
        let prom_configured = obs_val
            .as_ref()
            .and_then(|v| v.get("prometheus_url"))
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());

        let monitors = self.store.list_uptime_monitors().await.unwrap_or_default();
        let enabled_monitors = monitors.iter().filter(|m| m.enabled).count();
        let resources = self.store.list_resources().await.unwrap_or_default();

        let (label, route) = match section_key.to_ascii_lowercase().as_str() {
            "power" | "ups" => (
                "Power & UPS Telemetry",
                "/telemetry?section=power".to_string(),
            ),
            "compute" | "hosts" => (
                "Compute Hosts Telemetry",
                "/telemetry?section=compute".to_string(),
            ),
            "network" | "wifi" => (
                "Network & Wi-Fi Telemetry",
                "/telemetry?section=network".to_string(),
            ),
            "uptime" | "monitors" => (
                "Uptime Monitors Telemetry",
                "/telemetry?section=uptime".to_string(),
            ),
            "targets" | "scrapers" => (
                "Scrape Targets Telemetry",
                "/telemetry?section=targets".to_string(),
            ),
            _ => ("Telemetry Overview", "/telemetry".to_string()),
        };

        let summary = format!(
            "{label}: Prometheus {} · {enabled_monitors}/{} uptime monitors enabled · {} tracked devices",
            if prom_configured {
                "configured"
            } else {
                "not configured"
            },
            monitors.len(),
            resources.len()
        );

        let mut metadata = BTreeMap::new();
        metadata.insert("section".to_string(), json!(section_key));
        metadata.insert("prometheus_configured".to_string(), json!(prom_configured));
        metadata.insert("uptime_monitors_total".to_string(), json!(monitors.len()));
        metadata.insert(
            "uptime_monitors_enabled".to_string(),
            json!(enabled_monitors),
        );
        metadata.insert("resources_total".to_string(), json!(resources.len()));

        Some(ResolvedPointer {
            uri: uri.to_string(),
            title: label.to_string(),
            summary,
            route: Some(route),
            metadata,
        })
    }
}

#[async_trait]
impl PointerResolver for SentinelPointerResolver {
    async fn resolve(&self, uri: &str) -> Option<ResolvedPointer> {
        let trimmed = uri.trim();
        if let Some(slug) = trimmed.strip_prefix("pointer://runbook/") {
            return self.resolve_runbook(trimmed, slug).await;
        }
        if let Some(asset_id) = trimmed.strip_prefix("pointer://house/asset/") {
            return self.resolve_house_asset(trimmed, asset_id).await;
        }
        if let Some(section) = trimmed.strip_prefix("pointer://telemetry/") {
            return self.resolve_telemetry(trimmed, section).await;
        }
        None
    }
}

/// Coordinates Living Memory Bank operations across the optional `sentinel-memoryd` HTTP sidecar
/// (`SENTINEL_MEMORY_BANK_URL`) and the embedded `MemoryBankEngine` fallback.
#[derive(Clone)]
pub struct MemoryBankService {
    sidecar_url: Option<String>,
    sidecar_token: Option<String>,
    vault_dir: PathBuf,
    fallback_vault_dir: Option<PathBuf>,
    _ephemeral_tempdir: Option<Arc<tempfile::TempDir>>,
    http: reqwest::Client,
    pointer_resolver: Arc<dyn PointerResolver>,
    embedded: Arc<OnceCell<Arc<MemoryBankEngine>>>,
}

impl MemoryBankService {
    /// Creates a new [`MemoryBankService`] for an `AppService` instance.
    ///
    /// When `store.database().path() == Path::new(":memory:")` and neither `explicit_vault_dir`
    /// nor `SENTINEL_MEMORY_BANK_DIR` is set, allocates an isolated ephemeral `tempfile::TempDir`
    /// shared across `AppService` clones so parallel `cargo test` suites never race.
    #[must_use]
    pub fn new(
        store: &Store,
        runbook_dir: Arc<RwLock<PathBuf>>,
        explicit_vault_dir: Option<PathBuf>,
    ) -> Self {
        let sidecar_url = env_non_empty("SENTINEL_MEMORY_BANK_URL")
            .map(|u| u.trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty());
        let sidecar_token = env_non_empty("SENTINEL_MEMORY_TOKEN");

        let db_path = store.database().path().to_path_buf();
        let is_in_memory = db_path == Path::new(":memory:");

        let (vault_dir, fallback_vault_dir, ephemeral_tempdir) = if let Some(dir) =
            explicit_vault_dir
        {
            let fb = if is_in_memory {
                None
            } else {
                Some(store.database().data_dir().join("memory-bank"))
            };
            (dir, fb, None)
        } else if let Some(env_dir) = env_non_empty("SENTINEL_MEMORY_BANK_DIR") {
            let fb = if is_in_memory {
                None
            } else {
                Some(store.database().data_dir().join("memory-bank"))
            };
            (PathBuf::from(env_dir), fb, None)
        } else if is_in_memory {
            match tempfile::Builder::new()
                .prefix("sentinel-memory-bank-")
                .tempdir()
            {
                Ok(td) => {
                    let path = td.path().to_path_buf();
                    (path, None, Some(Arc::new(td)))
                }
                Err(err) => {
                    tracing::warn!(error = %err, "failed to allocate ephemeral memory-bank tempdir");
                    let path = std::env::temp_dir()
                        .join(format!("sentinel-memory-bank-{}", uuid::Uuid::new_v4()));
                    (path, None, None)
                }
            }
        } else {
            (store.database().data_dir().join("memory-bank"), None, None)
        };

        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_millis(1000))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let pointer_resolver: Arc<dyn PointerResolver> =
            Arc::new(SentinelPointerResolver::new(store.clone(), runbook_dir));

        Self {
            sidecar_url,
            sidecar_token,
            vault_dir,
            fallback_vault_dir,
            _ephemeral_tempdir: ephemeral_tempdir,
            http,
            pointer_resolver,
            embedded: Arc::new(OnceCell::new()),
        }
    }

    /// Overrides sidecar URL and bearer token (primarily for deterministic tests).
    #[must_use]
    pub fn with_sidecar(mut self, url: Option<String>, token: Option<String>) -> Self {
        self.sidecar_url = url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty());
        self.sidecar_token = token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        self
    }

    /// Returns the configured sidecar base URL, if any.
    #[must_use]
    pub fn sidecar_url(&self) -> Option<&str> {
        self.sidecar_url.as_deref()
    }

    /// Returns true when an external `sentinel-memoryd` URL is configured.
    #[must_use]
    pub fn is_sidecar_configured(&self) -> bool {
        self.sidecar_url.is_some()
    }

    /// Returns the resolved embedded fallback vault directory.
    #[must_use]
    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    /// Lazily opens and caches the embedded [`MemoryBankEngine`] with live [`SentinelPointerResolver`].
    async fn embedded_engine(&self) -> DomainResult<Arc<MemoryBankEngine>> {
        self.embedded
            .get_or_try_init(|| async {
                let mut cfg = MemoryBankConfig::from_env().unwrap_or_default();
                cfg.vault_dir = self.vault_dir.clone();
                cfg.fallback_vault_dir = self.fallback_vault_dir.clone();
                cfg.db_path = None;
                let engine =
                    MemoryBankEngine::open_with_resolver(cfg, self.pointer_resolver.clone())
                        .await
                        .map_err(map_mb_error)?;
                Ok(Arc::new(engine))
            })
            .await
            .cloned()
    }

    /// Spawns the nightly `3:15 AM` sleep scheduler for the embedded engine when no external
    /// sidecar is configured.
    pub async fn spawn_embedded_scheduler(
        &self,
        shutdown: CancellationToken,
    ) -> DomainResult<Option<tokio::task::JoinHandle<()>>> {
        if self.sidecar_url.is_some() {
            return Ok(None);
        }
        let engine = self.embedded_engine().await?;
        Ok(Some(engine.spawn_scheduler(shutdown)))
    }

    /// Executes Ribosome / Librarian context assembly (`POST /v1/assemble`), preferring the
    /// configured sidecar (`1.5s` timeout) and falling back transparently to the embedded engine.
    /// Returns `(AssembleResponse, source_label)` where `source_label` is `"sidecar"` or `"embedded"`.
    pub async fn assemble(
        &self,
        query: &str,
        app_context: Option<&AppContextPayload>,
        caller_scope: Option<&str>,
        token_budget: usize,
    ) -> DomainResult<(AssembleResponse, String)> {
        let req = AssembleRequest {
            query: query.to_string(),
            app_context: app_context.map(to_app_context_hint),
            active_entities: app_context
                .map(AppContextPayload::entity_tokens)
                .unwrap_or_default(),
            scope: caller_scope.map(ToString::to_string),
            token_budget: Some(token_budget),
            max_hops: Some(2),
            limit: Some(12),
        };

        if let Some(base) = &self.sidecar_url {
            match self
                .sidecar_post::<AssembleRequest, AssembleResponse>(
                    base,
                    "/v1/assemble",
                    &req,
                    ASSEMBLE_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok((resp, "sidecar".to_string())),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(
                        error = %err,
                        sidecar = %base,
                        "memory bank sidecar unreachable for assemble; falling back to embedded engine"
                    );
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        let resp = engine.assemble(&req).await.map_err(map_mb_error)?;
        Ok((resp, "embedded".to_string()))
    }

    /// Distills and ingests durable memories after a chat turn (`POST /v1/ingest`).
    pub async fn ingest(
        &self,
        actor: &ActorContext,
        user_text: &str,
        assistant_text: Option<&str>,
        app_context: Option<&AppContextPayload>,
        source: &str,
    ) -> DomainResult<IngestResponse> {
        let scope = if actor.scopes.contains(&PermissionScope::Admin) {
            "household".to_string()
        } else {
            format!("actor:{}", actor.actor_id)
        };
        let req = IngestRequest {
            user_text: user_text.to_string(),
            assistant_text: assistant_text.map(ToString::to_string),
            app_context: app_context.map(to_app_context_hint),
            scope: Some(scope),
            explicit_items: Vec::new(),
            source: Some(source.to_string()),
        };

        if let Some(base) = &self.sidecar_url {
            match self
                .sidecar_post::<IngestRequest, IngestResponse>(
                    base,
                    "/v1/ingest",
                    &req,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(
                        error = %err,
                        sidecar = %base,
                        "memory bank sidecar unreachable for ingest; falling back to embedded engine"
                    );
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine.ingest(&req).await.map_err(map_mb_error)
    }

    /// Returns Memory Bank health telemetry and active mode (`"sidecar"` or `"embedded"`).
    pub async fn health(&self) -> DomainResult<(HealthResponse, String)> {
        if let Some(base) = &self.sidecar_url {
            match self
                .sidecar_get::<HealthResponse>(base, "/v1/health", MGMT_SIDECAR_TIMEOUT)
                .await
            {
                Ok(resp) => return Ok((resp, "sidecar".to_string())),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(
                        error = %err,
                        sidecar = %base,
                        "memory bank sidecar unreachable for health; falling back to embedded engine"
                    );
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        let health = engine.health().await.map_err(map_mb_error)?;
        Ok((health, "embedded".to_string()))
    }

    /// Lists memory notes visible to `query.scope`.
    pub async fn list_memories(&self, query: &MemoryListQuery) -> DomainResult<MemoryListResponse> {
        if let Some(base) = &self.sidecar_url {
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(s) = query.status {
                params.push(("status", s.as_str().to_string()));
            }
            if let Some(k) = query.kind {
                params.push(("kind", k.as_str().to_string()));
            }
            if let Some(ref q) = query.q
                && !q.trim().is_empty()
            {
                params.push(("q", q.clone()));
            }
            if let Some(ref sc) = query.scope
                && !sc.trim().is_empty()
            {
                params.push(("scope", sc.clone()));
            }
            if let Some(lim) = query.limit {
                params.push(("limit", lim.to_string()));
            }
            match self
                .sidecar_get_query::<MemoryListResponse>(
                    base,
                    "/v1/memories",
                    &params,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar list_memories failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine.list_memories(query).await.map_err(map_mb_error)
    }

    /// Retrieves a single full memory note by ID, enforcing `caller_scope`.
    pub async fn get_memory(
        &self,
        id: &str,
        caller_scope: Option<&str>,
    ) -> DomainResult<MemoryNote> {
        if let Some(base) = &self.sidecar_url {
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sc) = caller_scope {
                params.push(("scope", sc.to_string()));
            }
            let path = format!("/v1/memories/{}", encode_path_segment(id));
            match self
                .sidecar_get_query::<MemoryNote>(base, &path, &params, MGMT_SIDECAR_TIMEOUT)
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar get_memory failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .get_memory(id, caller_scope)
            .await
            .map_err(map_mb_error)
    }

    /// Pins or unpins a memory note while enforcing `caller_scope`.
    pub async fn pin_memory(
        &self,
        id: &str,
        pinned: bool,
        caller_scope: Option<&str>,
    ) -> DomainResult<MemoryNote> {
        if let Some(base) = &self.sidecar_url {
            let path = format!("/v1/memories/{}/pin", encode_path_segment(id));
            let body = PinRequest {
                pinned,
                caller_scope: caller_scope.map(ToString::to_string),
            };
            match self
                .sidecar_post::<PinRequest, MemoryNote>(base, &path, &body, MGMT_SIDECAR_TIMEOUT)
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar pin_memory failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .pin_memory(id, pinned, caller_scope)
            .await
            .map_err(map_mb_error)
    }

    /// Restores an archived (or superseded) memory note back to active (or pinned) retrieval.
    pub async fn restore_memory(
        &self,
        id: &str,
        pin: bool,
        caller_scope: Option<&str>,
    ) -> DomainResult<MemoryNote> {
        if let Some(base) = &self.sidecar_url {
            let path = format!("/v1/memories/{}/restore", encode_path_segment(id));
            let body = RestoreRequest {
                pin: Some(pin),
                caller_scope: caller_scope.map(ToString::to_string),
            };
            match self
                .sidecar_post::<RestoreRequest, MemoryNote>(
                    base,
                    &path,
                    &body,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar restore_memory failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .restore_memory(id, pin, caller_scope)
            .await
            .map_err(map_mb_error)
    }

    /// Lists archived memory notes visible to `caller_scope`.
    pub async fn list_archive(
        &self,
        caller_scope: Option<&str>,
    ) -> DomainResult<ArchiveListResponse> {
        if let Some(base) = &self.sidecar_url {
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sc) = caller_scope {
                params.push(("scope", sc.to_string()));
            }
            match self
                .sidecar_get_query::<ArchiveListResponse>(
                    base,
                    "/v1/archive",
                    &params,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar list_archive failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .list_archive(caller_scope)
            .await
            .map_err(map_mb_error)
    }

    /// Returns visible knowledge graph nodes and edges.
    pub async fn graph(
        &self,
        include_archived: bool,
        caller_scope: Option<&str>,
        limit: usize,
    ) -> DomainResult<GraphResponse> {
        if let Some(base) = &self.sidecar_url {
            let mut params = vec![
                ("include_archived", include_archived.to_string()),
                ("limit", limit.to_string()),
            ];
            if let Some(sc) = caller_scope {
                params.push(("scope", sc.to_string()));
            }
            match self
                .sidecar_get_query::<GraphResponse>(
                    base,
                    "/v1/graph",
                    &params,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar graph failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .graph(include_archived, caller_scope, limit)
            .await
            .map_err(map_mb_error)
    }

    /// Returns the 1–2 hop graph neighborhood around `center_id`.
    pub async fn graph_neighborhood(
        &self,
        center_id: &str,
        hops: u8,
        caller_scope: Option<&str>,
    ) -> DomainResult<NeighborhoodResponse> {
        if let Some(base) = &self.sidecar_url {
            let mut params = vec![("hops", hops.to_string())];
            if let Some(sc) = caller_scope {
                params.push(("scope", sc.to_string()));
            }
            let path = format!("/v1/graph/neighborhood/{}", encode_path_segment(center_id));
            match self
                .sidecar_get_query::<NeighborhoodResponse>(
                    base,
                    &path,
                    &params,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar graph_neighborhood failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine
            .graph_neighborhood(center_id, hops, caller_scope)
            .await
            .map_err(map_mb_error)
    }

    /// Triggers a sleep-cycle maintenance pass.
    pub async fn sleep_cycle(&self, dry_run: bool) -> DomainResult<SleepCycleReport> {
        let req = SleepCycleRequest {
            dry_run: Some(dry_run),
            trigger_source: Some("manual".to_string()),
        };
        if let Some(base) = &self.sidecar_url {
            match self
                .sidecar_post::<SleepCycleRequest, SleepCycleReport>(
                    base,
                    "/v1/maintenance/sleep-cycle",
                    &req,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar sleep_cycle failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine.sleep_cycle(&req).await.map_err(map_mb_error)
    }

    /// Lists recorded sleep-cycle maintenance runs.
    pub async fn maintenance_runs(&self, limit: usize) -> DomainResult<MaintenanceRunsResponse> {
        if let Some(base) = &self.sidecar_url {
            let params = vec![("limit", limit.to_string())];
            match self
                .sidecar_get_query::<MaintenanceRunsResponse>(
                    base,
                    "/v1/maintenance/runs",
                    &params,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar maintenance_runs failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine.maintenance_runs(limit).await.map_err(map_mb_error)
    }

    /// Runs bi-directional Markdown <-> SQLite vault reconciliation (`POST /v1/reindex`).
    pub async fn reindex(&self, force: bool) -> DomainResult<ReindexReport> {
        let req = ReindexRequest { force: Some(force) };
        if let Some(base) = &self.sidecar_url {
            match self
                .sidecar_post::<ReindexRequest, ReindexReport>(
                    base,
                    "/v1/reindex",
                    &req,
                    MGMT_SIDECAR_TIMEOUT,
                )
                .await
            {
                Ok(resp) => return Ok(resp),
                Err(SidecarCallError::TransportOrServer(err)) => {
                    tracing::warn!(error = %err, "sidecar reindex failed; falling back to embedded");
                }
                Err(SidecarCallError::Domain(err)) => return Err(err),
            }
        }

        let engine = self.embedded_engine().await?;
        engine.reindex(force).await.map_err(map_mb_error)
    }

    /// Resolves a smart pointer URI via the embedded engine/live Sentinel resolver.
    pub async fn resolve_pointer(
        &self,
        uri: &str,
        caller_scope: Option<&str>,
    ) -> DomainResult<SmartPointer> {
        let engine = self.embedded_engine().await?;
        engine
            .resolve_pointer(uri, caller_scope)
            .await
            .map_err(map_mb_error)
    }

    async fn sidecar_get<R: DeserializeOwned>(
        &self,
        base: &str,
        path: &str,
        timeout: Duration,
    ) -> Result<R, SidecarCallError> {
        self.sidecar_get_query(base, path, &[], timeout).await
    }

    async fn sidecar_get_query<R: DeserializeOwned>(
        &self,
        base: &str,
        path: &str,
        query: &[(&str, String)],
        timeout: Duration,
    ) -> Result<R, SidecarCallError> {
        let url = format!("{base}{path}");
        let mut req = self.http.get(&url).timeout(timeout);
        if !query.is_empty() {
            req = req.query(query);
        }
        if let Some(tok) = &self.sidecar_token {
            req = req.bearer_auth(tok);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| SidecarCallError::TransportOrServer(e.to_string()))?;
        decode_sidecar_response(resp).await
    }

    async fn sidecar_post<B: Serialize, R: DeserializeOwned>(
        &self,
        base: &str,
        path: &str,
        body: &B,
        timeout: Duration,
    ) -> Result<R, SidecarCallError> {
        let url = format!("{base}{path}");
        let mut req = self.http.post(&url).timeout(timeout).json(body);
        if let Some(tok) = &self.sidecar_token {
            req = req.bearer_auth(tok);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| SidecarCallError::TransportOrServer(e.to_string()))?;
        decode_sidecar_response(resp).await
    }
}

enum SidecarCallError {
    TransportOrServer(String),
    Domain(DomainError),
}

async fn decode_sidecar_response<R: DeserializeOwned>(
    resp: reqwest::Response,
) -> Result<R, SidecarCallError> {
    let status = resp.status();
    if status.is_success() {
        return resp.json::<R>().await.map_err(|e| {
            SidecarCallError::TransportOrServer(format!("invalid sidecar JSON: {e}"))
        });
    }

    let body_text = resp.text().await.unwrap_or_default();
    let message = serde_json::from_str::<serde_json::Value>(&body_text)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.as_str())
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| {
            if body_text.trim().is_empty() {
                format!("HTTP {status}")
            } else {
                body_text.chars().take(240).collect()
            }
        });

    match status {
        reqwest::StatusCode::BAD_REQUEST => {
            Err(SidecarCallError::Domain(DomainError::Validation(message)))
        }
        reqwest::StatusCode::UNAUTHORIZED => {
            Err(SidecarCallError::Domain(DomainError::Unauthorized(message)))
        }
        reqwest::StatusCode::FORBIDDEN => {
            Err(SidecarCallError::Domain(DomainError::Forbidden(message)))
        }
        reqwest::StatusCode::NOT_FOUND => {
            Err(SidecarCallError::Domain(DomainError::NotFound(message)))
        }
        _ => Err(SidecarCallError::TransportOrServer(format!(
            "HTTP {status}: {message}"
        ))),
    }
}

/// Converts a shared [`AppContextPayload`] into a sanitized [`AppContextHint`].
#[must_use]
pub fn to_app_context_hint(ctx: &AppContextPayload) -> AppContextHint {
    let clean = ctx.sanitized();
    AppContextHint {
        route: clean.route,
        page_label: clean.page_label,
        entity: clean.entity.map(|ent| AppContextEntityHint {
            kind: ent.kind.as_str().to_string(),
            id: ent.id,
            label: ent.label,
            subtitle: ent.subtitle,
            metadata: ent.metadata,
        }),
    }
}

fn map_mb_error(err: MemoryBankError) -> DomainError {
    match err {
        MemoryBankError::InvalidInput(m) | MemoryBankError::InvalidPath(m) => {
            DomainError::Validation(m)
        }
        MemoryBankError::NotFound(m) => DomainError::NotFound(m),
        MemoryBankError::Forbidden(m) => DomainError::Forbidden(m),
        other => DomainError::Internal(other.to_string()),
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(*b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn read_runbook_pointer_sync(
    root: &Path,
    target_slug: &str,
) -> Option<(String, String, String, String)> {
    let canon_root = std::fs::canonicalize(root).ok()?;
    let entries = std::fs::read_dir(&canon_root).ok()?;
    let target_lower = target_slug.to_ascii_lowercase();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if fname.starts_with('.') || fname.starts_with('#') || fname.starts_with('@') {
            continue;
        }
        if !fname.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        // Verify canonical path stays within runbook root.
        let Ok(canon_file) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canon_file.starts_with(&canon_root)
            || canon_file
                .components()
                .any(|c| matches!(c, Component::ParentDir))
        {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&canon_file) else {
            continue;
        };
        let (title, slug, category, summary, body) = parse_runbook_frontmatter(fname, &raw);
        if slug.to_ascii_lowercase() == target_lower
            || fname
                .trim_end_matches(".md")
                .eq_ignore_ascii_case(&target_lower)
        {
            let resolved_summary = if !summary.trim().is_empty() {
                summary
            } else {
                let first_line = body
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty() && !l.starts_with('#'))
                    .unwrap_or("");
                first_line.chars().take(200).collect()
            };
            return Some((title, resolved_summary, category, slug));
        }
    }
    None
}

fn parse_runbook_frontmatter(fname: &str, raw: &str) -> (String, String, String, String, String) {
    let default_slug = if fname.eq_ignore_ascii_case("README.md") {
        "home".to_string()
    } else {
        let stem = fname.trim_end_matches(".md");
        stem.split_once('-')
            .filter(|(prefix, _)| prefix.chars().all(|c| c.is_ascii_digit()))
            .map_or_else(|| stem.to_string(), |(_, rest)| rest.to_string())
            .to_ascii_lowercase()
    };

    let mut title = default_slug.replace('-', " ");
    let mut slug = default_slug;
    let mut category = "Operations".to_string();
    let mut summary = String::new();
    let mut body = raw.to_string();

    let normalized = raw.replace("\r\n", "\n");
    if let Some(after_open) = normalized.strip_prefix("---\n")
        && let Some(end_idx) = after_open.find("\n---\n")
    {
        let fm = &after_open[..end_idx];
        body = after_open[end_idx + 5..].to_string();
        for line in fm.lines() {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim().trim_matches(['"', '\'']).to_string();
            if val.is_empty() {
                continue;
            }
            match key {
                "title" => title = val,
                "slug" => slug = val,
                "category" => category = val,
                "summary" => summary = val,
                _ => {}
            }
        }
    }
    (title, slug, category, summary, body)
}
