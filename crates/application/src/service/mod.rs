mod auth;
mod commands;
mod discovery_lighting;
mod domain_ops;
mod household_system;
mod integration_sync;
mod matter;
mod passkeys;
mod push;
mod types;
mod weather;

pub use integration_sync::extract_resource_telemetry_samples;
pub use types::*;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use argon2::Argon2;
use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use rand::RngCore;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, broadcast};

use sentinel_automation::AutomationEngine;
use sentinel_core::{
    ActorContext, ActorId, CommandDescriptor, DomainError, DomainEvent, DomainResult,
    PermissionScope, ResourceId,
};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, WeatherProvider};
use sentinel_storage::Store;

use crate::pwa_service::WebAuthnChallengeStore;
use crate::runtime_state::RuntimeHub;

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<DomainEvent>,
    store: Store,
    runtime: RuntimeHub,
}

impl EventBus {
    #[must_use]
    pub fn new(store: Store, runtime: RuntimeHub, capacity: usize) -> Self {
        let (tx, _) = broadcast::channel(capacity.max(64));
        Self { tx, store, runtime }
    }

    pub async fn publish(&self, event: DomainEvent) {
        if event.persist
            && let Err(err) = self.store.insert_event(&event).await
        {
            tracing::warn!(error = %err, event_type = %event.event_type, "failed to persist domain event");
        }
        self.runtime.emit_event(event.clone()).await;
        let _ = self.tx.send(event);
    }

    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<DomainEvent> {
        self.tx.subscribe()
    }

    #[must_use]
    pub fn receiver_count(&self) -> usize {
        self.tx.receiver_count()
    }
}

pub(super) struct PendingConfirmation {
    pub(super) command_name: String,
    pub(super) resource_id: Option<ResourceId>,
    pub(super) actor_id: ActorId,
    pub(super) expires_at: Instant,
}

#[derive(Clone)]
pub struct AppService {
    pub(super) store: Store,
    pub(super) registry: Arc<IntegrationRegistry>,
    pub(super) runtime: RuntimeHub,
    pub(super) events: EventBus,
    pub(super) homekit: HomeKitBridge,
    pub(super) automations: AutomationEngine,
    pub(super) commands: Arc<BTreeMap<String, CommandDescriptor>>,
    pub(super) confirmations: Arc<Mutex<HashMap<String, PendingConfirmation>>>,
    pub(super) started_at: Instant,
    pub(super) session_ttl_hours: i64,
    pub(super) house_storage: Arc<crate::house_files::HouseStorageConfig>,
    pub(super) runbook_dir: Arc<PathBuf>,
    pub(super) runbook_dir_shared: Arc<std::sync::RwLock<PathBuf>>,
    pub(super) memory_bank: Arc<crate::memory_bank_client::MemoryBankService>,
    pub(super) webauthn_challenges: Arc<WebAuthnChallengeStore>,
    pub(super) push_http: reqwest::Client,
    pub(super) weather: Arc<WeatherProvider>,
    pub(super) tv: crate::tv::TvOrchestrator,
}

impl AppService {
    #[must_use]
    pub fn new(
        store: Store,
        registry: Arc<IntegrationRegistry>,
        homekit: HomeKitBridge,
        session_ttl_hours: i64,
    ) -> Self {
        let runtime = RuntimeHub::new(1024);
        let events = EventBus::new(store.clone(), runtime.clone(), 512);
        let commands = Arc::new(commands::build_canonical_command_registry());
        let db_parent = store.database().data_dir();
        let house_storage = Arc::new(crate::house_api::default_house_storage_from_data_dir(
            &db_parent,
        ));
        let push_http = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let weather = Arc::new(WeatherProvider::new());
        let runbook_path = crate::runbook::resolve_default_runbook_dir();
        let runbook_dir_shared = Arc::new(std::sync::RwLock::new(runbook_path.clone()));
        let runbook_dir = Arc::new(runbook_path);
        let memory_bank = Arc::new(crate::memory_bank_client::MemoryBankService::new(
            &store,
            runbook_dir_shared.clone(),
            None,
        ));
        Self {
            store,
            registry,
            runtime,
            events,
            homekit,
            automations: AutomationEngine::new(),
            commands,
            confirmations: Arc::new(Mutex::new(HashMap::new())),
            started_at: Instant::now(),
            session_ttl_hours: session_ttl_hours.max(1),
            house_storage,
            runbook_dir,
            runbook_dir_shared,
            memory_bank,
            webauthn_challenges: Arc::new(WebAuthnChallengeStore::default()),
            push_http,
            weather,
            tv: crate::tv::TvOrchestrator::new(),
        }
    }

    #[must_use]
    pub fn with_house_storage(
        mut self,
        house_storage: crate::house_files::HouseStorageConfig,
    ) -> Self {
        self.house_storage = Arc::new(house_storage);
        self
    }

    #[must_use]
    pub fn with_runbook_dir(mut self, runbook_dir: PathBuf) -> Self {
        if let Ok(mut guard) = self.runbook_dir_shared.write() {
            *guard = runbook_dir.clone();
        }
        self.runbook_dir = Arc::new(runbook_dir);
        self
    }

    #[must_use]
    pub fn with_memory_bank_dir(mut self, memory_bank_dir: PathBuf) -> Self {
        self.memory_bank = Arc::new(crate::memory_bank_client::MemoryBankService::new(
            &self.store,
            self.runbook_dir_shared.clone(),
            Some(memory_bank_dir),
        ));
        self
    }

    #[must_use]
    pub fn with_memory_bank_sidecar(mut self, url: Option<String>, token: Option<String>) -> Self {
        let mut svc = (*self.memory_bank).clone();
        svc = svc.with_sidecar(url, token);
        self.memory_bank = Arc::new(svc);
        self
    }

    #[must_use]
    pub fn memory_bank(&self) -> &Arc<crate::memory_bank_client::MemoryBankService> {
        &self.memory_bank
    }

    /// Spawns the nightly sleep-cycle scheduler for the embedded Living Memory Bank engine
    /// when no external `sentinel-memoryd` sidecar URL is configured.
    pub async fn spawn_memory_bank_scheduler(
        &self,
        shutdown: tokio_util::sync::CancellationToken,
    ) -> Option<tokio::task::JoinHandle<()>> {
        match self.memory_bank.spawn_embedded_scheduler(shutdown).await {
            Ok(handle) => handle,
            Err(err) => {
                tracing::warn!(error = %err, "failed to start embedded memory bank sleep scheduler");
                None
            }
        }
    }

    #[must_use]
    pub fn runbook_dir(&self) -> PathBuf {
        (*self.runbook_dir).clone()
    }

    #[must_use]
    pub fn house_storage_config(&self) -> &crate::house_files::HouseStorageConfig {
        &self.house_storage
    }

    #[must_use]
    pub fn store(&self) -> &Store {
        &self.store
    }

    #[must_use]
    pub fn runtime(&self) -> &RuntimeHub {
        &self.runtime
    }

    #[must_use]
    pub fn events(&self) -> &EventBus {
        &self.events
    }

    #[must_use]
    pub fn tv(&self) -> &crate::tv::TvOrchestrator {
        &self.tv
    }

    #[must_use]
    pub fn registry(&self) -> &Arc<IntegrationRegistry> {
        &self.registry
    }

    #[must_use]
    pub fn homekit(&self) -> &HomeKitBridge {
        &self.homekit
    }

    #[must_use]
    pub fn automation_engine(&self) -> &AutomationEngine {
        &self.automations
    }

    #[must_use]
    pub fn weather_provider(&self) -> &Arc<WeatherProvider> {
        &self.weather
    }

    /// Hydrates the authoritative in-memory live state registry from SQLite on boot.
    pub async fn hydrate_live_state(&self) -> DomainResult<()> {
        let resources = self.store.list_resources().await.map_err(map_storage)?;
        self.runtime.hydrate_resources(&resources).await;
        if let Ok(instances) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(instances);
        }
        let bridged = self
            .store
            .list_homekit_published()
            .await
            .map(|list| list.into_iter().filter(|p| p.published).count())
            .unwrap_or(0);
        let enabled_autos = self
            .store
            .list_automations()
            .await
            .map(|list| list.into_iter().filter(|a| a.enabled).count())
            .unwrap_or(0);
        self.runtime
            .set_cached_consumer_counts(bridged, enabled_autos, self.commands.len());
        Ok(())
    }
}

pub(crate) fn is_internal_system_preference(key: &str) -> bool {
    key.starts_with("pwa.") || key == "nas_backup_config_v1"
}

pub(crate) fn is_shared_household_preference(key: &str) -> bool {
    matches!(
        key,
        "home_location"
            | "household_presence"
            | "household_presence_state"
            | "guest_wifi_schedule"
            | "climate_comfort_settings"
            | "doorbell_lcd_templates"
            | "doorbell_voice_templates"
    )
}

pub(crate) fn scoped_preference_key(actor: &ActorContext, key: &str) -> String {
    if is_shared_household_preference(key) {
        key.to_string()
    } else {
        format!("user:{}:{key}", actor.actor_id)
    }
}

pub(crate) fn require_scope(actor: &ActorContext, required: PermissionScope) -> DomainResult<()> {
    if actor.has_scope(required) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(format!(
            "actor '{}' lacks required scope '{}'",
            actor.label,
            required.as_str()
        )))
    }
}

pub(crate) fn map_storage(err: sentinel_storage::StorageError) -> DomainError {
    match err {
        sentinel_storage::StorageError::NotFound(m) => DomainError::NotFound(m),
        sentinel_storage::StorageError::Conflict(m) => DomainError::Conflict(m),
        other => DomainError::Internal(other.to_string()),
    }
}

pub(super) fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

pub(super) fn generate_secret_string(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    format!("{prefix}{}", hex::encode(bytes))
}

pub(super) fn hash_password(password: &str) -> DomainResult<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| DomainError::Internal(e.to_string()))
}

pub(super) fn verify_password(password: &str, hash: &str) -> DomainResult<()> {
    let parsed = PasswordHash::new(hash).map_err(|e| DomainError::Internal(e.to_string()))?;
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .map_err(|_| DomainError::Unauthorized("invalid credentials".into()))
}

pub(super) fn verify_dummy_password(password: &str) {
    static DUMMY_HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let hash = DUMMY_HASH.get_or_init(|| {
        hash_password("sentinel-constant-time-dummy-password-pad")
            .unwrap_or_else(|_| "$argon2id$v=19$m=19456,t=2,p=1$c2VudGluZWxkdW1teXNhbHQ$0000000000000000000000000000000000000000000".to_string())
    });
    let _ = verify_password(password, hash);
}

pub(super) fn sanitize_member_nicknames(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in raw {
        let trimmed: String = item.trim().chars().take(48).collect();
        let lower = trimmed.to_ascii_lowercase();
        if trimmed.len() >= 2 && seen.insert(lower) && out.len() < 12 {
            out.push(trimmed);
        }
    }
    out
}
