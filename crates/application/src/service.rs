use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use argon2::Argon2;
use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, broadcast};
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_automation::{AutomationCommandInvoker, AutomationEngine};
use sentinel_core::{
    ALL_ROLE_SECTIONS, AccessTokenSummary, ActorContext, ActorId, AppleHomeMode,
    AutomationDefinition, AutomationId, AutomationRun, AutomationRunStatus, AutomationStatsSummary,
    CapabilityKind, CommandDescriptor, CommandExecution, CommandExecutionId, CommandRequest,
    CommandStatus, CorrelationId, DiscoveredNetworkDevice, DomainError, DomainEvent, DomainResult,
    DryRunResult, EventSeverity, HouseObservation, IntegrationDescriptor, IntegrationHealthStatus,
    IntegrationInstance, IntegrationInstanceId, LiveResourceState, PermissionScope, Relationship,
    RelationshipId, RelationshipKind, Resource, ResourceHealth, ResourceId, ResourceKind,
    RoleDefinition, RuntimeIntrospection, Space, SpaceId, SpaceKind, TokenId, TransportKind,
    TrustState,
};
use sentinel_homekit::{HomeKitBridge, HomeKitMediaDelegate, HomeKitStatus, recommended_category};
use sentinel_integrations::{CameraTimelineEvent, IntegrationRegistry};
use sentinel_storage::{
    AdminUserRecord, AuditRecord, DatabaseDiagnostics, HomeKitPairingRecord,
    HomeKitPublishedAccessory, PushSubscriptionRecord, SessionRecord, Store, redact_json,
};

use crate::pwa_service::{
    self, FinishPasskeyLoginRequest, FinishPasskeyRegisterRequest, PasskeyChallengeResponse,
    PasskeySummary, PushDispatchReport, PushNotificationAction, PushNotificationPayload,
    PushSubscriptionSummary, SubscribePushRequest, VapidPublicKeyResponse, WebAuthnChallengeStore,
};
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

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreatedToken {
    pub summary: AccessTokenSummary,
    /// Returned only once at creation time.
    pub plaintext_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthSessionInfo {
    pub user_id: ActorId,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub csrf_token: String,
    pub scopes: Vec<PermissionScope>,
    pub expires_at: DateTime<Utc>,
    pub role_id: String,
    pub role_name: String,
    pub role_color: String,
    pub allowed_sections: Vec<String>,
    pub real_role_id: String,
    pub real_role_name: String,
    pub can_impersonate: bool,
    pub impersonating_role_id: Option<String>,
    pub impersonating_role_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UserAccountSummary {
    pub id: ActorId,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub role_id: String,
    pub role_name: String,
    pub role_color: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub active_sessions: i64,
    pub is_current_user: bool,
}

pub const HOUSEHOLD_MEMBER_PROFILES_PREF_KEY: &str = "household_member_profiles";
pub const HOUSEHOLD_ACCOUNT_NICKNAMES_PREF_KEY: &str = "household_account_nicknames";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredHouseholdProfile {
    pub id: String,
    pub name: String,
    #[serde(default = "default_member_kind_child")]
    pub member_kind: String,
    #[serde(default)]
    pub nicknames: Vec<String>,
    #[serde(default)]
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub room_hint: Option<String>,
    pub created_at: DateTime<Utc>,
}

fn default_member_kind_child() -> String {
    "child".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HouseholdMemberSummary {
    pub id: String,
    pub name: String,
    pub username: Option<String>,
    /// `"account"` | `"child"` | `"family"` | `"pet"` | `"guest"`
    pub member_kind: String,
    pub has_account: bool,
    pub role_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub nicknames: Vec<String>,
    pub room_hint: Option<String>,
    #[serde(default)]
    pub assigned_resource_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveHouseholdMemberRequest {
    pub name: String,
    #[serde(default = "default_member_kind_child")]
    pub member_kind: String,
    #[serde(default)]
    pub nicknames: Vec<String>,
    #[serde(default)]
    pub avatar_emoji: Option<String>,
    #[serde(default)]
    pub room_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateResourceAssignmentRequest {
    #[serde(default)]
    pub assigned_user_ids: Vec<String>,
    #[serde(default)]
    pub custom_aliases: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserProfileRequest {
    pub username: Option<String>,
    pub display_name: Option<String>,
    /// `None` keeps existing avatar; `Some("")` removes it; `Some("data:image/...")` sets it.
    pub avatar_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RoleSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub scopes: Vec<PermissionScope>,
    pub allowed_sections: Vec<String>,
    pub is_system: bool,
    pub user_count: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveRoleRequest {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_role_color")]
    pub color: String,
    pub scopes: Vec<PermissionScope>,
    pub allowed_sections: Vec<String>,
}

fn default_role_color() -> String {
    "accent".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SecurityPosture {
    pub default_deny_enforced: bool,
    pub vault_encrypted_at_rest: bool,
    pub resources_by_trust: BTreeMap<String, usize>,
    pub active_tokens: usize,
    pub revoked_tokens: usize,
    pub policy_violations_recent: usize,
    pub quarantined_resources: usize,
    pub privileged_commands_recent: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SystemDiagnostics {
    pub version: String,
    pub uptime_seconds: u64,
    pub database: DatabaseHealthSummary,
    pub event_bus_subscribers: usize,
    pub integrations_total: usize,
    pub integrations_healthy: usize,
    pub resources_total: usize,
    pub homekit_bridged_count: usize,
    pub apple_home_native_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DatabaseHealthSummary {
    pub path: String,
    pub journal_mode: String,
    pub integrity: String,
    pub file_size_bytes: u64,
}

impl From<DatabaseDiagnostics> for DatabaseHealthSummary {
    fn from(d: DatabaseDiagnostics) -> Self {
        Self {
            path: d.path,
            journal_mode: d.journal_mode,
            integrity: d.integrity,
            file_size_bytes: d.file_size_bytes,
        }
    }
}

struct PendingConfirmation {
    command_name: String,
    resource_id: Option<ResourceId>,
    actor_id: ActorId,
    expires_at: Instant,
}

#[derive(Clone)]
pub struct AppService {
    store: Store,
    registry: Arc<IntegrationRegistry>,
    runtime: RuntimeHub,
    events: EventBus,
    homekit: HomeKitBridge,
    automations: AutomationEngine,
    commands: Arc<BTreeMap<String, CommandDescriptor>>,
    confirmations: Arc<Mutex<HashMap<String, PendingConfirmation>>>,
    started_at: Instant,
    session_ttl_hours: i64,
    house_storage: Arc<crate::house_files::HouseStorageConfig>,
    webauthn_challenges: Arc<WebAuthnChallengeStore>,
    push_http: reqwest::Client,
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
        let commands = Arc::new(build_canonical_command_registry());
        let db_parent = store.database().data_dir();
        let house_storage = Arc::new(crate::house_api::default_house_storage_from_data_dir(
            &db_parent,
        ));
        let push_http = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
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
            webauthn_challenges: Arc::new(WebAuthnChallengeStore::default()),
            push_http,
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

    /// Hydrates the authoritative in-memory live state registry from SQLite on boot.
    pub async fn hydrate_live_state(&self) -> DomainResult<()> {
        let resources = self.store.list_resources().await.map_err(map_storage)?;
        self.runtime.hydrate_resources(&resources).await;
        Ok(())
    }

    // ==================== AUTHENTICATION, ROLES & TOKENS ====================

    async fn resolve_role_or_fallback(&self, role_id: &str) -> DomainResult<RoleDefinition> {
        if let Some(role) = self
            .store
            .find_role(role_id.to_string())
            .await
            .map_err(map_storage)?
        {
            return Ok(role);
        }
        if role_id == "admin" {
            let now = Utc::now();
            return Ok(RoleDefinition {
                id: "admin".into(),
                name: "Admin".into(),
                description: "Full household administrator".into(),
                color: "accent".into(),
                scopes: PermissionScope::all().into_iter().collect(),
                allowed_sections: ALL_ROLE_SECTIONS.iter().map(|s| (*s).to_string()).collect(),
                is_system: true,
                created_at: now,
                updated_at: now,
            });
        }
        if let Some(viewer) = self
            .store
            .find_role("viewer".to_string())
            .await
            .map_err(map_storage)?
        {
            return Ok(viewer);
        }
        let now = Utc::now();
        Ok(RoleDefinition {
            id: "viewer".into(),
            name: "Viewer".into(),
            description: "Read-only access".into(),
            color: "neutral".into(),
            scopes: vec![PermissionScope::Observe],
            allowed_sections: vec!["home".into(), "themes".into()],
            is_system: true,
            created_at: now,
            updated_at: now,
        })
    }

    async fn build_session_context(
        &self,
        user: &AdminUserRecord,
        sess: &SessionRecord,
    ) -> DomainResult<(ActorContext, AuthSessionInfo)> {
        let real_role = self.resolve_role_or_fallback(&user.role_id).await?;
        let can_impersonate = real_role.has_scope(PermissionScope::Admin);

        let (effective_role, impersonating_role_id, impersonating_role_name) = if can_impersonate
            && let Some(ref target_id) = sess.impersonating_role_id
            && target_id != &real_role.id
        {
            if let Some(target_role) = self
                .store
                .find_role(target_id.clone())
                .await
                .map_err(map_storage)?
            {
                let tid = target_role.id.clone();
                let tname = target_role.name.clone();
                (target_role, Some(tid), Some(tname))
            } else {
                (real_role.clone(), None, None)
            }
        } else {
            (real_role.clone(), None, None)
        };

        let effective_scopes: BTreeSet<PermissionScope> =
            if effective_role.has_scope(PermissionScope::Admin) {
                PermissionScope::all()
            } else {
                effective_role.scope_set()
            };
        let effective_sections = if effective_role.has_scope(PermissionScope::Admin) {
            ALL_ROLE_SECTIONS.iter().map(|s| (*s).to_string()).collect()
        } else {
            effective_role.allowed_sections.clone()
        };

        let linked_device = self
            .store
            .find_linked_device_by_session_hash(sess.token_hash.clone())
            .await
            .ok()
            .flatten();

        let actor = ActorContext {
            actor_id: user.id,
            label: match &impersonating_role_name {
                Some(rname) => format!("{} (inspecting:{})", user.username, rname),
                None => user.username.clone(),
            },
            transport: TransportKind::Dashboard,
            scopes: effective_scopes.clone(),
            role_id: Some(effective_role.id.clone()),
            device_id: linked_device.map(|d| d.id),
            client_ip: None,
        };
        let info = AuthSessionInfo {
            user_id: user.id,
            username: user.username.clone(),
            display_name: user.display_name.clone(),
            avatar_data_url: user.avatar_data_url.clone(),
            csrf_token: sess.csrf_token.clone(),
            scopes: effective_scopes.into_iter().collect(),
            expires_at: sess.expires_at,
            role_id: effective_role.id,
            role_name: effective_role.name,
            role_color: effective_role.color,
            allowed_sections: effective_sections,
            real_role_id: real_role.id,
            real_role_name: real_role.name,
            can_impersonate,
            impersonating_role_id,
            impersonating_role_name,
        };
        Ok((actor, info))
    }

    pub async fn has_admin_user(&self) -> DomainResult<bool> {
        let count = self.store.count_admin_users().await.map_err(map_storage)?;
        Ok(count > 0)
    }

    pub async fn bootstrap_admin(&self, username: &str, password: &str) -> DomainResult<()> {
        if username.trim().len() < 3 || password.len() < 8 {
            return Err(DomainError::Validation(
                "username must be >= 3 chars and password >= 8 chars".into(),
            ));
        }
        if self.has_admin_user().await? {
            return Err(DomainError::Conflict(
                "admin user already initialized".into(),
            ));
        }
        let hash = hash_password(password)?;
        self.store
            .create_admin_user(username.trim().to_string(), hash, "admin".to_string())
            .await
            .map_err(map_storage)?;
        Ok(())
    }

    pub async fn login_admin(
        &self,
        username: &str,
        password: &str,
    ) -> DomainResult<(String, AuthSessionInfo)> {
        self.login_admin_with_ip(username, password, None).await
    }

    pub async fn login_admin_with_ip(
        &self,
        username: &str,
        password: &str,
        client_ip: Option<String>,
    ) -> DomainResult<(String, AuthSessionInfo)> {
        let clean_name = username.trim().to_string();
        let Some(user) = self
            .store
            .find_admin_user(clean_name.clone())
            .await
            .map_err(map_storage)?
        else {
            // Constant-time Argon2id padding so unknown usernames cannot be distinguished
            // from valid usernames via response-time side channels.
            verify_dummy_password(password);
            let anon = ActorContext {
                actor_id: ActorId::new(),
                label: if clean_name.is_empty() {
                    "unknown".into()
                } else {
                    clean_name.clone()
                },
                transport: TransportKind::Dashboard,
                scopes: Default::default(),
                role_id: None,
                device_id: None,
                client_ip: client_ip.clone(),
            };
            self.record_audit(
                &anon,
                "auth.login_failed",
                "user",
                None,
                "failed",
                CorrelationId::new(),
                json!({"username": clean_name, "reason": "unknown_user", "client_ip": client_ip}),
            )
            .await;
            return Err(DomainError::Unauthorized("invalid credentials".into()));
        };

        // Enforce per-user Passkey-Only mode when enabled (only if at least one passkey exists)
        if self.is_user_passkey_only(user.id).await {
            let passkeys = self
                .store
                .list_user_passkeys(Some(user.id))
                .await
                .unwrap_or_default();
            if !passkeys.is_empty() {
                let actor = ActorContext {
                    actor_id: user.id,
                    label: user.username.clone(),
                    transport: TransportKind::Dashboard,
                    scopes: Default::default(),
                    role_id: Some(user.role_id.clone()),
                    device_id: None,
                    client_ip: client_ip.clone(),
                };
                self.record_audit(
                    &actor,
                    "auth.login_failed",
                    "user",
                    Some(user.id.to_string()),
                    "failed",
                    CorrelationId::new(),
                    json!({"username": user.username, "reason": "passkey_only_enforced", "client_ip": client_ip}),
                )
                .await;
                return Err(DomainError::Forbidden(
                    "Password sign-in is disabled for this account — use Face ID / Passkey.".into(),
                ));
            }
        }

        if verify_password(password, &user.password_hash).is_err() {
            let actor = ActorContext {
                actor_id: user.id,
                label: user.username.clone(),
                transport: TransportKind::Dashboard,
                scopes: Default::default(),
                role_id: Some(user.role_id.clone()),
                device_id: None,
                client_ip: client_ip.clone(),
            };
            self.record_audit(
                &actor,
                "auth.login_failed",
                "user",
                Some(user.id.to_string()),
                "failed",
                CorrelationId::new(),
                json!({"username": user.username, "reason": "invalid_password", "client_ip": client_ip}),
            )
            .await;
            return Err(DomainError::Unauthorized("invalid credentials".into()));
        }

        let raw_session = generate_secret_string("snt_sess_");
        let csrf_token = generate_secret_string("snt_csrf_");
        let now = Utc::now();
        let expires_at = now + chrono::Duration::hours(self.session_ttl_hours);
        let sess = SessionRecord {
            token_hash: sha256_hex(&raw_session),
            user_id: user.id,
            csrf_token,
            impersonating_role_id: None,
            expires_at,
            created_at: now,
        };
        self.store
            .create_session(sess.clone())
            .await
            .map_err(map_storage)?;

        let (mut actor, info) = self.build_session_context(&user, &sess).await?;
        actor.client_ip = client_ip.clone();
        self.record_audit(
            &actor,
            "auth.login",
            "user",
            Some(user.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"username": user.username, "role_id": user.role_id, "client_ip": client_ip}),
        )
        .await;

        Ok((raw_session, info))
    }

    pub async fn authenticate_session(
        &self,
        raw_session: &str,
    ) -> DomainResult<(ActorContext, AuthSessionInfo)> {
        let hash = sha256_hex(raw_session);
        let (sess, user) = self
            .store
            .find_session(hash)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::Unauthorized("session expired or invalid".into()))?;
        if sess.expires_at < Utc::now() {
            let _ = self.store.delete_session(sess.token_hash).await;
            return Err(DomainError::Unauthorized("session expired".into()));
        }
        self.build_session_context(&user, &sess).await
    }

    /// Safe non-breaking admin role inspection toggle.
    /// Always authorizes against the session's REAL user role so an admin inspecting
    /// a low-privilege role (e.g. Viewer or Guest) can ALWAYS switch roles or exit cleanly.
    pub async fn set_session_impersonation(
        &self,
        raw_session: &str,
        csrf_token: &str,
        target_role_id: Option<String>,
    ) -> DomainResult<AuthSessionInfo> {
        let hash = sha256_hex(raw_session);
        let (mut sess, user) = self
            .store
            .find_session(hash.clone())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::Unauthorized("session expired or invalid".into()))?;
        if sess.expires_at < Utc::now() {
            let _ = self.store.delete_session(sess.token_hash).await;
            return Err(DomainError::Unauthorized("session expired".into()));
        }
        if csrf_token != sess.csrf_token {
            return Err(DomainError::Forbidden(
                "Missing or invalid X-CSRF-Token header".into(),
            ));
        }

        let real_role = self.resolve_role_or_fallback(&user.role_id).await?;
        if !real_role.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "only Admin accounts can inspect as another role".into(),
            ));
        }

        let cleaned_target = target_role_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != &real_role.id);

        if let Some(ref rid) = cleaned_target {
            let exists = self
                .store
                .find_role(rid.clone())
                .await
                .map_err(map_storage)?;
            if exists.is_none() {
                return Err(DomainError::NotFound(format!("role '{rid}' not found")));
            }
        }

        self.store
            .set_session_impersonating_role(hash, cleaned_target.clone())
            .await
            .map_err(map_storage)?;
        sess.impersonating_role_id = cleaned_target.clone();

        let real_actor = ActorContext {
            actor_id: user.id,
            label: user.username.clone(),
            transport: TransportKind::Dashboard,
            scopes: PermissionScope::all(),
            role_id: Some(user.role_id.clone()),
            device_id: None,
            client_ip: None,
        };
        self.record_audit(
            &real_actor,
            if cleaned_target.is_some() {
                "auth.impersonation_started"
            } else {
                "auth.impersonation_stopped"
            },
            "role",
            cleaned_target.clone(),
            "succeeded",
            CorrelationId::new(),
            json!({
                "username": user.username,
                "impersonating_role_id": cleaned_target,
            }),
        )
        .await;

        let (_, info) = self.build_session_context(&user, &sess).await?;
        Ok(info)
    }

    pub async fn logout_session(&self, raw_session: &str) -> DomainResult<()> {
        let hash = sha256_hex(raw_session);
        if let Ok(Some((sess, user))) = self.store.find_session(hash.clone()).await {
            let actor = ActorContext {
                actor_id: sess.user_id,
                label: user.username.clone(),
                transport: TransportKind::Dashboard,
                scopes: PermissionScope::all(),
                role_id: Some(user.role_id.clone()),
                device_id: None,
                client_ip: None,
            };
            self.record_audit(
                &actor,
                "auth.logout",
                "user",
                Some(sess.user_id.to_string()),
                "succeeded",
                CorrelationId::new(),
                json!({"username": user.username}),
            )
            .await;
        }
        self.store.delete_session(hash).await.map_err(map_storage)
    }

    // ==================== PWA WEB PUSH & WEBAUTHN PASSKEYS ====================

    pub async fn vapid_public_key(&self) -> DomainResult<VapidPublicKeyResponse> {
        let (_, public_key) = pwa_service::load_or_create_vapid_keypair(&self.store).await?;
        Ok(VapidPublicKeyResponse { public_key })
    }

    pub async fn subscribe_push(
        &self,
        actor: &ActorContext,
        req: SubscribePushRequest,
    ) -> DomainResult<PushSubscriptionSummary> {
        let endpoint = req.endpoint.trim().to_string();
        if !endpoint.starts_with("https://") {
            return Err(DomainError::Validation(
                "push subscription endpoint must use HTTPS".into(),
            ));
        }
        let rec = PushSubscriptionRecord {
            id: Uuid::new_v4().to_string(),
            user_id: actor.actor_id,
            endpoint,
            p256dh: req.p256dh.trim().to_string(),
            auth_secret: req.auth.trim().to_string(),
            device_label: if req.device_label.trim().is_empty() {
                "Browser Device".into()
            } else {
                req.device_label.trim().chars().take(64).collect()
            },
            notify_doorbell: req.notify_doorbell,
            notify_detections: req.notify_detections,
            created_at: Utc::now(),
            last_used_at: None,
        };
        let saved = self
            .store
            .upsert_push_subscription(rec)
            .await
            .map_err(map_storage)?;
        Ok(PushSubscriptionSummary {
            id: saved.id,
            endpoint: saved.endpoint,
            device_label: saved.device_label,
            notify_doorbell: saved.notify_doorbell,
            notify_detections: saved.notify_detections,
            created_at: saved.created_at,
            last_used_at: saved.last_used_at,
        })
    }

    pub async fn list_my_push_subscriptions(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<PushSubscriptionSummary>> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        Ok(subs
            .into_iter()
            .map(|s| PushSubscriptionSummary {
                id: s.id,
                endpoint: s.endpoint,
                device_label: s.device_label,
                notify_doorbell: s.notify_doorbell,
                notify_detections: s.notify_detections,
                created_at: s.created_at,
                last_used_at: s.last_used_at,
            })
            .collect())
    }

    pub async fn unsubscribe_push(&self, actor: &ActorContext, endpoint: &str) -> DomainResult<()> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        if subs.iter().any(|s| s.endpoint == endpoint) || actor.has_scope(PermissionScope::Admin) {
            self.store
                .delete_push_subscription_by_endpoint(endpoint.to_string())
                .await
                .map_err(map_storage)?;
        }
        Ok(())
    }

    pub async fn send_test_push(&self, actor: &ActorContext) -> DomainResult<PushDispatchReport> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        let payload = PushNotificationPayload {
            title: "Sentinel Push Ready".into(),
            body: "Background lock-screen alerts with snapshots & quick actions are active.".into(),
            url: "/security".into(),
            tag: "sentinel-test".into(),
            badge_increment: 0,
            image: None,
            event_type: Some("test".into()),
            resource_id: None,
            actions: vec![PushNotificationAction {
                action: "open_cameras".into(),
                title: "Open Cameras".into(),
                url: Some("/security".into()),
            }],
        };
        pwa_service::dispatch_web_push(&self.store, &self.push_http, subs, &payload).await
    }

    /// Serves a camera detection thumbnail or live snapshot authenticated by a short-lived
    /// HMAC signature so OS Web Push renderers can display snapshots without session cookies.
    pub async fn fetch_signed_push_image(
        &self,
        resource_id: ResourceId,
        event_id: Option<&str>,
        exp: i64,
        sig: &str,
    ) -> DomainResult<Vec<u8>> {
        if !pwa_service::verify_push_image_sig(&self.store, resource_id, event_id, exp, sig).await {
            return Err(DomainError::Forbidden(
                "invalid or expired push snapshot signature".into(),
            ));
        }
        let sys_actor = ActorContext::system("push-snapshot");
        if let Some(eid) = event_id.filter(|s| !s.trim().is_empty())
            && let Ok(thumb) = self
                .fetch_camera_event_thumbnail(&sys_actor, resource_id, eid)
                .await
            && !thumb.is_empty()
        {
            return Ok(thumb);
        }
        self.fetch_resource_snapshot(&sys_actor, resource_id).await
    }

    pub async fn dispatch_push_for_event(&self, event: &DomainEvent) {
        static CAMERA_PUSH_COOLDOWN: std::sync::OnceLock<
            std::sync::Mutex<HashMap<ResourceId, (Instant, bool)>>,
        > = std::sync::OnceLock::new();

        let is_ring = event.event_type == "doorbell.ring";
        let is_smart = event.event_type == "smart.detected";
        let is_motion_start = event.event_type == "motion.detected"
            && event
                .payload
                .get("motion")
                .or_else(|| event.payload.pointer("/raw/motion"))
                .or_else(|| event.payload.pointer("/state_patch/motion_detected"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

        if !is_ring && !is_smart && !is_motion_start {
            return;
        }

        // Trigger non-blocking, rate-limited AI Vision captioning for smart detections & doorbell rings
        if is_ring || is_smart {
            self.spawn_auto_caption_for_event(event);
        }

        // Load household camera alert rules from user_preferences ("camera_alert_rules").
        // Calm, signal-first defaults: Person + Package ON; noisy Vehicle / Animal / Audio / generic Motion OFF;
        // 90s per-camera cooldown so a single driveway arrival never spams 5 consecutive alerts.
        let rules_val = self
            .store
            .get_preference("camera_alert_rules")
            .await
            .ok()
            .flatten();
        let rule_bool = |key: &str, default: bool| -> bool {
            rules_val
                .as_ref()
                .and_then(|v| v.get(key))
                .and_then(Value::as_bool)
                .unwrap_or(default)
        };
        let allow_person = rule_bool("person", true);
        let allow_package = rule_bool("package", true);
        let allow_vehicle = rule_bool("vehicle", false);
        let allow_animal = rule_bool("animal", false);
        let allow_audio = rule_bool("audio", false);
        let allow_motion = rule_bool("motion", false);
        let cooldown_secs = rules_val
            .as_ref()
            .and_then(|v| v.get("cooldown_secs"))
            .and_then(Value::as_u64)
            .unwrap_or(90)
            .clamp(15, 600);

        // Respect per-camera mute list (doorbell rings always punch through mute unless snoozed)
        if !is_ring
            && let Some(rid) = event.resource_id
            && let Some(muted_arr) = rules_val
                .as_ref()
                .and_then(|v| v.get("muted_camera_ids"))
                .and_then(Value::as_array)
        {
            let rid_str = rid.to_string();
            if muted_arr
                .iter()
                .any(|v| v.as_str() == Some(rid_str.as_str()))
            {
                return;
            }
        }

        // Extract smart detection types early so disabled categories don't consume cooldown slots
        let smart_types: Vec<String> = event
            .payload
            .get("smart_detect_types")
            .or_else(|| event.payload.pointer("/raw/smart_detect_types"))
            .or_else(|| event.payload.get("smartDetectTypes"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_ascii_lowercase)
                    .collect()
            })
            .unwrap_or_default();

        let primary_smart = event
            .payload
            .get("smart_type")
            .or_else(|| event.payload.pointer("/raw/smart_type"))
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase)
            .or_else(|| smart_types.first().cloned());

        if !is_ring {
            if is_motion_start {
                if !allow_motion {
                    return;
                }
            } else if is_smart {
                let effective_types: Vec<&str> = if smart_types.is_empty() {
                    primary_smart.as_deref().into_iter().collect()
                } else {
                    smart_types.iter().map(String::as_str).collect()
                };
                let category_allowed = effective_types.iter().any(|t| match *t {
                    "alrmsmoke" | "smoke" | "alrmcmonx" | "co" => true,
                    "person" | "face" => allow_person,
                    "package" => allow_package,
                    "vehicle" | "licenseplate" | "license_plate" => allow_vehicle,
                    "animal" => allow_animal,
                    t if t.starts_with("alrm") || t == "speak" || t == "bark" => allow_audio,
                    "motion" => allow_motion,
                    _ => allow_motion,
                });
                if !category_allowed {
                    return;
                }
            }
        }

        // Dedupe/cooldown per camera:
        // - Doorbell rings ALWAYS fire immediately.
        // - Smart detections & motion share the configurable per-camera cooldown (default 90s),
        //   and generic motion is always suppressed if a smart detection fired recently.
        if !is_ring && let Some(rid) = event.resource_id {
            let map = CAMERA_PUSH_COOLDOWN.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
            let mut guard = map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let now = Instant::now();
            let cd = Duration::from_secs(cooldown_secs);
            if let Some(&(last_at, was_smart)) = guard.get(&rid) {
                let elapsed = now.saturating_duration_since(last_at);
                if is_motion_start {
                    if elapsed < cd.max(Duration::from_secs(90))
                        || (was_smart && elapsed < Duration::from_secs(120))
                    {
                        return;
                    }
                } else if is_smart && elapsed < cd {
                    return;
                }
            }
            guard.insert(rid, (now, is_smart));
        }

        // Respect household camera alert snooze (stored as { "<resource_id>": <epoch_ms> })
        if let Some(rid) = event.resource_id
            && let Ok(Some(snooze_map)) = self.store.get_preference("camera_alert_snooze").await
        {
            let now_ms = chrono::Utc::now().timestamp_millis();
            if let Some(until_ms) = snooze_map.get(rid.to_string()).and_then(Value::as_i64)
                && until_ms > now_ms
            {
                return;
            }
        }

        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| {
                if is_ring {
                    s.notify_doorbell
                } else {
                    s.notify_detections
                }
            })
            .collect();
        if targets.is_empty() {
            return;
        }

        let mut cam_name = event
            .payload
            .get("resource_name")
            .or_else(|| event.payload.get("camera_name"))
            .or_else(|| event.payload.get("camera"))
            .or_else(|| event.payload.pointer("/raw/camera"))
            .or_else(|| event.payload.get("name"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if cam_name.is_none()
            && let Some(rid) = event.resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            cam_name = Some(res.name);
        }
        let label = cam_name.unwrap_or_else(|| "Camera".to_string());

        let event_id = event
            .payload
            .get("event_id")
            .or_else(|| event.payload.pointer("/raw/event_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let signed_image = match event.resource_id {
            Some(rid) => pwa_service::sign_push_image_url(&self.store, rid, event_id, 600).await,
            None => None,
        };

        let format_smart_label = |raw: &str| -> String {
            match raw {
                "package" => "Package".to_string(),
                "person" => "Person".to_string(),
                "vehicle" => "Vehicle".to_string(),
                "animal" => "Animal".to_string(),
                "face" => "Face".to_string(),
                "licenseplate" | "license_plate" => "License Plate".to_string(),
                "alrmsmoke" | "smoke" => "Smoke Alarm".to_string(),
                "alrmcmonx" | "co" => "CO Alarm".to_string(),
                "alrmbabycry" => "Baby Crying".to_string(),
                "alrmbark" | "bark" => "Dog Barking".to_string(),
                "alrmspeak" | "speak" => "Speech".to_string(),
                "alrmcarhorn" => "Car Horn".to_string(),
                "alrmsiren" => "Siren".to_string(),
                "alrmglassbreak" => "Glass Break".to_string(),
                "motion" => "Motion".to_string(),
                other => {
                    let mut chars = other.chars();
                    match chars.next() {
                        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
                        None => "Activity".to_string(),
                    }
                }
            }
        };

        let event_ts_ms = event
            .payload
            .get("start_ms")
            .or_else(|| event.payload.get("start"))
            .or_else(|| event.payload.pointer("/raw/start_ms"))
            .or_else(|| event.payload.pointer("/raw/start"))
            .or_else(|| event.payload.get("last_ring"))
            .and_then(Value::as_i64)
            .filter(|&v| v > 1_000_000_000_000)
            .unwrap_or_else(|| event.timestamp.timestamp_millis());

        let deep_link_url = |mode: &str, include_ts: bool, push_action: Option<&str>| -> String {
            let Some(rid) = event.resource_id else {
                return "/security".to_string();
            };
            let mut url = format!("/security?camera={rid}&mode={mode}");
            if include_ts {
                url.push_str(&format!("&ts={event_ts_ms}"));
            }
            if let Some(eid) = event_id {
                let encoded: String = eid
                    .bytes()
                    .flat_map(|b| {
                        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                            vec![b as char]
                        } else {
                            format!("%{b:02X}").chars().collect()
                        }
                    })
                    .collect();
                if !encoded.is_empty() {
                    url.push_str(&format!("&event={encoded}"));
                }
            }
            if let Some(act) = push_action {
                url.push_str(&format!("&push_action={act}"));
            }
            url
        };

        let rid_str = event.resource_id.map(|r| r.to_string());

        let payload = if is_ring {
            let live_url = deep_link_url("live", false, None);
            let porch_url = deep_link_url("live", false, Some("porch_lights"));
            let snooze_url = deep_link_url("live", false, Some("snooze_30m"));
            PushNotificationPayload {
                title: format!("Doorbell · {label}"),
                body: format!("{label} is ringing. Tap to open live video and talk back."),
                url: live_url.clone(),
                tag: format!("sentinel-doorbell-{label}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some("doorbell.ring".into()),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "watch_live".into(),
                        title: "Watch Live".into(),
                        url: Some(live_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        } else if is_smart {
            let primary_key = primary_smart.as_deref().unwrap_or("activity");
            let primary_label = format_smart_label(primary_key);
            let all_labels: Vec<String> = if smart_types.is_empty() {
                vec![primary_label.clone()]
            } else {
                let mut seen = BTreeSet::new();
                smart_types
                    .iter()
                    .map(|t| format_smart_label(t))
                    .filter(|l| seen.insert(l.clone()))
                    .collect()
            };
            let detail = all_labels.join(" & ");
            let clip_url = deep_link_url("timeline", true, None);
            let porch_url = deep_link_url("timeline", true, Some("porch_lights"));
            let snooze_url = deep_link_url("timeline", true, Some("snooze_30m"));
            PushNotificationPayload {
                title: format!("{primary_label} detected · {label}"),
                body: format!("{detail} spotted at {label}. Tap to view clip."),
                url: clip_url.clone(),
                tag: format!("sentinel-detect-{label}-{primary_key}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some(format!("smart.{primary_key}")),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "view_clip".into(),
                        title: "View Clip".into(),
                        url: Some(clip_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        } else {
            let clip_url = deep_link_url("timeline", true, None);
            let porch_url = deep_link_url("timeline", true, Some("porch_lights"));
            let snooze_url = deep_link_url("timeline", true, Some("snooze_30m"));
            PushNotificationPayload {
                title: format!("Motion detected · {label}"),
                body: format!("Motion activity at {label}. Tap to view clip."),
                url: clip_url.clone(),
                tag: format!("sentinel-motion-{label}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some("motion.detected".into()),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "view_clip".into(),
                        title: "View Clip".into(),
                        url: Some(clip_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        };

        let _ =
            pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, &payload).await;
    }

    /// Sends a household-wide Web Push notification (e.g. house maintenance reminders or
    /// scheduled Daily Briefings) to every subscribed device that has push alerts enabled.
    pub async fn dispatch_household_push(&self, payload: &PushNotificationPayload) -> usize {
        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return 0;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| s.notify_doorbell || s.notify_detections)
            .collect();
        if targets.is_empty() {
            return 0;
        }
        match pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, payload).await {
            Ok(report) => report.delivered,
            Err(_) => 0,
        }
    }

    /// Sends a security Web Push notification to all admin users' subscribed devices
    /// (e.g. failed remote login attempts or brute-force lockouts), with per-IP cooldown.
    pub async fn notify_admin_failed_login(
        &self,
        username: &str,
        client_ip: Option<&str>,
        rate_limited: bool,
    ) {
        static AUTH_PUSH_COOLDOWN: std::sync::OnceLock<std::sync::Mutex<HashMap<String, Instant>>> =
            std::sync::OnceLock::new();

        let ip_label = client_ip.unwrap_or("unknown IP");
        let cooldown_key = format!(
            "{}:{}",
            ip_label,
            if rate_limited { "locked" } else { "fail" }
        );
        {
            let map = AUTH_PUSH_COOLDOWN.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
            let mut guard = map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let now = Instant::now();
            guard.retain(|_, ts| now.saturating_duration_since(*ts) < Duration::from_secs(300));
            if let Some(prev) = guard.get(&cooldown_key)
                && now.saturating_duration_since(*prev) < Duration::from_secs(60)
            {
                return;
            }
            guard.insert(cooldown_key, now);
        }

        let Ok(users) = self.store.list_admin_users().await else {
            return;
        };
        let admin_ids: HashSet<ActorId> = users
            .into_iter()
            .filter(|u| u.role_id == "admin")
            .map(|u| u.id)
            .collect();
        if admin_ids.is_empty() {
            return;
        }
        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| admin_ids.contains(&s.user_id))
            .collect();
        if targets.is_empty() {
            return;
        }

        let clean_user = username.trim();
        let user_display = if clean_user.is_empty() {
            "unknown"
        } else {
            clean_user
        };
        let (title, body) = if rate_limited {
            (
                "Sentinel · Login Brute-Force Blocked".to_string(),
                format!("Repeated failed sign-ins for \"{user_display}\" blocked from {ip_label}."),
            )
        } else {
            (
                "Sentinel · Failed Sign-In Alert".to_string(),
                format!("Failed sign-in attempt for \"{user_display}\" from {ip_label}."),
            )
        };
        let payload = PushNotificationPayload {
            title,
            body,
            url: "/activity".into(),
            tag: format!("sentinel-auth-alert-{ip_label}"),
            badge_increment: 1,
            image: None,
            event_type: Some("auth.login_failed".into()),
            resource_id: None,
            actions: vec![],
        };
        let _ =
            pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, &payload).await;
    }

    async fn read_passkey_only_map(&self) -> HashMap<String, bool> {
        let Ok(Some(val)) = self
            .store
            .get_preference("security_passkey_only_users")
            .await
        else {
            return HashMap::new();
        };
        val.as_object()
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| v.as_bool().map(|b| (k.clone(), b)))
                    .collect()
            })
            .unwrap_or_default()
    }

    async fn is_user_passkey_only(&self, user_id: ActorId) -> bool {
        self.read_passkey_only_map()
            .await
            .get(&user_id.to_string())
            .copied()
            .unwrap_or(false)
    }

    pub async fn get_my_passkey_policy(&self, actor: &ActorContext) -> DomainResult<(bool, usize)> {
        let count = self
            .store
            .list_user_passkeys(Some(actor.actor_id))
            .await
            .map_err(map_storage)?
            .len();
        let enabled = count > 0 && self.is_user_passkey_only(actor.actor_id).await;
        Ok((enabled, count))
    }

    pub async fn set_my_passkey_policy(
        &self,
        actor: &ActorContext,
        passkey_only: bool,
    ) -> DomainResult<(bool, usize)> {
        let count = self
            .store
            .list_user_passkeys(Some(actor.actor_id))
            .await
            .map_err(map_storage)?
            .len();
        if passkey_only && count == 0 {
            return Err(DomainError::Validation(
                "Register at least one Face ID / Touch ID passkey before disabling password sign-in."
                    .into(),
            ));
        }
        let mut map = self.read_passkey_only_map().await;
        if passkey_only {
            map.insert(actor.actor_id.to_string(), true);
        } else {
            map.remove(&actor.actor_id.to_string());
        }
        let val = serde_json::to_value(&map).unwrap_or_else(|_| json!({}));
        self.store
            .set_preference("security_passkey_only_users".to_string(), val)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "auth.passkey_policy_updated",
            "user",
            Some(actor.actor_id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({ "passkey_only": passkey_only }),
        )
        .await;
        Ok((passkey_only, count))
    }

    pub async fn has_any_passkeys(&self) -> DomainResult<bool> {
        let all = self
            .store
            .list_user_passkeys(None)
            .await
            .map_err(map_storage)?;
        Ok(!all.is_empty())
    }

    pub async fn list_my_passkeys(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<PasskeySummary>> {
        let list = self
            .store
            .list_user_passkeys(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        Ok(list
            .into_iter()
            .map(|p| PasskeySummary {
                credential_id: p.credential_id,
                label: p.label,
                transports: p.transports,
                created_at: p.created_at,
                last_used_at: p.last_used_at,
            })
            .collect())
    }

    pub async fn start_passkey_registration(
        &self,
        actor: &ActorContext,
        rp_id: &str,
        origin: &str,
    ) -> DomainResult<PasskeyChallengeResponse> {
        let user = self
            .store
            .find_admin_user_by_id(actor.actor_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound("signed-in user not found".into()))?;
        let existing: Vec<String> = self
            .store
            .list_user_passkeys(Some(actor.actor_id))
            .await
            .map_err(map_storage)?
            .into_iter()
            .map(|p| p.credential_id)
            .collect();
        Ok(pwa_service::start_passkey_registration(
            &self.webauthn_challenges,
            actor,
            &user.username,
            user.display_name.as_deref(),
            &existing,
            rp_id,
            origin,
        ))
    }

    pub async fn finish_passkey_registration(
        &self,
        actor: &ActorContext,
        req: FinishPasskeyRegisterRequest,
    ) -> DomainResult<PasskeySummary> {
        let record =
            pwa_service::verify_passkey_registration(&self.webauthn_challenges, actor, &req)?;
        self.store
            .insert_user_passkey(record.clone())
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "auth.passkey_registered",
            "user",
            Some(actor.actor_id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({ "label": record.label }),
        )
        .await;
        Ok(PasskeySummary {
            credential_id: record.credential_id,
            label: record.label,
            transports: record.transports,
            created_at: record.created_at,
            last_used_at: record.last_used_at,
        })
    }

    pub async fn delete_my_passkey(
        &self,
        actor: &ActorContext,
        credential_id: &str,
    ) -> DomainResult<()> {
        let Some(pk) = self
            .store
            .find_user_passkey(credential_id.to_string())
            .await
            .map_err(map_storage)?
        else {
            return Err(DomainError::NotFound("passkey not found".into()));
        };
        if pk.user_id != actor.actor_id && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "cannot remove another user's passkey".into(),
            ));
        }
        self.store
            .delete_user_passkey(credential_id.to_string())
            .await
            .map_err(map_storage)?;
        // Safety guard: if deleting this passkey leaves zero passkeys for the user,
        // automatically turn off Passkey-Only mode so they can never get locked out.
        if self
            .store
            .list_user_passkeys(Some(pk.user_id))
            .await
            .map(|list| list.is_empty())
            .unwrap_or(false)
        {
            let mut map = self.read_passkey_only_map().await;
            if map.remove(&pk.user_id.to_string()).is_some() {
                let val = serde_json::to_value(&map).unwrap_or_else(|_| json!({}));
                let _ = self
                    .store
                    .set_preference("security_passkey_only_users".to_string(), val)
                    .await;
            }
        }
        self.record_audit(
            actor,
            "auth.passkey_deleted",
            "user",
            Some(pk.user_id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({ "label": pk.label }),
        )
        .await;
        Ok(())
    }

    pub async fn start_passkey_login(
        &self,
        rp_id: &str,
        origin: &str,
        username: Option<&str>,
    ) -> DomainResult<PasskeyChallengeResponse> {
        let allow_ids = if let Some(uname) = username.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(user) = self
                .store
                .find_admin_user(uname.to_string())
                .await
                .map_err(map_storage)?
            {
                self.store
                    .list_user_passkeys(Some(user.id))
                    .await
                    .map_err(map_storage)?
                    .into_iter()
                    .map(|p| p.credential_id)
                    .collect()
            } else {
                Vec::new()
            }
        } else {
            self.store
                .list_user_passkeys(None)
                .await
                .map_err(map_storage)?
                .into_iter()
                .map(|p| p.credential_id)
                .collect()
        };
        Ok(pwa_service::start_passkey_login(
            &self.webauthn_challenges,
            &allow_ids,
            rp_id,
            origin,
        ))
    }

    pub async fn finish_passkey_login(
        &self,
        req: FinishPasskeyLoginRequest,
    ) -> DomainResult<(String, AuthSessionInfo)> {
        let pk = self
            .store
            .find_user_passkey(req.credential_id.trim().to_string())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::Unauthorized("unknown passkey".into()))?;

        let next_count =
            pwa_service::verify_passkey_assertion(&self.webauthn_challenges, &pk, &req)?;
        let _ = self
            .store
            .update_user_passkey_usage(pk.credential_id.clone(), next_count)
            .await;

        let user = self
            .store
            .find_admin_user_by_id(pk.user_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::Unauthorized("passkey owner account missing".into()))?;

        let raw_session = generate_secret_string("snt_sess_");
        let csrf_token = generate_secret_string("snt_csrf_");
        let now = Utc::now();
        let expires_at = now + chrono::Duration::hours(self.session_ttl_hours);
        let sess = SessionRecord {
            token_hash: sha256_hex(&raw_session),
            user_id: user.id,
            csrf_token,
            impersonating_role_id: None,
            expires_at,
            created_at: now,
        };
        self.store
            .create_session(sess.clone())
            .await
            .map_err(map_storage)?;

        let (actor, info) = self.build_session_context(&user, &sess).await?;
        self.record_audit(
            &actor,
            "auth.login_passkey",
            "user",
            Some(user.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({ "username": user.username, "passkey_label": pk.label }),
        )
        .await;

        Ok((raw_session, info))
    }

    pub async fn list_roles(&self, actor: &ActorContext) -> DomainResult<Vec<RoleSummary>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.list_roles_unchecked().await
    }

    /// Used by the API when a real admin is currently inspecting a restricted role
    /// so the role switcher banner can always show all roles to jump between.
    pub async fn list_roles_unchecked(&self) -> DomainResult<Vec<RoleSummary>> {
        let roles = self.store.list_roles().await.map_err(map_storage)?;
        let counts = self
            .store
            .count_users_by_role()
            .await
            .map_err(map_storage)?;
        Ok(roles
            .into_iter()
            .map(|r| RoleSummary {
                user_count: counts.get(&r.id).copied().unwrap_or(0),
                id: r.id,
                name: r.name,
                description: r.description,
                color: r.color,
                scopes: r.scopes,
                allowed_sections: r.allowed_sections,
                is_system: r.is_system,
                created_at: r.created_at,
                updated_at: r.updated_at,
            })
            .collect())
    }

    pub async fn save_role(
        &self,
        actor: &ActorContext,
        req: SaveRoleRequest,
    ) -> DomainResult<RoleSummary> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_name = req.name.trim().to_string();
        if clean_name.len() < 2 || clean_name.len() > 48 {
            return Err(DomainError::Validation(
                "role name must be between 2 and 48 characters".into(),
            ));
        }

        let clean_color = match req.color.trim().to_ascii_lowercase().as_str() {
            "accent" | "ok" | "info" | "warn" | "neutral" => req.color.trim().to_ascii_lowercase(),
            _ => "accent".to_string(),
        };

        let existing_roles = self.store.list_roles().await.map_err(map_storage)?;
        let target_id = match req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => id.to_string(),
            None => {
                let slug: String = clean_name
                    .to_ascii_lowercase()
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                    .collect();
                let trimmed = slug.trim_matches('-').to_string();
                let short = &Uuid::new_v4().simple().to_string()[..6];
                if trimmed.is_empty() {
                    format!("role-{short}")
                } else {
                    format!("{trimmed}-{short}")
                }
            }
        };

        if existing_roles
            .iter()
            .any(|r| r.id != target_id && r.name.eq_ignore_ascii_case(&clean_name))
        {
            return Err(DomainError::Conflict(format!(
                "role '{clean_name}' already exists"
            )));
        }

        let existing = existing_roles.iter().find(|r| r.id == target_id);
        let is_system = existing.map(|r| r.is_system).unwrap_or(false);
        let now = Utc::now();
        let created_at = existing.map(|r| r.created_at).unwrap_or(now);

        let mut scope_set: BTreeSet<PermissionScope> = req.scopes.into_iter().collect();
        if target_id == "admin" {
            scope_set = PermissionScope::all();
        } else if !scope_set.is_empty() {
            scope_set.insert(PermissionScope::Observe);
        }
        if scope_set.is_empty() {
            return Err(DomainError::Validation(
                "role must include at least one permission scope".into(),
            ));
        }

        let allowed_sections: Vec<String> = if scope_set.contains(&PermissionScope::Admin) {
            ALL_ROLE_SECTIONS.iter().map(|s| (*s).to_string()).collect()
        } else {
            let valid: BTreeSet<&str> = ALL_ROLE_SECTIONS.iter().copied().collect();
            let mut dedup: BTreeSet<String> = req
                .allowed_sections
                .into_iter()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| valid.contains(s.as_str()))
                .collect();
            dedup.insert("home".to_string());
            ALL_ROLE_SECTIONS
                .iter()
                .filter(|s| dedup.contains(**s))
                .map(|s| (*s).to_string())
                .collect()
        };

        let role = RoleDefinition {
            id: target_id.clone(),
            name: clean_name,
            description: req.description.trim().to_string(),
            color: clean_color,
            scopes: scope_set.into_iter().collect(),
            allowed_sections,
            is_system,
            created_at,
            updated_at: now,
        };
        let saved = self.store.upsert_role(role).await.map_err(map_storage)?;
        let counts = self
            .store
            .count_users_by_role()
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "role.saved",
            "role",
            Some(saved.id.clone()),
            "succeeded",
            CorrelationId::new(),
            json!({
                "name": saved.name,
                "scopes": saved.scopes,
                "allowed_sections": saved.allowed_sections,
            }),
        )
        .await;

        Ok(RoleSummary {
            user_count: counts.get(&saved.id).copied().unwrap_or(0),
            id: saved.id,
            name: saved.name,
            description: saved.description,
            color: saved.color,
            scopes: saved.scopes,
            allowed_sections: saved.allowed_sections,
            is_system: saved.is_system,
            created_at: saved.created_at,
            updated_at: saved.updated_at,
        })
    }

    pub async fn delete_role(&self, actor: &ActorContext, role_id: &str) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let role = self
            .store
            .find_role(role_id.to_string())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("role '{role_id}' not found")))?;
        if role.is_system {
            return Err(DomainError::Validation(format!(
                "built-in role '{}' cannot be deleted",
                role.name
            )));
        }
        let counts = self
            .store
            .count_users_by_role()
            .await
            .map_err(map_storage)?;
        let assigned = counts.get(&role.id).copied().unwrap_or(0);
        if assigned > 0 {
            return Err(DomainError::Validation(format!(
                "cannot delete '{}' while {} {} assigned to it — reassign them first",
                role.name,
                assigned,
                if assigned == 1 {
                    "member is"
                } else {
                    "members are"
                }
            )));
        }
        self.store
            .delete_role(role.id.clone())
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "role.deleted",
            "role",
            Some(role.id),
            "succeeded",
            CorrelationId::new(),
            json!({ "name": role.name }),
        )
        .await;
        Ok(())
    }

    pub async fn list_users(&self, actor: &ActorContext) -> DomainResult<Vec<UserAccountSummary>> {
        require_scope(actor, PermissionScope::Observe)?;
        let users = self.store.list_admin_users().await.map_err(map_storage)?;
        let sessions = self
            .store
            .count_active_sessions_by_user()
            .await
            .map_err(map_storage)?;
        let roles: HashMap<String, RoleDefinition> = self
            .store
            .list_roles()
            .await
            .map_err(map_storage)?
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        Ok(users
            .into_iter()
            .map(|u| {
                let role = roles.get(&u.role_id);
                UserAccountSummary {
                    active_sessions: sessions.get(&u.id).copied().unwrap_or(0),
                    is_current_user: u.id == actor.actor_id,
                    role_name: role
                        .map(|r| r.name.clone())
                        .unwrap_or_else(|| u.role_id.clone()),
                    role_color: role
                        .map(|r| r.color.clone())
                        .unwrap_or_else(|| "neutral".to_string()),
                    role_id: u.role_id,
                    id: u.id,
                    username: u.username,
                    display_name: u.display_name,
                    avatar_data_url: u.avatar_data_url,
                    created_at: u.created_at,
                    updated_at: u.updated_at,
                }
            })
            .collect())
    }

    pub async fn create_user(
        &self,
        actor: &ActorContext,
        username: &str,
        password: &str,
        role_id: Option<&str>,
    ) -> DomainResult<UserAccountSummary> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean = username.trim().to_string();
        if clean.len() < 2 || clean.len() > 48 {
            return Err(DomainError::Validation(
                "username must be between 2 and 48 characters".into(),
            ));
        }
        if !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        {
            return Err(DomainError::Validation(
                "username may only contain letters, numbers, '.', '-', or '_'".into(),
            ));
        }
        if password.len() < 8 {
            return Err(DomainError::Validation(
                "password must be at least 8 characters".into(),
            ));
        }
        let target_role_id = role_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("resident")
            .to_string();
        let role = self
            .store
            .find_role(target_role_id.clone())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| {
                DomainError::Validation(format!("role '{target_role_id}' does not exist"))
            })?;

        let existing = self.store.list_admin_users().await.map_err(map_storage)?;
        if existing
            .iter()
            .any(|u| u.username.eq_ignore_ascii_case(&clean))
        {
            return Err(DomainError::Conflict(format!(
                "user '{clean}' already exists"
            )));
        }
        let hash = hash_password(password)?;
        let created = self
            .store
            .create_admin_user(clean.clone(), hash, role.id.clone())
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "user.created",
            "user",
            Some(created.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"username": created.username, "role_id": role.id}),
        )
        .await;

        Ok(UserAccountSummary {
            id: created.id,
            username: created.username,
            display_name: created.display_name,
            avatar_data_url: created.avatar_data_url,
            role_id: role.id,
            role_name: role.name,
            role_color: role.color,
            created_at: created.created_at,
            updated_at: created.updated_at,
            active_sessions: 0,
            is_current_user: false,
        })
    }

    pub async fn update_user_profile(
        &self,
        actor: &ActorContext,
        target_id: ActorId,
        req: UpdateUserProfileRequest,
    ) -> DomainResult<UserAccountSummary> {
        let is_self = actor.actor_id == target_id;
        if !is_self {
            require_scope(actor, PermissionScope::Admin)?;
        }
        let target = self
            .store
            .find_admin_user_by_id(target_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("user {target_id} not found")))?;

        let next_username = match req.username {
            Some(raw) => {
                let clean = raw.trim().to_string();
                if clean.len() < 2 || clean.len() > 48 {
                    return Err(DomainError::Validation(
                        "username must be between 2 and 48 characters".into(),
                    ));
                }
                if !clean
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
                {
                    return Err(DomainError::Validation(
                        "username may only contain letters, numbers, '.', '-', or '_'".into(),
                    ));
                }
                let existing = self.store.list_admin_users().await.map_err(map_storage)?;
                if existing
                    .iter()
                    .any(|u| u.id != target.id && u.username.eq_ignore_ascii_case(&clean))
                {
                    return Err(DomainError::Conflict(format!(
                        "username '{clean}' is already taken"
                    )));
                }
                clean
            }
            None => target.username.clone(),
        };

        let next_display_name = match req.display_name {
            Some(raw) => {
                let trimmed = raw.trim().to_string();
                if trimmed.len() > 64 {
                    return Err(DomainError::Validation(
                        "display name must be 64 characters or fewer".into(),
                    ));
                }
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            }
            None => target.display_name.clone(),
        };

        let next_avatar = match req.avatar_data_url {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    if trimmed.len() > 320_000 {
                        return Err(DomainError::Validation(
                            "profile image is too large (max ~240 KB after compression)".into(),
                        ));
                    }
                    let valid_prefix = trimmed.starts_with("data:image/webp;base64,")
                        || trimmed.starts_with("data:image/jpeg;base64,")
                        || trimmed.starts_with("data:image/jpg;base64,")
                        || trimmed.starts_with("data:image/png;base64,")
                        || trimmed.starts_with("data:image/gif;base64,");
                    if !valid_prefix {
                        return Err(DomainError::Validation(
                            "profile image must be a PNG, JPEG, WebP, or GIF image".into(),
                        ));
                    }
                    Some(trimmed.to_string())
                }
            }
            None => target.avatar_data_url.clone(),
        };

        self.store
            .update_admin_user_profile(
                target_id,
                next_username.clone(),
                next_display_name.clone(),
                next_avatar.clone(),
            )
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "user.profile_updated",
            "user",
            Some(target.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({
                "old_username": target.username,
                "new_username": next_username,
                "display_name": next_display_name,
                "avatar_set": next_avatar.is_some(),
            }),
        )
        .await;

        let role = self.resolve_role_or_fallback(&target.role_id).await?;
        let sessions = self
            .store
            .count_active_sessions_by_user()
            .await
            .map_err(map_storage)?;
        Ok(UserAccountSummary {
            id: target.id,
            username: next_username,
            display_name: next_display_name,
            avatar_data_url: next_avatar,
            role_id: role.id,
            role_name: role.name,
            role_color: role.color,
            created_at: target.created_at,
            updated_at: Utc::now(),
            active_sessions: sessions.get(&target.id).copied().unwrap_or(0),
            is_current_user: target.id == actor.actor_id,
        })
    }

    pub async fn update_user_role(
        &self,
        actor: &ActorContext,
        target_id: ActorId,
        role_id: &str,
    ) -> DomainResult<UserAccountSummary> {
        require_scope(actor, PermissionScope::Admin)?;
        let target = self
            .store
            .find_admin_user_by_id(target_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("user {target_id} not found")))?;
        let new_role = self
            .store
            .find_role(role_id.trim().to_string())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("role '{role_id}' not found")))?;

        let old_role = self.resolve_role_or_fallback(&target.role_id).await?;
        let losing_admin = old_role.has_scope(PermissionScope::Admin)
            && !new_role.has_scope(PermissionScope::Admin);

        if losing_admin {
            if target.id == actor.actor_id {
                return Err(DomainError::Validation(
                    "you cannot remove Admin access from your own signed-in account — use Inspect as Role instead".into(),
                ));
            }
            let all_users = self.store.list_admin_users().await.map_err(map_storage)?;
            let all_roles: HashMap<String, RoleDefinition> = self
                .store
                .list_roles()
                .await
                .map_err(map_storage)?
                .into_iter()
                .map(|r| (r.id.clone(), r))
                .collect();
            let admin_count = all_users
                .iter()
                .filter(|u| {
                    all_roles
                        .get(&u.role_id)
                        .is_some_and(|r| r.has_scope(PermissionScope::Admin))
                })
                .count();
            if admin_count <= 1 {
                return Err(DomainError::Validation(
                    "cannot remove Admin privileges from the last remaining Admin account".into(),
                ));
            }
        }

        self.store
            .update_admin_user_role(target_id, new_role.id.clone())
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "user.role_updated",
            "user",
            Some(target.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({
                "username": target.username,
                "from_role": target.role_id,
                "to_role": new_role.id,
            }),
        )
        .await;

        let sessions = self
            .store
            .count_active_sessions_by_user()
            .await
            .map_err(map_storage)?;
        Ok(UserAccountSummary {
            id: target.id,
            username: target.username,
            display_name: target.display_name,
            avatar_data_url: target.avatar_data_url,
            role_id: new_role.id,
            role_name: new_role.name,
            role_color: new_role.color,
            created_at: target.created_at,
            updated_at: Utc::now(),
            active_sessions: sessions.get(&target.id).copied().unwrap_or(0),
            is_current_user: target.id == actor.actor_id,
        })
    }

    pub async fn reset_user_password(
        &self,
        actor: &ActorContext,
        target_id: ActorId,
        new_password: &str,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        if new_password.len() < 8 {
            return Err(DomainError::Validation(
                "password must be at least 8 characters".into(),
            ));
        }
        let target = self
            .store
            .find_admin_user_by_id(target_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("user {target_id} not found")))?;
        let hash = hash_password(new_password)?;
        self.store
            .update_admin_user_password(target_id, hash)
            .await
            .map_err(map_storage)?;
        if target_id != actor.actor_id {
            let _ = self.store.delete_sessions_for_user(target_id).await;
        }
        self.record_audit(
            actor,
            "user.password_updated",
            "user",
            Some(target.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"username": target.username}),
        )
        .await;
        Ok(())
    }

    pub async fn revoke_user_sessions(
        &self,
        actor: &ActorContext,
        target_id: ActorId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let target = self
            .store
            .find_admin_user_by_id(target_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound("user not found".into()))?;
        self.store
            .delete_sessions_for_user(target_id)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "user.sessions_revoked",
            "user",
            Some(target_id.to_string()),
            "ok",
            CorrelationId::new(),
            json!({ "username": target.username }),
        )
        .await;
        Ok(())
    }

    pub async fn delete_user(&self, actor: &ActorContext, target_id: ActorId) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        if target_id == actor.actor_id {
            return Err(DomainError::Validation(
                "you cannot delete your own currently signed-in account".into(),
            ));
        }
        let count = self.store.count_admin_users().await.map_err(map_storage)?;
        if count <= 1 {
            return Err(DomainError::Validation(
                "cannot remove the last remaining household user".into(),
            ));
        }
        let target = self
            .store
            .find_admin_user_by_id(target_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("user {target_id} not found")))?;
        let target_role = self.resolve_role_or_fallback(&target.role_id).await?;
        if target_role.has_scope(PermissionScope::Admin) {
            let all_users = self.store.list_admin_users().await.map_err(map_storage)?;
            let all_roles: HashMap<String, RoleDefinition> = self
                .store
                .list_roles()
                .await
                .map_err(map_storage)?
                .into_iter()
                .map(|r| (r.id.clone(), r))
                .collect();
            let admin_count = all_users
                .iter()
                .filter(|u| {
                    all_roles
                        .get(&u.role_id)
                        .is_some_and(|r| r.has_scope(PermissionScope::Admin))
                })
                .count();
            if admin_count <= 1 {
                return Err(DomainError::Validation(
                    "cannot delete the last remaining Admin account".into(),
                ));
            }
        }
        self.store
            .delete_admin_user(target_id)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "user.deleted",
            "user",
            Some(target.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"username": target.username}),
        )
        .await;
        Ok(())
    }

    pub async fn create_access_token(
        &self,
        actor: &ActorContext,
        name: String,
        agent_type: String,
        scopes: Vec<PermissionScope>,
        expires_in_days: Option<i64>,
    ) -> DomainResult<CreatedToken> {
        require_scope(actor, PermissionScope::Admin)?;
        if name.trim().is_empty() || scopes.is_empty() {
            return Err(DomainError::Validation(
                "token name and at least one scope are required".into(),
            ));
        }
        let raw = generate_secret_string("snt_tok_");
        let prefix = raw.chars().take(14).collect::<String>();
        let token_hash = sha256_hex(&raw);
        let expires_at = expires_in_days.map(|d| Utc::now() + chrono::Duration::days(d.max(1)));
        let summary = self
            .store
            .create_access_token(
                TokenId::new(),
                name.trim().to_string(),
                prefix,
                token_hash,
                agent_type,
                scopes,
                expires_at,
            )
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "token.create",
            "access_token",
            Some(summary.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"name": summary.name, "scopes": summary.scopes}),
        )
        .await;

        Ok(CreatedToken {
            summary,
            plaintext_token: raw,
        })
    }

    pub async fn authenticate_bearer(
        &self,
        raw_token: &str,
        transport: TransportKind,
    ) -> DomainResult<ActorContext> {
        let summary = self
            .store
            .verify_access_token(sha256_hex(raw_token.trim()))
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::Unauthorized("invalid or revoked token".into()))?;
        let scopes: BTreeSet<PermissionScope> = summary.scopes.into_iter().collect();
        Ok(ActorContext {
            actor_id: ActorId::from_uuid(summary.id.as_uuid()),
            label: format!("token:{}", summary.name),
            transport,
            scopes,
            role_id: None,
            device_id: None,
            client_ip: None,
        })
    }

    pub async fn list_access_tokens(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AccessTokenSummary>> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store.list_access_tokens().await.map_err(map_storage)
    }

    pub async fn revoke_access_token(
        &self,
        actor: &ActorContext,
        token_id: TokenId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .revoke_access_token(token_id)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "token.revoke",
            "access_token",
            Some(token_id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(())
    }

    // ==================== INTEGRATIONS & DISCOVERY ====================

    #[must_use]
    pub fn list_integration_descriptors(&self) -> Vec<IntegrationDescriptor> {
        self.registry.descriptors()
    }

    pub async fn list_integrations(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<IntegrationInstance>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_integrations().await.map_err(map_storage)
    }

    pub async fn create_integration(
        &self,
        actor: &ActorContext,
        provider_key: String,
        name: String,
        enabled: bool,
        config: Value,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let provider = self
            .registry
            .get(&provider_key)
            .ok_or_else(|| DomainError::Validation(format!("unknown provider '{provider_key}'")))?;
        provider
            .validate_config(&config)
            .map_err(|e| DomainError::Validation(e.to_string()))?;

        let inst = self
            .store
            .create_integration(
                IntegrationInstanceId::new(),
                provider_key,
                name,
                enabled,
                config,
            )
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "integration.create",
            "integration",
            Some(inst.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"provider": inst.provider_key, "name": inst.name}),
        )
        .await;

        if inst.enabled {
            let _ = self.sync_integration_instance(inst.id).await;
            self.runtime.request_integration_restart(inst.id);
        }
        Ok(inst)
    }

    pub async fn set_integration_enabled(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
        enabled: bool,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .set_integration_enabled(id, enabled)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            if enabled {
                "integration.enable"
            } else {
                "integration.disable"
            },
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"enabled": enabled}),
        )
        .await;
        Ok(())
    }

    pub async fn restart_integration(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let _ = self
            .store
            .get_integration_decrypted_config(id)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            "integration.restart",
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(())
    }

    pub async fn delete_integration(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .delete_integration(id)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            "integration.delete",
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(())
    }

    // ==================== LAN AUTO-DISCOVERY & GUIDED PAIRING ====================

    pub async fn list_discovered_devices(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<DiscoveredNetworkDevice>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.runtime.list_discovered_devices().await)
    }

    pub async fn trigger_discovery_scan(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<DiscoveredNetworkDevice>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.runtime.trigger_discovery_scan();
        // Give active LAN probes (Kasa UDP + mDNS refresh) a short window to report back
        tokio::time::sleep(Duration::from_millis(1400)).await;
        Ok(self.runtime.list_discovered_devices().await)
    }

    /// Executes 1-step local HomeKit HAP-IP Pair-Setup (e.g. Ecobee Smart Thermostat Premium)
    /// and immediately persists the encrypted integration and syncs its accessories.
    pub async fn pair_hap_integration(
        &self,
        actor: &ActorContext,
        host: String,
        port: u16,
        setup_code: String,
        name: Option<String>,
        provider_key: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_host = host.trim().to_string();
        if clean_host.is_empty() || port == 0 {
            return Err(DomainError::Validation(
                "host and port are required for local HAP pairing".into(),
            ));
        }
        let creds = sentinel_homekit::pair_setup(&clean_host, port, &setup_code)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        let prov = provider_key
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "ecobee".into());
        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Ecobee Thermostat ({clean_host})"));
        let config =
            serde_json::to_value(&creds).map_err(|e| DomainError::Internal(e.to_string()))?;

        let inst = self
            .create_integration(actor, prov, display_name, true, config)
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }

    /// Executes 1-tap Philips Hue Bridge Link-Button pairing and immediately creates & syncs the integration.
    pub async fn pair_hue_integration(
        &self,
        actor: &ActorContext,
        host: String,
        name: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let paired = sentinel_integrations::pair_hue_bridge(&host)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Philips Hue Bridge ({})", paired.host));
        let config = json!({
            "host": paired.host,
            "api_key": paired.api_key,
        });

        let inst = self
            .create_integration(actor, "philips_hue".into(), display_name, true, config)
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }

    /// Scans UniFi Network resources (if connected) for any LIFX clients (`D0:73:D5:*` OUI or
    /// LIFX hostname) plus any non-primary RFC1918 `/24` IoT VLAN subnets so LIFX discovery works
    /// seamlessly across VLANs (e.g. IoT VLAN) where UDP broadcast does not cross.
    async fn collect_unifi_lifx_hints(&self) -> (Vec<String>, Vec<String>) {
        let mut extra_ips: Vec<String> = Vec::new();
        let mut iot_subnets: Vec<String> = Vec::new();
        let Ok(resources) = self.store.list_resources().await else {
            return (extra_ips, iot_subnets);
        };
        for r in resources {
            if r.kind != ResourceKind::NetworkDevice {
                continue;
            }
            if let Some(clients) = r.state.get("active_clients").and_then(Value::as_array) {
                for cl in clients {
                    let ip = cl.get("ip").and_then(Value::as_str).unwrap_or("").trim();
                    let mac = cl
                        .get("mac")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let host = cl
                        .get("hostname")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let name = cl
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let oui = cl
                        .get("oui")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let essid = cl
                        .get("essid")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if !ip.is_empty()
                        && (mac.starts_with("d0:73:d5")
                            || host.contains("lifx")
                            || name.contains("lifx")
                            || oui.contains("lifx")
                            || oui.contains("lifi"))
                        && !extra_ips.iter().any(|x| x == ip)
                    {
                        extra_ips.push(ip.to_string());
                    }
                    if !ip.is_empty()
                        && essid.contains("iot")
                        && let Ok(v4) = ip.parse::<std::net::Ipv4Addr>()
                    {
                        let o = v4.octets();
                        let cidr = format!("{}.{}.{}.0/24", o[0], o[1], o[2]);
                        if !iot_subnets.iter().any(|s| s == &cidr) {
                            iot_subnets.push(cidr);
                        }
                    }
                }
            }
        }
        (extra_ips, iot_subnets)
    }

    pub async fn discover_lifx_bulbs(
        &self,
        actor: &ActorContext,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
    ) -> DomainResult<Vec<sentinel_integrations::DiscoveredLifxBulb>> {
        require_scope(actor, PermissionScope::Observe)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;

        let mut merged_ips = target_ips;
        for ip in unifi_ips {
            if !merged_ips.iter().any(|x| x == &ip) {
                merged_ips.push(ip);
            }
        }
        let mut merged_subnets = scan_subnets;
        for sub in unifi_iot_subnets {
            if !merged_subnets.iter().any(|s| s == &sub) {
                merged_subnets.push(sub);
            }
        }

        // Also include any already-saved LIFX integration IPs/subnets
        if let Ok(list) = self.store.list_integrations().await
            && let Some(existing) = list.into_iter().find(|i| i.provider_key == "lifx")
            && let Ok((_, raw_cfg)) = self
                .store
                .get_integration_decrypted_config(existing.id)
                .await
            && let Ok(saved) = serde_json::from_value::<sentinel_integrations::LifxConfig>(raw_cfg)
        {
            for ip in saved.target_ips {
                if !merged_ips.iter().any(|x| x == &ip) {
                    merged_ips.push(ip);
                }
            }
            for sub in saved.scan_subnets {
                if !merged_subnets.iter().any(|s| s == &sub) {
                    merged_subnets.push(sub);
                }
            }
        }

        let cfg = sentinel_integrations::LifxConfig {
            broadcast_addrs: vec!["255.255.255.255".into()],
            target_ips: merged_ips,
            scan_subnets: merged_subnets,
            ..Default::default()
        };
        sentinel_integrations::discover_lifx_bulbs(&cfg, &[], 1500)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn connect_lifx_integration(
        &self,
        actor: &ActorContext,
        name: Option<String>,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
        bulb_matter_codes: std::collections::BTreeMap<String, String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        let existing = self
            .store
            .list_integrations()
            .await
            .map_err(map_storage)?
            .into_iter()
            .find(|i| i.provider_key == "lifx");

        let mut cfg = if let Some(ref ex) = existing
            && let Ok((_, raw)) = self.store.get_integration_decrypted_config(ex.id).await
        {
            serde_json::from_value::<sentinel_integrations::LifxConfig>(raw).unwrap_or_default()
        } else {
            sentinel_integrations::LifxConfig::default()
        };

        for ip in target_ips.into_iter().chain(unifi_ips) {
            let clean = ip.trim().to_string();
            if !clean.is_empty() && !cfg.target_ips.iter().any(|x| x == &clean) {
                cfg.target_ips.push(clean);
            }
        }
        for sub in scan_subnets.into_iter().chain(unifi_iot_subnets) {
            let clean = sub.trim().to_string();
            if !clean.is_empty() && !cfg.scan_subnets.iter().any(|x| x == &clean) {
                cfg.scan_subnets.push(clean);
            }
        }
        for (serial, code) in bulb_matter_codes {
            if !serial.trim().is_empty() && !code.trim().is_empty() {
                cfg.bulb_matter_codes
                    .insert(serial.trim().to_ascii_lowercase(), code.trim().to_string());
            }
        }

        let cfg_val =
            serde_json::to_value(&cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        let inst = if let Some(ex) = existing {
            let updated = self
                .store
                .update_integration_config(ex.id, cfg_val)
                .await
                .map_err(map_storage)?;
            let _ = self.sync_integration_instance(updated.id).await;
            self.runtime.request_integration_restart(updated.id);
            updated
        } else {
            let display_name = name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "LIFX Wi-Fi Lights".into());
            let created = self
                .create_integration(actor, "lifx".into(), display_name, true, cfg_val)
                .await?;
            let _ = self.sync_integration_instance(created.id).await;
            created
        };
        Ok(inst)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn configure_lifx_bulb(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        ip: Option<String>,
        name: Option<String>,
        room_name: Option<String>,
        matter_code: Option<String>,
        identify: bool,
        clear_room: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;

        // Resolve serial + ip either from an existing resource or direct parameters
        let mut resolved_serial = serial
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let mut resolved_ip = ip.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            if resolved_serial.is_none() {
                resolved_serial = res
                    .external_id
                    .strip_prefix("light:")
                    .map(str::to_string)
                    .or_else(|| {
                        res.metadata
                            .get("lifx_serial")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
            }
            if resolved_ip.is_none() {
                resolved_ip = res
                    .metadata
                    .get("lifx_ip")
                    .and_then(Value::as_str)
                    .or_else(|| res.state.get("ip").and_then(Value::as_str))
                    .map(str::to_string);
            }
        }

        let bulb_serial = resolved_serial.ok_or_else(|| {
            DomainError::Validation("LIFX bulb serial or resource_id is required".into())
        })?;
        let external_id = format!("light:{bulb_serial}");

        // Reuse existing LIFX integration WITHOUT triggering an extra concurrent restart/sync storm
        // right before SetLabel/SetGroup (which previously caused UDP packet collisions!).
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let existing_lifx = integrations.into_iter().find(|i| i.provider_key == "lifx");
        let mut added_new_target_ip = false;

        let inst = if let Some(ex) = existing_lifx {
            let (_, cur_cfg) = self
                .store
                .get_integration_decrypted_config(ex.id)
                .await
                .map_err(map_storage)?;
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            let mut cfg_changed = false;
            if let Some(ref ip_str) = resolved_ip
                && !lifx_cfg.target_ips.iter().any(|x| x == ip_str)
            {
                lifx_cfg.target_ips.push(ip_str.clone());
                cfg_changed = true;
                added_new_target_ip = true;
            }
            if let Some(ref mc) = matter_code
                && !mc.trim().is_empty()
                && lifx_cfg
                    .bulb_matter_codes
                    .get(&bulb_serial)
                    .map(String::as_str)
                    != Some(mc.trim())
            {
                lifx_cfg
                    .bulb_matter_codes
                    .insert(bulb_serial.clone(), mc.trim().to_string());
                cfg_changed = true;
            }
            if cfg_changed {
                let cfg_val = serde_json::to_value(&lifx_cfg)
                    .map_err(|e| DomainError::Internal(e.to_string()))?;
                self.store
                    .update_integration_config(ex.id, cfg_val)
                    .await
                    .map_err(map_storage)?
            } else {
                ex
            }
        } else {
            let mut matter_map = std::collections::BTreeMap::new();
            if let Some(ref mc) = matter_code
                && !mc.trim().is_empty()
            {
                matter_map.insert(bulb_serial.clone(), mc.trim().to_string());
            }
            let target_ips: Vec<String> = resolved_ip.clone().into_iter().collect();
            self.connect_lifx_integration(actor, None, target_ips, vec![], matter_map)
                .await?
        };

        let (_, cfg) = self
            .store
            .get_integration_decrypted_config(inst.id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get("lifx")
            .ok_or_else(|| DomainError::IntegrationUnavailable("lifx".into()))?;

        if identify {
            provider
                .execute_command(inst.id, &cfg, &external_id, "light.identify", &json!({}))
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            return Ok(json!({
                "ok": true,
                "identified": true,
                "integration_id": inst.id,
                "serial": bulb_serial,
            }));
        }

        // Apply on-bulb label and/or room directly over ACK-verified local UDP
        let mut wrote_bulb_nvram = false;
        let clean_name = name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let clean_room = room_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if let Some(ref next_name) = clean_name {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &external_id,
                    "light.set_label",
                    &json!({ "name": next_name }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            wrote_bulb_nvram = true;
        }
        if clear_room {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &external_id,
                    "light.set_room",
                    &json!({ "room_name": "", "clear_room": true }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            // Persist user-owned flag so even Matter 4.x firmware that ignores empty group labels
            // stays cleanly in "No Room" across future syncs until reassigned.
            if let Some(rid) = resource_id {
                let _ = self
                    .store
                    .set_resource_metadata_key(
                        rid,
                        "sentinel_room_cleared".into(),
                        Some(json!(true)),
                    )
                    .await;
            }
            wrote_bulb_nvram = true;
        } else if let Some(ref next_room) = clean_room {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &external_id,
                    "light.set_room",
                    &json!({ "room_name": next_room }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            if let Some(rid) = resource_id {
                let _ = self
                    .store
                    .set_resource_metadata_key(rid, "sentinel_room_cleared".into(), None)
                    .await;
            }
            wrote_bulb_nvram = true;
        }

        // Give bulb flash NVRAM a brief beat to settle after ACK before reading back full state
        if wrote_bulb_nvram {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }

        // Resync LIFX cleanly so renamed bulb, updated LightGroup rooms, and auto Apple HomeKit publishing apply live!
        let synced = self.sync_integration_instance(inst.id).await?;
        if added_new_target_ip {
            self.runtime.request_integration_restart(inst.id);
        }
        let homekit_published = synced
            .iter()
            .find(|r| r.external_id == external_id)
            .is_some_and(|r| r.apple_home_mode == AppleHomeMode::BridgedBySentinel);
        Ok(json!({
            "integration_id": inst.id,
            "serial": bulb_serial,
            "name": clean_name,
            "room_name": clean_room,
            "synced_resources": synced.len(),
            "homekit_published": homekit_published,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn migrate_lifx_bulb_wifi(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        bulb_ip: Option<String>,
        ssid: String,
        password: Option<String>,
        security: u8,
        target_subnet: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;

        let clean_ssid = ssid.trim().to_string();
        if clean_ssid.is_empty() {
            return Err(DomainError::Validation("Wi-Fi SSID is required".into()));
        }

        // Resolve serial + current IP from resource_id if provided
        let mut resolved_serial = serial
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let mut resolved_ip = bulb_ip
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            if resolved_serial.is_none() {
                resolved_serial = res
                    .metadata
                    .get("lifx_serial")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .or_else(|| res.external_id.strip_prefix("light:").map(str::to_string));
            }
            if resolved_ip.is_none() {
                resolved_ip = res
                    .metadata
                    .get("lifx_ip")
                    .and_then(Value::as_str)
                    .or_else(|| res.state.get("ip").and_then(Value::as_str))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
        }

        // If password was omitted, try auto-resolving the Wi-Fi passphrase from UniFi Network server-side
        let mut resolved_password = password.unwrap_or_default();
        let mut resolved_security = security;
        if resolved_password.is_empty()
            && let Ok(integrations) = self.store.list_integrations().await
            && let Some(unifi_inst) = integrations
                .into_iter()
                .find(|i| i.provider_key == "unifi_network" && i.enabled)
            && let Ok((_, unifi_cfg)) = self
                .store
                .get_integration_decrypted_config(unifi_inst.id)
                .await
            && let Some(unifi_provider) = self.registry.get("unifi_network")
            && let Ok(cmd_res) = unifi_provider
                .execute_command(
                    unifi_inst.id,
                    &unifi_cfg,
                    "gateway",
                    "network.get_guest_wifi",
                    &json!({}),
                )
                .await
            && let Some(wlans) = cmd_res.output.get("wlans").and_then(Value::as_array)
            && let Some(matched) = wlans.iter().find(|w| {
                w.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.eq_ignore_ascii_case(&clean_ssid))
            })
        {
            if let Some(pass) = matched.get("passphrase").and_then(Value::as_str) {
                resolved_password = pass.to_string();
            }
            if resolved_security == 0 {
                let sec = matched
                    .get("security")
                    .and_then(Value::as_str)
                    .unwrap_or("wpapsk");
                resolved_security =
                    if sec.eq_ignore_ascii_case("open") || resolved_password.is_empty() {
                        1
                    } else {
                        5
                    };
            }
        }

        // Persist target IoT subnet (and any UniFi-detected IoT subnets) AND saved Wi-Fi password
        // into the encrypted LIFX config so the user never has to re-enter it.
        let mut extra_subnets: Vec<String> = Vec::new();
        if let Some(sub) = target_subnet
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            extra_subnets.push(sub);
        }
        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !extra_subnets.iter().any(|x| x == &s) {
                extra_subnets.push(s);
            }
        }
        if !extra_subnets.is_empty() {
            let _ = self
                .connect_lifx_integration(
                    actor,
                    None,
                    vec![],
                    extra_subnets.clone(),
                    std::collections::BTreeMap::new(),
                )
                .await;
        }
        if !resolved_password.is_empty() {
            let _ = self
                .save_lifx_wifi_profile(
                    actor,
                    clean_ssid.clone(),
                    Some(resolved_password.clone()),
                    extra_subnets.first().cloned(),
                )
                .await;
        }

        let mut out = sentinel_integrations::migrate_lifx_bulb_wifi(
            resolved_serial.as_deref(),
            resolved_ip.as_deref(),
            &clean_ssid,
            &resolved_password,
            resolved_security,
        )
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        if let Some(obj) = out.as_object_mut() {
            obj.insert("saved_subnets".into(), json!(extra_subnets));
            obj.insert(
                "used_unifi_passphrase".into(),
                json!(!resolved_password.is_empty()),
            );
        }
        Ok(out)
    }

    /// Returns saved (encrypted) LIFX Wi-Fi onboarding credentials merged with UniFi WLAN
    /// passphrases so admins never have to re-type their IoT Wi-Fi password and can edit it anytime.
    pub async fn get_lifx_wifi_profile(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;

        let mut passwords_by_ssid: BTreeMap<String, String> = BTreeMap::new();
        let mut unifi_default_ssid: Option<String> = None;

        // 1. Auto-populate from UniFi Network WLANs (server-side, Admin-only)
        if let Some(unifi_inst) = integrations
            .iter()
            .find(|i| i.provider_key == "unifi_network" && i.enabled)
            && let Ok((_, unifi_cfg)) = self
                .store
                .get_integration_decrypted_config(unifi_inst.id)
                .await
            && let Some(unifi_provider) = self.registry.get("unifi_network")
            && let Ok(cmd_res) = unifi_provider
                .execute_command(
                    unifi_inst.id,
                    &unifi_cfg,
                    "gateway",
                    "network.get_guest_wifi",
                    &json!({}),
                )
                .await
            && let Some(wlans) = cmd_res.output.get("wlans").and_then(Value::as_array)
        {
            for w in wlans {
                if w.get("enabled").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                let Some(name) = w
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if let Some(pass) = w.get("passphrase").and_then(Value::as_str)
                    && !pass.is_empty()
                {
                    passwords_by_ssid.insert(name.to_string(), pass.to_string());
                }
                let lower = name.to_ascii_lowercase();
                if unifi_default_ssid.is_none()
                    && (lower.contains("iot") || lower.contains("smart") || lower.contains("vlan"))
                {
                    unifi_default_ssid = Some(name.to_string());
                }
            }
        }

        // 2. Overlay any user-saved passwords from the encrypted LIFX integration config
        let mut saved_ssids: Vec<String> = Vec::new();
        let mut default_ssid: Option<String> = None;
        let mut scan_subnets: Vec<String> = Vec::new();
        if let Some(lifx_inst) = integrations.iter().find(|i| i.provider_key == "lifx")
            && let Ok((_, lifx_raw)) = self
                .store
                .get_integration_decrypted_config(lifx_inst.id)
                .await
        {
            let lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(lifx_raw).unwrap_or_default();
            default_ssid = lifx_cfg.default_wifi_ssid.filter(|s| !s.trim().is_empty());
            scan_subnets = lifx_cfg.scan_subnets;
            for (k, v) in lifx_cfg.saved_wifi_passwords {
                if !v.is_empty() {
                    saved_ssids.push(k.clone());
                    passwords_by_ssid.insert(k, v);
                }
            }
        }

        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !scan_subnets.iter().any(|x| x == &s) {
                scan_subnets.push(s);
            }
        }

        Ok(json!({
            "default_ssid": default_ssid.or(unifi_default_ssid).unwrap_or_default(),
            "passwords_by_ssid": passwords_by_ssid,
            "saved_ssids": saved_ssids,
            "scan_subnets": scan_subnets,
        }))
    }

    /// Saves or updates a Wi-Fi SSID + password (encrypted at rest in the LIFX integration config)
    /// and optional IoT scan subnet so admins never have to re-type credentials and can update
    /// them anytime if their Wi-Fi password changes.
    pub async fn save_lifx_wifi_profile(
        &self,
        actor: &ActorContext,
        ssid: String,
        password: Option<String>,
        target_subnet: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_ssid = ssid.trim().to_string();
        if clean_ssid.is_empty() {
            return Err(DomainError::Validation("Wi-Fi SSID is required".into()));
        }

        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let existing_lifx = integrations.into_iter().find(|i| i.provider_key == "lifx");
        let inst = if let Some(ex) = existing_lifx {
            ex
        } else {
            self.connect_lifx_integration(
                actor,
                None,
                vec![],
                target_subnet.clone().into_iter().collect(),
                BTreeMap::new(),
            )
            .await?
        };

        let (_, cur_cfg) = self
            .store
            .get_integration_decrypted_config(inst.id)
            .await
            .map_err(map_storage)?;
        let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
            serde_json::from_value(cur_cfg).unwrap_or_default();

        lifx_cfg.default_wifi_ssid = Some(clean_ssid.clone());
        if let Some(pw) = password {
            if pw.is_empty() {
                lifx_cfg.saved_wifi_passwords.remove(&clean_ssid);
            } else {
                lifx_cfg.saved_wifi_passwords.insert(clean_ssid.clone(), pw);
            }
        }
        let mut added_subnet = false;
        if let Some(sub) = target_subnet
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            && !lifx_cfg.scan_subnets.iter().any(|x| x == &sub)
        {
            lifx_cfg.scan_subnets.push(sub);
            added_subnet = true;
        }
        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !lifx_cfg.scan_subnets.iter().any(|x| x == &s) {
                lifx_cfg.scan_subnets.push(s);
                added_subnet = true;
            }
        }

        let cfg_val =
            serde_json::to_value(&lifx_cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        self.store
            .update_integration_config(inst.id, cfg_val)
            .await
            .map_err(map_storage)?;
        if added_subnet {
            self.runtime.request_integration_restart(inst.id);
        }

        Ok(json!({
            "saved": true,
            "ssid": clean_ssid,
            "password_saved": lifx_cfg.saved_wifi_passwords.contains_key(&clean_ssid),
            "scan_subnets": lifx_cfg.scan_subnets,
        }))
    }

    /// Moves any Wi-Fi bulb (e.g. LIFX) directly onto a target UniFi VLAN (such as IoT)
    /// using UniFi Virtual Network Override + wireless reconnect — zero bulb reset, zero
    /// switch flipping, zero password re-entry, and works even when the bulb is flipped off.
    #[allow(clippy::too_many_arguments)]
    pub async fn move_bulb_to_unifi_vlan(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        mac: Option<String>,
        network_id: Option<String>,
        network_name: Option<String>,
        clear: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;

        let mut resolved_mac = mac.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let mut bulb_name: Option<String> = None;
        let mut previous_ip: Option<String> = None;

        if resolved_mac.is_none()
            && let Some(s) = serial
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        {
            resolved_mac = Some(s);
        }

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            bulb_name = Some(res.name.clone());
            previous_ip = res
                .metadata
                .get("lifx_ip")
                .and_then(Value::as_str)
                .or_else(|| res.state.get("ip").and_then(Value::as_str))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if resolved_mac.is_none() {
                resolved_mac = res
                    .metadata
                    .get("lifx_serial")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| res.external_id.strip_prefix("light:").map(str::to_string));
            }
        }

        let target_mac = resolved_mac.ok_or_else(|| {
            DomainError::Validation("Bulb MAC address, serial, or resource_id is required".into())
        })?;
        let target_serial_hex: String = target_mac
            .chars()
            .filter(char::is_ascii_hexdigit)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        let target_light_ext = format!("light:{target_serial_hex}");

        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let unifi_inst = integrations
            .iter()
            .find(|i| i.provider_key == "unifi_network" && i.enabled)
            .cloned()
            .ok_or_else(|| {
                DomainError::IntegrationUnavailable(
                    "UniFi Network integration is not connected".into(),
                )
            })?;
        let (_, unifi_cfg) = self
            .store
            .get_integration_decrypted_config(unifi_inst.id)
            .await
            .map_err(map_storage)?;
        let unifi_provider = self
            .registry
            .get("unifi_network")
            .ok_or_else(|| DomainError::IntegrationUnavailable("unifi_network".into()))?;

        let cmd_res = unifi_provider
            .execute_command(
                unifi_inst.id,
                &unifi_cfg,
                "gateway",
                "network.set_client_vlan_override",
                &json!({
                    "mac": target_mac,
                    "network_id": network_id,
                    "network_name": network_name,
                    "clear": clear,
                    "reconnect": true,
                    "name": bulb_name,
                }),
            )
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        // Ensure LIFX watches the target VLAN's /24 subnet so Sentinel discovers the bulb's new IP immediately
        let target_subnet = cmd_res
            .output
            .get("subnet")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let lifx_inst = integrations
            .iter()
            .find(|i| i.provider_key == "lifx" && i.enabled)
            .cloned();

        let mut lifx_cfg_updated = false;
        if let Some(ref lifx) = lifx_inst
            && let Some(ref sub) = target_subnet
            && let Ok((_, cur_cfg)) = self.store.get_integration_decrypted_config(lifx.id).await
        {
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            if !lifx_cfg.scan_subnets.iter().any(|x| x == sub) {
                lifx_cfg.scan_subnets.push(sub.clone());
                if let Ok(cfg_val) = serde_json::to_value(&lifx_cfg) {
                    let _ = self.store.update_integration_config(lifx.id, cfg_val).await;
                    lifx_cfg_updated = true;
                }
            }
        }

        // Immediately persist the target VLAN network & ID on the bulb's SQLite metadata
        // so refreshes never flicker back to the old VLAN while DHCP renews!
        let resolved_net_name = cmd_res
            .output
            .get("network_name")
            .and_then(Value::as_str)
            .unwrap_or("Default")
            .to_string();
        let resolved_vlan = cmd_res.output.get("vlan").and_then(Value::as_i64);
        if let Some(rid) = resource_id {
            let _ = self
                .store
                .set_resource_metadata_key(
                    rid,
                    "wifi_network".into(),
                    Some(json!(resolved_net_name)),
                )
                .await;
            let _ = self
                .store
                .set_resource_metadata_key(rid, "wifi_vlan".into(), resolved_vlan.map(|v| json!(v)))
                .await;
        }
        if let Some(ref lifx) = lifx_inst
            && lifx_cfg_updated
        {
            self.runtime.request_integration_restart(lifx.id);
        }

        let mut out = cmd_res.output;
        if let Some(obj) = out.as_object_mut() {
            obj.insert("unifi_instance_id".into(), json!(unifi_inst.id));
            if let Some(ref lifx) = lifx_inst {
                obj.insert("lifx_instance_id".into(), json!(lifx.id));
            }
            obj.insert("target_light_ext".into(), json!(target_light_ext));
            if let Some(ref prev) = previous_ip {
                obj.insert("previous_ip".into(), json!(prev));
            }
        }
        Ok(out)
    }

    /// Background reconciliation helper called asynchronously after `move_bulb_to_unifi_vlan`
    /// returns to the client: waits for the bulb to renew DHCP on the new VLAN (up to ~34s),
    /// discovers its new IP, updates `lifx.target_ips`, and resyncs UniFi + LIFX so every
    /// connected client receives the live `Healthy` + new VLAN IP update automatically.
    pub async fn reconcile_lifx_vlan_move(
        &self,
        unifi_instance_id: IntegrationInstanceId,
        lifx_instance_id: Option<IntegrationInstanceId>,
        target_light_ext: String,
        previous_ip: Option<String>,
    ) {
        let mut discovered_ip: Option<String> = None;
        let wait_schedule_ms = [3000u64, 3000, 4000, 4000, 5000, 5000, 5000, 5000];
        for wait_ms in wait_schedule_ms {
            tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
            let _ = self.sync_integration_instance(unifi_instance_id).await;
            if let Some(lifx_id) = lifx_instance_id
                && let Ok(synced) = self.sync_integration_instance(lifx_id).await
                && let Some(found) = synced.iter().find(|r| r.external_id == target_light_ext)
            {
                let cur_ip = found
                    .metadata
                    .get("lifx_ip")
                    .and_then(Value::as_str)
                    .or_else(|| found.state.get("ip").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if let Some(ref ip) = cur_ip {
                    discovered_ip = Some(ip.clone());
                    if previous_ip.as_deref() != Some(ip.as_str()) {
                        break;
                    }
                }
            }
        }
        if let Some(lifx_id) = lifx_instance_id
            && let Some(ref new_ip) = discovered_ip
            && previous_ip.as_deref() != Some(new_ip.as_str())
            && let Ok((_, cur_cfg)) = self.store.get_integration_decrypted_config(lifx_id).await
        {
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            if let Some(ref old_ip) = previous_ip {
                lifx_cfg.target_ips.retain(|x| x != old_ip);
            }
            if !lifx_cfg.target_ips.iter().any(|x| x == new_ip) {
                lifx_cfg.target_ips.push(new_ip.clone());
            }
            if let Ok(cfg_val) = serde_json::to_value(&lifx_cfg) {
                let _ = self.store.update_integration_config(lifx_id, cfg_val).await;
                self.runtime.request_integration_restart(lifx_id);
            }
            let _ = self.sync_integration_instance(unifi_instance_id).await;
            let _ = self.sync_integration_instance(lifx_id).await;
        }
    }

    /// Renames, moves to another room (creating it on the Bridge if needed), removes from room,
    /// or blinks/identifies a Philips Hue light directly against the local Hue Bridge CLIP v2 API.
    pub async fn configure_hue_bulb(
        &self,
        actor: &ActorContext,
        resource_id: ResourceId,
        name: Option<String>,
        room_name: Option<String>,
        identify: bool,
        clear_room: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;

        let res = self
            .store
            .get_resource(resource_id)
            .await
            .map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        if inst.provider_key != "philips_hue" {
            return Err(DomainError::Validation(
                "Selected resource does not belong to Philips Hue".into(),
            ));
        }
        let provider = self
            .registry
            .get("philips_hue")
            .ok_or_else(|| DomainError::IntegrationUnavailable("philips_hue".into()))?;

        if identify {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &res.external_id,
                    "light.identify",
                    &json!({}),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            return Ok(json!({
                "ok": true,
                "identified": true,
                "resource_id": res.id,
                "name": res.name,
            }));
        }

        let mut updated_name: Option<String> = None;
        if let Some(next_name) = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &res.external_id,
                    "light.set_label",
                    &json!({ "name": next_name }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            updated_name = Some(next_name);
        }

        let mut updated_room: Option<String> = None;
        let mut created_room = false;
        if clear_room {
            provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &res.external_id,
                    "light.set_room",
                    &json!({ "room_name": "", "clear_room": true }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            updated_room = Some(String::new());
        } else if let Some(next_room) = room_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            let room_res = provider
                .execute_command(
                    inst.id,
                    &cfg,
                    &res.external_id,
                    "light.set_room",
                    &json!({ "room_name": next_room }),
                )
                .await
                .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
            created_room = room_res
                .output
                .get("created_room")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            updated_room = Some(next_room);
        }

        let synced = self.sync_integration_instance(inst.id).await?;
        Ok(json!({
            "ok": true,
            "resource_id": res.id,
            "name": updated_name,
            "room_name": updated_room,
            "created_room": created_room,
            "synced_resources": synced.len(),
        }))
    }

    pub async fn provision_lifx_softap_wifi(
        &self,
        actor: &ActorContext,
        ssid: String,
        password: String,
        security: u8,
        bulb_ap_ip: Option<String>,
    ) -> DomainResult<Value> {
        self.migrate_lifx_bulb_wifi(
            actor,
            None,
            None,
            bulb_ap_ip,
            ssid,
            Some(password),
            security,
            None,
        )
        .await
    }

    /// Creates a `unifi_network` integration server-side by reusing the already-encrypted
    /// UniFi OS host and credentials from an existing `unifi_protect` integration (zero secret exposure).
    pub async fn connect_unifi_network_from_protect(
        &self,
        actor: &ActorContext,
        name: Option<String>,
        site: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let protect = integrations
            .into_iter()
            .find(|i| i.provider_key == "unifi_protect")
            .ok_or_else(|| {
                DomainError::NotFound(
                    "No existing UniFi Protect integration found to reuse credentials from".into(),
                )
            })?;
        let (_, protect_cfg) = self
            .store
            .get_integration_decrypted_config(protect.id)
            .await
            .map_err(map_storage)?;

        let host = protect_cfg
            .get("host")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_string();
        if host.is_empty() {
            return Err(DomainError::Validation(
                "Existing UniFi Protect integration has no host configured".into(),
            ));
        }
        let accept_invalid = protect_cfg
            .get("accept_invalid_certs")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let mut net_cfg = serde_json::Map::new();
        net_cfg.insert("host".into(), json!(host));
        net_cfg.insert(
            "site".into(),
            json!(
                site.filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "default".into())
            ),
        );
        net_cfg.insert("verify_tls".into(), json!(!accept_invalid));
        if let Some(u) = protect_cfg.get("username").and_then(Value::as_str)
            && !u.is_empty()
        {
            net_cfg.insert("username".into(), json!(u));
        }
        if let Some(p) = protect_cfg.get("password").and_then(Value::as_str)
            && !p.is_empty()
        {
            net_cfg.insert("password".into(), json!(p));
        }
        if let Some(k) = protect_cfg.get("api_key").and_then(Value::as_str)
            && !k.is_empty()
        {
            net_cfg.insert("api_key".into(), json!(k));
        }

        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("UniFi Network ({host})"));
        let inst = self
            .create_integration(
                actor,
                "unifi_network".into(),
                display_name,
                true,
                Value::Object(net_cfg),
            )
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }

    /// Automatically bridges live telemetry from Thermostats, Network Devices, and Smart Outlets
    /// into matching Sentinel House assets so House Registry displays live observations & Connected status.
    pub async fn bridge_resource_to_house_telemetry(&self, resource: &Resource) {
        if !matches!(
            resource.kind,
            ResourceKind::Thermostat | ResourceKind::NetworkDevice | ResourceKind::Outlet
        ) {
            return;
        }
        let Ok(assets) = self.store.list_house_assets(None).await else {
            return;
        };
        if assets.is_empty() {
            return;
        }

        let res_id_str = resource.id.to_string();
        let res_name_lower = resource.name.to_ascii_lowercase();
        let res_model_lower = resource.model.as_deref().unwrap_or("").to_ascii_lowercase();

        // 1. Prefer an explicitly linked House asset; otherwise match intelligently by system + name/role.
        let target_asset = assets
            .iter()
            .find(|a| a.linked_resource_id.as_deref() == Some(res_id_str.as_str()))
            .cloned()
            .or_else(|| match resource.kind {
                ResourceKind::Thermostat => assets
                    .iter()
                    .find(|a| {
                        a.system_id == "sys-hvac"
                            && (a.name.to_ascii_lowercase().contains("thermostat")
                                || a.name.to_ascii_lowercase().contains("ecobee")
                                || a.name.to_ascii_lowercase().contains("zone controller"))
                    })
                    .or_else(|| assets.iter().find(|a| a.system_id == "sys-hvac"))
                    .cloned(),
                ResourceKind::NetworkDevice => {
                    let role = resource
                        .state
                        .get("device_role")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    assets
                        .iter()
                        .find(|a| {
                            a.system_id == "sys-network"
                                && (a.name.to_ascii_lowercase().contains(&res_name_lower)
                                    || (!res_model_lower.is_empty()
                                        && a.model
                                            .as_deref()
                                            .unwrap_or("")
                                            .to_ascii_lowercase()
                                            .contains(&res_model_lower))
                                    || ((role == "udm" || role == "ugw" || role == "uxg")
                                        && a.name.to_ascii_lowercase().contains("gateway"))
                                    || (role == "usw"
                                        && a.name.to_ascii_lowercase().contains("switch"))
                                    || (role == "uap"
                                        && (a.name.to_ascii_lowercase().contains("access point")
                                            || a.name.to_ascii_lowercase().contains("ap"))))
                        })
                        .cloned()
                }
                ResourceKind::Outlet => assets
                    .iter()
                    .find(|a| {
                        a.name.to_ascii_lowercase().contains(&res_name_lower)
                            || res_name_lower.contains(&a.name.to_ascii_lowercase())
                    })
                    .cloned(),
                _ => None,
            });

        let Some(mut asset) = target_asset else {
            return;
        };

        let desired_conn = match resource.health {
            ResourceHealth::Healthy => "connected",
            ResourceHealth::Degraded => "degraded",
            ResourceHealth::Unreachable => "not_connected",
            ResourceHealth::Unknown => "unknown",
        };
        if asset.linked_resource_id.as_deref() != Some(res_id_str.as_str())
            || asset.connectivity_status != desired_conn
        {
            asset.linked_resource_id = Some(res_id_str);
            asset.connectivity_status = desired_conn.to_string();
            asset.updated_at = Utc::now();
            let _ = self.store.upsert_house_asset(&asset).await;
        }

        let now = Utc::now();
        let source = format!("sentinel:{}", resource.name);
        let mut metrics: Vec<(&str, Value, Option<&str>)> = Vec::new();
        if let Some(obj) = resource.state.as_object() {
            for (key, unit) in [
                ("current_temp_f", Some("°F")),
                ("target_temp_f", Some("°F")),
                ("humidity_pct", Some("%")),
                ("hvac_state", None),
                ("air_quality", None),
                ("poe_watts", Some("W")),
                ("power_watts", Some("W")),
                ("connected_clients", Some("clients")),
                ("wan_latency_ms", Some("ms")),
            ] {
                if let Some(val) = obj.get(key)
                    && !val.is_null()
                {
                    metrics.push((key, val.clone(), unit));
                }
            }
        }

        for (metric, value, unit) in metrics {
            let obs = HouseObservation {
                id: format!("obs-{}", Uuid::now_v7()),
                asset_id: asset.id.clone(),
                metric: metric.to_string(),
                value,
                unit: unit.map(str::to_string),
                source: source.clone(),
                quality: "live".into(),
                observed_at: now,
                stale: false,
                metadata: json!({"resource_id": resource.id}),
            };
            let _ = self.store.insert_house_observation(&obs).await;
        }
    }

    /// Runs discovery & state reconciliation for a single integration instance,
    /// refreshing both durable SQLite records and the authoritative in-memory live state registry.
    pub async fn sync_integration_instance(
        &self,
        instance_id: IntegrationInstanceId,
    ) -> DomainResult<Vec<Resource>> {
        let (inst, config) = self
            .store
            .get_integration_decrypted_config(instance_id)
            .await
            .map_err(map_storage)?;
        if !inst.enabled {
            return Ok(Vec::new());
        }
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            DomainError::IntegrationUnavailable(format!("provider '{}' missing", inst.provider_key))
        })?;

        match provider.discover_and_sync(instance_id, &config).await {
            Ok(mut discovered) => {
                let existing_all = self.store.list_resources().await.unwrap_or_default();
                let existing_for_inst: HashMap<String, Resource> = existing_all
                    .iter()
                    .filter(|r| r.integration_instance_id == instance_id)
                    .map(|r| (r.external_id.clone(), r.clone()))
                    .collect();

                // Build UniFi live Wi-Fi / VLAN client lookup (by normalized MAC hex + IP)
                // so LIFX bulbs automatically show which Wi-Fi SSID / VLAN they are connected to.
                let mut wifi_by_mac: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
                    HashMap::new();
                let mut wifi_by_ip: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
                    HashMap::new();
                if inst.provider_key == "lifx" {
                    for res in &existing_all {
                        if let Some(clients) =
                            res.state.get("active_clients").and_then(Value::as_array)
                        {
                            for c in clients {
                                let essid = c
                                    .get("essid")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                let network = c
                                    .get("network")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                if essid.is_empty() && network.is_empty() {
                                    continue;
                                }
                                let vlan = c.get("vlan").and_then(Value::as_i64);
                                let signal = c.get("signal").and_then(Value::as_i64);
                                let info = (essid, network, vlan, signal);
                                if let Some(mac) = c.get("mac").and_then(Value::as_str) {
                                    let norm: String = mac
                                        .chars()
                                        .filter(char::is_ascii_hexdigit)
                                        .map(|ch| ch.to_ascii_lowercase())
                                        .collect();
                                    if norm.len() == 12 {
                                        wifi_by_mac.insert(norm, info.clone());
                                    }
                                }
                                if let Some(ip) = c.get("ip").and_then(Value::as_str) {
                                    let clean_ip = ip.trim();
                                    if !clean_ip.is_empty() {
                                        wifi_by_ip.insert(clean_ip.to_string(), info);
                                    }
                                }
                            }
                        }
                    }
                }

                // LIFX identity guard, explicit "No Room" enforcement, & UniFi Wi-Fi enrichment:
                // Never overwrite a bulb's saved name or drop it from its room if a UDP reply timed out!
                let mut confirmed_lifx_light_groups: HashMap<String, String> = HashMap::new();
                let mut restored_room_members: HashMap<String, Vec<String>> = HashMap::new();
                let mut cleared_room_lights: HashSet<String> = HashSet::new();
                if inst.provider_key == "lifx" {
                    for item in &mut discovered {
                        if item.kind != ResourceKind::Light {
                            continue;
                        }
                        let prev = existing_for_inst.get(&item.external_id);
                        let label_confirmed = item
                            .metadata
                            .get("lifx_label_confirmed")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let group_confirmed = item
                            .metadata
                            .get("lifx_group_confirmed")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let user_cleared_room = prev.is_some_and(|p| {
                            p.metadata
                                .get("sentinel_room_cleared")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                        });

                        if !label_confirmed
                            && let Some(prev_res) = prev
                            && !prev_res.name.trim().is_empty()
                        {
                            item.name = prev_res.name.clone();
                        }

                        if user_cleared_room {
                            // User explicitly removed this bulb to "No Room"
                            item.metadata.insert("lifx_room".into(), json!(""));
                            item.metadata.insert("lifx_group_id".into(), json!(""));
                            if let Some(obj) = item.state.as_object_mut() {
                                obj.insert("room_name".into(), json!(""));
                            }
                            cleared_room_lights.insert(item.external_id.clone());
                            confirmed_lifx_light_groups
                                .insert(item.external_id.clone(), String::new());
                        } else if !group_confirmed
                            && let Some(prev_res) = prev
                            && let Some(prev_room) = prev_res
                                .metadata
                                .get("lifx_room")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        {
                            let prev_gid = prev_res
                                .metadata
                                .get("lifx_group_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            item.metadata.insert("lifx_room".into(), json!(prev_room));
                            if !prev_gid.is_empty() {
                                item.metadata
                                    .insert("lifx_group_id".into(), json!(prev_gid));
                                restored_room_members
                                    .entry(format!("group:{prev_gid}"))
                                    .or_default()
                                    .push(item.external_id.clone());
                            }
                            if let Some(obj) = item.state.as_object_mut() {
                                obj.insert("room_name".into(), json!(prev_room));
                            }
                        } else if group_confirmed {
                            let cur_gid = item
                                .metadata
                                .get("lifx_group_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            confirmed_lifx_light_groups.insert(item.external_id.clone(), cur_gid);
                        }

                        // Attach live UniFi Wi-Fi SSID / VLAN / signal (matched by serial MAC or IP)
                        let serial_hex = item
                            .metadata
                            .get("lifx_serial")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let ip_str = item
                            .metadata
                            .get("lifx_ip")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        if let Some((essid, network, vlan, signal)) = wifi_by_mac
                            .get(&serial_hex)
                            .or_else(|| wifi_by_ip.get(ip_str))
                        {
                            if !essid.is_empty() {
                                item.metadata.insert("wifi_ssid".into(), json!(essid));
                                if let Some(obj) = item.state.as_object_mut() {
                                    obj.insert("wifi_ssid".into(), json!(essid));
                                }
                            }
                            if !network.is_empty() {
                                item.metadata.insert("wifi_network".into(), json!(network));
                                if let Some(obj) = item.state.as_object_mut() {
                                    obj.insert("wifi_network".into(), json!(network));
                                }
                            }
                            if let Some(v) = vlan {
                                item.metadata.insert("wifi_vlan".into(), json!(v));
                            }
                            if let Some(sig) = signal {
                                item.metadata.insert("wifi_signal_dbm".into(), json!(sig));
                            }
                        } else if let Some(prev_res) = prev {
                            // Keep last known Wi-Fi network until UniFi refreshes
                            for key in ["wifi_ssid", "wifi_network", "wifi_vlan", "wifi_signal_dbm"]
                            {
                                if let Some(val) = prev_res.metadata.get(key) {
                                    item.metadata.insert(key.into(), val.clone());
                                }
                            }
                        }
                    }

                    // Strip explicitly room-cleared bulbs from emitted LIFX LightGroups
                    // and drop any LightGroup that becomes empty as a result.
                    if !cleared_room_lights.is_empty() {
                        discovered.retain_mut(|item| {
                            if item.kind != ResourceKind::LightGroup {
                                return true;
                            }
                            let filtered: Vec<String> = item
                                .metadata
                                .get("member_light_external_ids")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|v| v.as_str().map(str::to_string))
                                        .filter(|ext| !cleared_room_lights.contains(ext))
                                        .collect()
                                })
                                .unwrap_or_default();
                            if filtered.is_empty() {
                                return false;
                            }
                            item.metadata
                                .insert("member_light_external_ids".into(), json!(filtered));
                            true
                        });
                    }

                    // Preserve offline / mid-VLAN-move LIFX bulbs inside their existing LightGroup
                    // so moving a bulb to IoT or flipping a switch NEVER drops it out of its room!
                    let discovered_light_exts: HashSet<String> = discovered
                        .iter()
                        .filter(|i| i.kind == ResourceKind::Light)
                        .map(|i| i.external_id.clone())
                        .collect();
                    for (prev_ext, prev_res) in &existing_for_inst {
                        if prev_res.kind != ResourceKind::Light
                            || discovered_light_exts.contains(prev_ext)
                        {
                            continue;
                        }
                        if prev_res
                            .metadata
                            .get("sentinel_room_cleared")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let prev_gid = prev_res
                            .metadata
                            .get("lifx_group_id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        if !prev_gid.is_empty() {
                            restored_room_members
                                .entry(format!("group:{prev_gid}"))
                                .or_default()
                                .push(prev_ext.clone());
                        }
                    }

                    // Ensure restored unconfirmed OR temporarily offline bulbs remain listed inside
                    // any matching emitted LightGroup so rooms never flicker empty!
                    if !restored_room_members.is_empty() {
                        for item in &mut discovered {
                            if item.kind != ResourceKind::LightGroup {
                                continue;
                            }
                            if let Some(extra) = restored_room_members.get(&item.external_id) {
                                let mut list: Vec<String> = item
                                    .metadata
                                    .get("member_light_external_ids")
                                    .and_then(Value::as_array)
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|v| v.as_str().map(str::to_string))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                for ext in extra {
                                    if !list.contains(ext) {
                                        list.push(ext.clone());
                                    }
                                }
                                item.metadata
                                    .insert("member_light_external_ids".into(), json!(list));
                            }
                        }
                    }
                }

                let already_published: BTreeSet<ResourceId> = self
                    .store
                    .list_homekit_published()
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|p| p.published)
                    .map(|p| p.resource_id)
                    .collect();
                let mut homekit_changed = false;
                let mut synced = Vec::with_capacity(discovered.len());
                let mut synced_group_ext_ids: HashSet<String> = HashSet::new();
                for item in discovered {
                    if item.kind == ResourceKind::LightGroup {
                        synced_group_ext_ids.insert(item.external_id.clone());
                    }
                    let mut res = self
                        .store
                        .upsert_resource_by_external_id(
                            instance_id,
                            item.external_id,
                            item.name,
                            item.kind,
                            item.manufacturer,
                            item.model,
                            item.firmware_version,
                            item.health,
                            TrustState::Authorized,
                            item.default_apple_home_mode,
                            item.capabilities,
                            item.state,
                            item.metadata,
                        )
                        .await
                        .map_err(map_storage)?;
                    let should_auto_bridge =
                        res.apple_home_mode == AppleHomeMode::BridgedBySentinel;
                    if should_auto_bridge
                        && !already_published.contains(&res.id)
                        && let Some(cat) = recommended_category(&res)
                        && self
                            .store
                            .set_homekit_published(res.id, cat, true, json!({}))
                            .await
                            .is_ok()
                    {
                        res.apple_home_mode = AppleHomeMode::BridgedBySentinel;
                        homekit_changed = true;
                    }
                    self.runtime
                        .record_observed_resource(&res, None, true)
                        .await;
                    self.bridge_resource_to_house_telemetry(&res).await;
                    synced.push(res);
                }

                // Prune stale LightGroups so moving/removing the last bulb out of a room NEVER
                // leaves a ghost duplicate room in SQLite!
                if inst.provider_key == "lifx" && !confirmed_lifx_light_groups.is_empty() {
                    for (ext_id, old_res) in &existing_for_inst {
                        if old_res.kind != ResourceKind::LightGroup
                            || synced_group_ext_ids.contains(ext_id)
                        {
                            continue;
                        }
                        let old_gid = old_res
                            .metadata
                            .get("lifx_group_id")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let old_members: Vec<&str> = old_res
                            .metadata
                            .get("member_light_external_ids")
                            .and_then(Value::as_array)
                            .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                            .unwrap_or_default();
                        let all_members_moved = old_members.is_empty()
                            || old_members.iter().all(|member_ext| {
                                confirmed_lifx_light_groups
                                    .get(*member_ext)
                                    .is_some_and(|new_gid| new_gid != old_gid)
                            });
                        if all_members_moved {
                            let _ = self.store.delete_resource(old_res.id).await;
                        }
                    }
                } else if inst.provider_key == "philips_hue"
                    && synced.iter().any(|r| r.kind == ResourceKind::Light)
                {
                    // When a Hue Room loses its last bulb, the Bridge removes its `grouped_light`
                    // service; delete stale Hue LightGroups no longer returned by the Bridge.
                    for (ext_id, old_res) in &existing_for_inst {
                        if old_res.kind == ResourceKind::LightGroup
                            && !synced_group_ext_ids.contains(ext_id)
                        {
                            let _ = self.store.delete_resource(old_res.id).await;
                        }
                    }
                }
                if homekit_changed {
                    self.homekit.refresh_mdns().await;
                }
                self.store
                    .update_integration_health(
                        instance_id,
                        IntegrationHealthStatus::Healthy,
                        None,
                        0,
                        true,
                    )
                    .await
                    .map_err(map_storage)?;
                self.runtime
                    .emit_integration_lifecycle(
                        instance_id,
                        IntegrationHealthStatus::Healthy,
                        0,
                        None,
                    )
                    .await;
                self.events
                    .publish(DomainEvent::new(
                        "integration.synced",
                        format!("integration:{}", inst.provider_key),
                        None,
                        json!({"instance_id": instance_id, "resource_count": synced.len()}),
                    ))
                    .await;
                Ok(synced)
            }
            Err(err) => {
                self.store
                    .update_integration_health(
                        instance_id,
                        IntegrationHealthStatus::Degraded,
                        Some(err.to_string()),
                        inst.reconnect_attempts + 1,
                        false,
                    )
                    .await
                    .map_err(map_storage)?;
                self.runtime
                    .emit_integration_lifecycle(
                        instance_id,
                        IntegrationHealthStatus::Degraded,
                        inst.reconnect_attempts + 1,
                        Some(err.to_string()),
                    )
                    .await;
                Err(DomainError::IntegrationUnavailable(err.to_string()))
            }
        }
    }

    // ==================== QUERIES & LIVE STATE ====================

    pub async fn list_resources(&self, actor: &ActorContext) -> DomainResult<Vec<Resource>> {
        require_scope(actor, PermissionScope::Observe)?;
        let all = self.store.list_resources().await.map_err(map_storage)?;
        self.filter_resources_for_actor(actor, all).await
    }

    pub async fn get_resource(
        &self,
        actor: &ActorContext,
        id: ResourceId,
    ) -> DomainResult<Resource> {
        require_scope(actor, PermissionScope::Observe)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let kind_str = serde_json::to_value(res.kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));
        let dec = self
            .evaluate_access_for_actor(
                actor,
                "resource",
                Some(res.id.to_string()),
                kind_str,
                "view",
                true,
            )
            .await?;
        if !dec.allowed {
            return Err(DomainError::Forbidden(dec.reason));
        }
        Ok(res)
    }

    /// Warm in-memory live state query (no SQLite read required).
    pub async fn list_live_states(
        &self,
        actor: &ActorContext,
        filter_ids: &[ResourceId],
    ) -> DomainResult<Vec<LiveResourceState>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.runtime.snapshot_live_states(filter_ids).await)
    }

    pub async fn fetch_resource_snapshot(
        &self,
        actor: &ActorContext,
        id: ResourceId,
    ) -> DomainResult<Vec<u8>> {
        self.fetch_resource_snapshot_lens(actor, id, false).await
    }

    pub async fn fetch_resource_snapshot_lens(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        package_lens: bool,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let kind_str = serde_json::to_value(res.kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));
        let dec = self
            .evaluate_access_for_actor(
                actor,
                "resource",
                Some(res.id.to_string()),
                kind_str,
                "view",
                true,
            )
            .await?;
        if !dec.allowed {
            return Err(DomainError::Forbidden(dec.reason));
        }
        if !res.has_capability(CapabilityKind::Streamable) {
            return Err(DomainError::CapabilityMissing("streamable".into()));
        }
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        let res_bytes = if package_lens {
            provider
                .fetch_package_snapshot(inst.id, &cfg, &res.external_id)
                .await
        } else {
            provider
                .fetch_snapshot(inst.id, &cfg, &res.external_id)
                .await
        };
        res_bytes.map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn resolve_resource_stream_url(
        &self,
        actor: &ActorContext,
        id: ResourceId,
    ) -> DomainResult<String> {
        self.resolve_resource_stream_url_lens(actor, id, false)
            .await
    }

    pub async fn resolve_resource_stream_url_lens(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        package_lens: bool,
    ) -> DomainResult<String> {
        require_scope(actor, PermissionScope::Security)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        if !res.has_capability(CapabilityKind::Streamable) {
            return Err(DomainError::CapabilityMissing("streamable".into()));
        }
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        let ep = if package_lens {
            provider
                .provision_package_stream(inst.id, &cfg, &res.external_id)
                .await
        } else {
            provider
                .provision_stream(inst.id, &cfg, &res.external_id)
                .await
        }
        .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
        Ok(ep.rtsp_url)
    }

    pub async fn list_camera_timeline(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        start_ms: i64,
        end_ms: i64,
    ) -> DomainResult<Vec<CameraTimelineEvent>> {
        require_scope(actor, PermissionScope::Security)?;
        if end_ms <= start_ms || end_ms - start_ms > 7 * 24 * 60 * 60 * 1000 {
            return Err(DomainError::Validation(
                "timeline window must be positive and at most 7 days".into(),
            ));
        }
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        provider
            .list_camera_timeline(inst.id, &cfg, &res.external_id, start_ms, end_ms)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn fetch_resource_snapshot_at(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        ts_ms: i64,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        provider
            .fetch_snapshot_at(inst.id, &cfg, &res.external_id, ts_ms)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn fetch_camera_event_thumbnail(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        event_id: &str,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        if event_id.trim().is_empty()
            || !event_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(DomainError::Validation("invalid event_id".into()));
        }
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        provider
            .fetch_event_thumbnail(inst.id, &cfg, event_id)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn export_camera_clip(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        start_ms: i64,
        end_ms: i64,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        // Cap individual clip playback window to 5 minutes so export & Range scrubbing stay fast
        if end_ms <= start_ms || end_ms - start_ms > 5 * 60 * 1000 {
            return Err(DomainError::Validation(
                "clip window must be positive and at most 5 minutes".into(),
            ));
        }
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or(DomainError::IntegrationUnavailable(inst.provider_key))?;
        provider
            .export_camera_clip(inst.id, &cfg, &res.external_id, start_ms, end_ms)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn list_spaces(&self, actor: &ActorContext) -> DomainResult<Vec<Space>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_spaces().await.map_err(map_storage)
    }

    pub async fn create_space(
        &self,
        actor: &ActorContext,
        name: String,
        kind: SpaceKind,
        parent_id: Option<SpaceId>,
        description: Option<String>,
    ) -> DomainResult<Space> {
        require_scope(actor, PermissionScope::Admin)?;
        if name.trim().is_empty() {
            return Err(DomainError::Validation("space name cannot be empty".into()));
        }
        let now = Utc::now();
        let space = Space {
            id: SpaceId::new(),
            name: name.trim().to_string(),
            kind,
            parent_id,
            description,
            metadata: BTreeMap::new(),
            created_at: now,
            updated_at: now,
        };
        self.store.create_space(space).await.map_err(map_storage)
    }

    pub async fn list_relationships(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<Relationship>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_relationships().await.map_err(map_storage)
    }

    pub async fn create_relationship(
        &self,
        actor: &ActorContext,
        source_id: String,
        target_id: String,
        kind: RelationshipKind,
    ) -> DomainResult<Relationship> {
        require_scope(actor, PermissionScope::Admin)?;
        let rel = Relationship {
            id: RelationshipId::new(),
            source_id,
            target_id,
            kind,
            metadata: BTreeMap::new(),
            created_at: Utc::now(),
        };
        self.store
            .upsert_relationship(rel)
            .await
            .map_err(map_storage)
    }

    pub async fn list_events(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        correlation_id: Option<CorrelationId>,
        limit: i64,
    ) -> DomainResult<Vec<DomainEvent>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_events(resource_id, correlation_id, limit)
            .await
            .map_err(map_storage)
    }

    pub async fn list_audit_records(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<AuditRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_audit_records(limit)
            .await
            .map_err(map_storage)
    }

    // ==================== CANONICAL COMMAND BUS ====================

    #[must_use]
    pub fn list_command_descriptors(&self) -> Vec<CommandDescriptor> {
        self.commands.values().cloned().collect()
    }

    pub async fn list_command_executions(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<CommandExecution>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_command_executions(limit)
            .await
            .map_err(map_storage)
    }

    pub async fn cancel_command(
        &self,
        actor: &ActorContext,
        execution_id: CommandExecutionId,
    ) -> DomainResult<bool> {
        require_scope(actor, PermissionScope::Control)?;
        Ok(self.runtime.cancel_command(execution_id).await)
    }

    pub async fn execute_command(
        &self,
        actor: &ActorContext,
        request: CommandRequest,
    ) -> DomainResult<CommandExecution> {
        let exec_start = Instant::now();
        let desc = self
            .commands
            .get(&request.command_name)
            .cloned()
            .ok_or_else(|| {
                DomainError::Validation(format!("unknown command '{}'", request.command_name))
            })?;

        require_scope(actor, desc.required_scope)?;

        if let Some(ref key) = request.idempotency_key
            && let Some(prior) = self
                .store
                .find_command_by_idempotency_key(key.clone())
                .await
                .map_err(map_storage)?
        {
            return Ok(prior);
        }

        let target_resource = match request.resource_id {
            Some(rid) => Some(self.store.get_resource(rid).await.map_err(map_storage)?),
            None => None,
        };

        // Pause circadian adaptive lighting on a bulb when a human explicitly overrides color/brightness
        if !actor.label.starts_with("system:")
            && actor.label != "adaptive-lighting"
            && let Some(rid) = request.resource_id
            && matches!(
                request.command_name.as_str(),
                "light.set_color" | "light.set_color_temp" | "light.set_brightness"
            )
        {
            crate::lighting_engine::mark_adaptive_manual_override(rid);
        }

        // Layer-7 Household Access Policy Firewall check (command-level + resource-level)
        let cmd_dec = self
            .evaluate_access_for_actor(
                actor,
                "command",
                Some(request.command_name.clone()),
                None,
                "control",
                true,
            )
            .await?;
        if !cmd_dec.allowed {
            return Err(DomainError::Forbidden(cmd_dec.reason));
        }
        if let Some(ref res) = target_resource {
            let kind_str = serde_json::to_value(res.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string));
            let res_dec = self
                .evaluate_access_for_actor(
                    actor,
                    "resource",
                    Some(res.id.to_string()),
                    kind_str,
                    "control",
                    true,
                )
                .await?;
            if !res_dec.allowed {
                return Err(DomainError::Forbidden(res_dec.reason));
            }
        }
        if let Some(ref res) = target_resource
            && !res.trust_state.allows_control()
        {
            let msg = format!(
                "policy violation: resource '{}' is in trust state {:?} and cannot accept control commands",
                res.name, res.trust_state
            );
            self.events
                .publish(
                    DomainEvent::new(
                        "security.policy_violation",
                        "policy-engine",
                        Some(res.id),
                        json!({
                            "actor": actor.label,
                            "command": request.command_name,
                            "trust_state": res.trust_state,
                            "reason": msg,
                        }),
                    )
                    .with_severity(EventSeverity::Warning)
                    .with_correlation(request.correlation_id),
                )
                .await;
            return Err(DomainError::Forbidden(msg));
        }

        if let Some(req_cap) = desc.required_capability {
            let Some(ref res) = target_resource else {
                return Err(DomainError::Validation(format!(
                    "command '{}' requires a target resource_id",
                    desc.name
                )));
            };
            if !res.has_capability(req_cap) {
                return Err(DomainError::CapabilityMissing(format!(
                    "resource '{}' lacks capability {:?}",
                    res.name, req_cap
                )));
            }
        }

        if desc.requires_confirmation {
            match request.confirmation_token.as_deref() {
                Some(tok) => {
                    let mut map = self.confirmations.lock().await;
                    let valid = map.remove(tok).is_some_and(|pending| {
                        pending.expires_at > Instant::now()
                            && pending.command_name == request.command_name
                            && pending.resource_id == request.resource_id
                            && pending.actor_id == actor.actor_id
                    });
                    if !valid {
                        return Err(DomainError::Forbidden(
                            "invalid or expired confirmation_token".into(),
                        ));
                    }
                }
                None => {
                    let token = generate_secret_string("confirm_");
                    self.confirmations.lock().await.insert(
                        token.clone(),
                        PendingConfirmation {
                            command_name: request.command_name.clone(),
                            resource_id: request.resource_id,
                            actor_id: actor.actor_id,
                            expires_at: Instant::now() + Duration::from_secs(120),
                        },
                    );
                    return Err(DomainError::ConfirmationRequired {
                        command: request.command_name,
                        confirmation_token: token,
                        reason: format!(
                            "Command '{}' is classified as privileged; re-submit with the issued confirmation_token within 120s.",
                            desc.title
                        ),
                    });
                }
            }
        }

        let mut exec = CommandExecution {
            id: CommandExecutionId::new(),
            command_name: request.command_name.clone(),
            resource_id: request.resource_id,
            actor_id: actor.actor_id,
            actor_label: actor.label.clone(),
            transport: actor.transport,
            correlation_id: request.correlation_id,
            idempotency_key: request.idempotency_key.clone(),
            status: CommandStatus::Accepted,
            input_redacted: redact_json(&request.input),
            output: None,
            error_message: None,
            created_at: Utc::now(),
            completed_at: None,
        };
        self.store
            .save_command_execution(&exec)
            .await
            .map_err(map_storage)?;
        self.runtime.emit_command_progress(exec.clone()).await;

        let cancel_tok = CancellationToken::new();
        self.runtime
            .register_active_command(exec.id, cancel_tok.clone())
            .await;

        // Mark desired intent on the live state registry before physical execution
        if let Some(ref res) = target_resource {
            self.runtime
                .mark_command_pending(
                    res.id,
                    res.integration_instance_id,
                    exec.id,
                    Some(redact_json(&request.input)),
                    exec.correlation_id,
                )
                .await;
        }

        // Resource-level concurrency lock (Queued -> Executing)
        let _resource_guard = if let Some(ref res) = target_resource {
            exec.status = CommandStatus::Queued;
            self.runtime.emit_command_progress(exec.clone()).await;
            let lock = self.runtime.resource_lock(res.id).await;
            Some(lock.lock_owned().await)
        } else {
            None
        };

        exec.status = CommandStatus::Executing;
        self.store
            .save_command_execution(&exec)
            .await
            .map_err(map_storage)?;
        self.runtime.emit_command_progress(exec.clone()).await;

        let deadline = Duration::from_millis(
            request
                .deadline_ms
                .unwrap_or(desc.default_timeout_ms)
                .clamp(500, 60_000),
        );

        let outcome = tokio::select! {
            _ = cancel_tok.cancelled() => None,
            res = tokio::time::timeout(
                deadline,
                self.dispatch_command(actor, &desc, target_resource.as_ref(), &request),
            ) => Some(res),
        };

        self.runtime.unregister_active_command(exec.id).await;
        self.runtime
            .record_command_latency(exec_start.elapsed().as_secs_f64() * 1000.0)
            .await;

        match outcome {
            None => {
                exec.status = CommandStatus::Cancelled;
                exec.error_message = Some("cancelled by caller".into());
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                Ok(exec)
            }
            Some(Ok(Ok((confirmed, updated_state, output)))) => {
                exec.status = if confirmed {
                    CommandStatus::Confirmed
                } else {
                    CommandStatus::AwaitingConfirmation
                };
                exec.output = Some(output.clone());
                exec.completed_at = Some(Utc::now());
                let mut stored_exec = exec.clone();
                stored_exec.output = Some(redact_json(&output));
                self.store
                    .save_command_execution(&stored_exec)
                    .await
                    .map_err(map_storage)?;

                if let Some(ref res) = target_resource {
                    let next_state = if confirmed {
                        updated_state.clone()
                    } else {
                        None
                    };
                    self.runtime
                        .clear_command_pending(
                            res.id,
                            exec.id,
                            next_state.clone(),
                            exec.correlation_id,
                        )
                        .await;
                    if let Some(ref st) = next_state {
                        self.homekit
                            .notify_resource_event(res.id, "resource.state_changed", st)
                            .await;
                    }
                }
                self.runtime.emit_command_progress(stored_exec).await;

                self.record_audit(
                    actor,
                    &exec.command_name,
                    "command",
                    Some(exec.id.to_string()),
                    "succeeded",
                    exec.correlation_id,
                    json!({
                        "resource_id": exec.resource_id,
                        "resource_name": target_resource.as_ref().map(|r| r.name.as_str()),
                        "input": exec.input_redacted,
                        "status": exec.status,
                    }),
                )
                .await;

                self.events
                    .publish(
                        DomainEvent::new(
                            "command.completed",
                            format!("user:{}", actor.label),
                            exec.resource_id,
                            json!({
                                "execution_id": exec.id,
                                "command_name": exec.command_name,
                                "actor_label": actor.label,
                                "resource_name": target_resource.as_ref().map(|r| r.name.as_str()),
                                "input": exec.input_redacted,
                                "status": exec.status,
                                "output": output,
                            }),
                        )
                        .with_correlation(exec.correlation_id),
                    )
                    .await;
                Ok(exec)
            }
            Some(Ok(Err(err))) => {
                exec.status = CommandStatus::Failed;
                exec.error_message = Some(err.to_string());
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                self.runtime
                    .record_error(format!("command:{}", exec.command_name), err.to_string())
                    .await;
                self.record_audit(
                    actor,
                    &exec.command_name,
                    "command",
                    Some(exec.id.to_string()),
                    "failed",
                    exec.correlation_id,
                    json!({"error": err.to_string()}),
                )
                .await;
                Err(err)
            }
            Some(Err(_)) => {
                exec.status = CommandStatus::TimedOut;
                exec.error_message = Some(format!("timed out after {}ms", deadline.as_millis()));
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                Err(DomainError::Timeout(deadline.as_millis() as u64))
            }
        }
    }

    async fn dispatch_command(
        &self,
        actor: &ActorContext,
        desc: &CommandDescriptor,
        target: Option<&Resource>,
        request: &CommandRequest,
    ) -> DomainResult<(bool, Option<Value>, Value)> {
        match desc.name.as_str() {
            "integration.sync" => {
                let id_str = request
                    .input
                    .get("integration_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'integration_id'".into()))?;
                let id: IntegrationInstanceId = id_str
                    .parse()
                    .map_err(|_| DomainError::Validation("invalid integration_id UUID".into()))?;
                let synced = self.sync_integration_instance(id).await?;
                Ok((true, None, json!({"synced_resources": synced.len()})))
            }
            "homekit.publish_resource" => {
                let res = target.ok_or_else(|| {
                    DomainError::Validation("homekit.publish_resource requires resource_id".into())
                })?;
                let published = request
                    .input
                    .get("published")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                if published && res.apple_home_mode == AppleHomeMode::NativeDirect {
                    return Err(DomainError::Validation(
                        "Resource already supports native Apple Home / Matter; Sentinel does not unnecessarily proxy NativeDirect devices.".into(),
                    ));
                }
                let cat = recommended_category(res).unwrap_or(sentinel_homekit::category::SWITCH);
                let rec = self
                    .store
                    .set_homekit_published(res.id, cat, published, json!({}))
                    .await
                    .map_err(map_storage)?;
                self.homekit.refresh_mdns().await;
                Ok((
                    true,
                    None,
                    json!({"aid": rec.aid, "published": rec.published}),
                ))
            }
            "automation.trigger" => {
                let id_str = request
                    .input
                    .get("automation_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'automation_id'".into()))?;
                let aid: AutomationId = id_str
                    .parse()
                    .map_err(|_| DomainError::Validation("invalid automation_id".into()))?;
                let all = self.store.list_automations().await.map_err(map_storage)?;
                let def = all
                    .into_iter()
                    .find(|a| a.id == aid)
                    .ok_or_else(|| DomainError::NotFound(format!("automation {aid}")))?;
                let run = self.automations.execute(&def, None, true, self).await;
                self.store
                    .save_automation_run(&run)
                    .await
                    .map_err(map_storage)?;
                Ok((true, None, serde_json::to_value(run).unwrap_or(json!({}))))
            }
            "launcher.upsert_app" => {
                let app_val = request
                    .input
                    .get("app")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let app: sentinel_core::LauncherApp =
                    serde_json::from_value(app_val).map_err(|e| {
                        DomainError::Validation(format!("invalid launcher app payload: {e}"))
                    })?;
                let saved = self.upsert_launcher_app(actor, app).await?;
                Ok((true, None, serde_json::to_value(saved).unwrap_or(json!({}))))
            }
            "launcher.delete_app" => {
                let id = request
                    .input
                    .get("app_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'app_id'".into()))?;
                self.delete_launcher_app(actor, id).await?;
                Ok((true, None, json!({"deleted": id})))
            }
            "workspace.upsert" => {
                let ws_val = request
                    .input
                    .get("workspace")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let expected_revision = request
                    .input
                    .get("expected_revision")
                    .and_then(Value::as_i64);
                let ws: sentinel_core::Workspace = serde_json::from_value(ws_val).map_err(|e| {
                    DomainError::Validation(format!("invalid workspace payload: {e}"))
                })?;
                let saved = self.upsert_workspace(actor, ws, expected_revision).await?;
                Ok((true, None, serde_json::to_value(saved).unwrap_or(json!({}))))
            }
            "feed.subscribe" => {
                let url = request
                    .input
                    .get("url")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'url'".into()))?
                    .to_string();
                let title = request
                    .input
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let category = request
                    .input
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let collection = request
                    .input
                    .get("collection")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let interval = request
                    .input
                    .get("refresh_interval_secs")
                    .and_then(Value::as_i64);
                let sub = self
                    .subscribe_feed(actor, url, title, category, collection, interval)
                    .await?;
                Ok((true, None, serde_json::to_value(sub).unwrap_or(json!({}))))
            }
            "feed.refresh" => {
                if let Some(feed_id) = request.input.get("feed_id").and_then(Value::as_str) {
                    let count = self.refresh_feed(actor, feed_id).await?;
                    Ok((
                        true,
                        None,
                        json!({"feed_id": feed_id, "new_articles": count}),
                    ))
                } else {
                    let results = self.refresh_all_feeds(actor).await?;
                    Ok((true, None, json!({"refreshed": results})))
                }
            }
            "theme.update_appearance" => {
                let val = request
                    .input
                    .get("appearance")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let saved = self
                    .set_launcher_preference(actor, "appearance", val)
                    .await?;
                Ok((true, None, saved))
            }
            _ => {
                let res = target.ok_or_else(|| {
                    DomainError::Validation(format!("command '{}' requires resource_id", desc.name))
                })?;
                let (inst, cfg) = self
                    .store
                    .get_integration_decrypted_config(res.integration_instance_id)
                    .await
                    .map_err(map_storage)?;
                let provider_key = inst.provider_key.clone();
                let provider = self
                    .registry
                    .get(&provider_key)
                    .ok_or_else(|| DomainError::IntegrationUnavailable(provider_key.clone()))?;

                // For LIFX rooms (`LightGroup`), pass authoritative member light endpoints from
                // Sentinel's DB so bulbs whose UDP GetGroup reply timed out (e.g. lifx_group_confirmed=false)
                // are ALWAYS included in room toggles, dimming, color, and scene commands.
                let mut effective_input = request.input.clone();
                if provider_key == "lifx"
                    && res.kind == ResourceKind::LightGroup
                    && let Some(obj) = effective_input.as_object_mut()
                {
                    let mut wanted_exts: std::collections::BTreeSet<String> = res
                        .metadata
                        .get("member_light_external_ids")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(ToOwned::to_owned)
                                .collect()
                        })
                        .unwrap_or_default();
                    let group_id = res
                        .metadata
                        .get("lifx_group_id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let room_name_lower = res.name.trim().to_ascii_lowercase();

                    if let Ok(all_resources) = self.store.list_resources().await {
                        let mut members_meta = Vec::new();
                        for r in all_resources {
                            if r.integration_instance_id != res.integration_instance_id
                                || r.kind != ResourceKind::Light
                            {
                                continue;
                            }
                            if r.metadata
                                .get("sentinel_room_cleared")
                                .and_then(Value::as_bool)
                                == Some(true)
                            {
                                continue;
                            }
                            let r_gid = r
                                .metadata
                                .get("lifx_group_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim();
                            let r_room = r
                                .metadata
                                .get("lifx_room")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .to_ascii_lowercase();
                            let is_member = wanted_exts.contains(&r.external_id)
                                || (!group_id.is_empty() && r_gid == group_id)
                                || (!room_name_lower.is_empty() && r_room == room_name_lower);
                            if is_member {
                                wanted_exts.insert(r.external_id.clone());
                                members_meta.push(json!({
                                    "external_id": r.external_id,
                                    "serial": r.metadata.get("lifx_serial").and_then(Value::as_str),
                                    "ip": r.metadata.get("lifx_ip").and_then(Value::as_str),
                                    "port": r.metadata.get("lifx_port").and_then(Value::as_u64),
                                    "label": r.name,
                                }));
                            }
                        }
                        if !members_meta.is_empty() {
                            obj.insert("_sentinel_group_members".into(), Value::Array(members_meta));
                        }
                    }
                }

                let result = provider
                    .execute_command(
                        inst.id,
                        &cfg,
                        &res.external_id,
                        &request.command_name,
                        &effective_input,
                    )
                    .await
                    .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

                let mut merged_state = None;
                if let Some(patch) = result.state_patch {
                    let prev_state = res.state.clone();
                    if let Ok(updated) = self
                        .store
                        .update_resource_state(res.id, patch.clone(), None)
                        .await
                    {
                        merged_state = Some(updated.state.clone());
                        self.sync_light_group_coherence(
                            &updated,
                            &patch,
                            Some(request.correlation_id),
                            true,
                        )
                        .await;
                    }
                    self.events
                        .publish(
                            DomainEvent::new(
                                "resource.state_changed",
                                format!("integration:{provider_key}"),
                                Some(res.id),
                                json!({"state_patch": patch, "previous_state": prev_state}),
                            )
                            .with_correlation(request.correlation_id),
                        )
                        .await;
                }
                Ok((result.confirmed, merged_state, result.output))
            }
        }
    }

    /// Keeps Hue `LightGroup` (room/zone) resources and their member `Light` resources
    /// immediately coherent in SQLite and `RuntimeHub` without waiting for delayed
    /// Hue Bridge aggregator SSE events.
    ///
    /// - When `cascade_group_to_members` is true (commanded room toggle/dim), propagates
    ///   power/brightness/color patches to all reachable member lights.
    /// - When an individual light updates (via command OR provider SSE), recomputes any
    ///   owning room's `on` and average lit `brightness` immediately.
    pub async fn sync_light_group_coherence(
        &self,
        updated: &Resource,
        patch: &Value,
        correlation_id: Option<CorrelationId>,
        cascade_group_to_members: bool,
    ) {
        let Ok(all_resources) = self.store.list_resources().await else {
            return;
        };

        if updated.kind == ResourceKind::LightGroup && cascade_group_to_members {
            let Some(member_ext_ids) = updated
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            else {
                return;
            };
            let member_set: std::collections::HashSet<&str> =
                member_ext_ids.iter().filter_map(Value::as_str).collect();
            if member_set.is_empty() {
                return;
            }

            let mut member_patch = serde_json::Map::new();
            if let Some(on) = patch.get("on").and_then(Value::as_bool) {
                member_patch.insert("on".into(), json!(on));
            }
            if let Some(b) = patch.get("brightness").and_then(Value::as_i64)
                && b > 0
            {
                member_patch.insert("brightness".into(), json!(b));
            }
            for key in ["color_mode", "mirek", "color_temp_k", "xy"] {
                if let Some(val) = patch.get(key) {
                    member_patch.insert(key.into(), val.clone());
                }
            }
            if member_patch.is_empty() {
                return;
            }
            let member_patch_val = Value::Object(member_patch);

            for r in all_resources {
                if r.integration_instance_id == updated.integration_instance_id
                    && member_set.contains(r.external_id.as_str())
                    && r.health != ResourceHealth::Unreachable
                    && let Ok(updated_member) = self
                        .store
                        .update_resource_state(r.id, member_patch_val.clone(), None)
                        .await
                {
                    self.runtime
                        .record_observed_resource(&updated_member, correlation_id, true)
                        .await;
                    self.homekit
                        .notify_resource_event(
                            updated_member.id,
                            "light.updated",
                            &updated_member.state,
                        )
                        .await;
                }
            }
        } else if matches!(updated.kind, ResourceKind::Light | ResourceKind::Floodlight) {
            for grp in &all_resources {
                if grp.kind != ResourceKind::LightGroup
                    || grp.integration_instance_id != updated.integration_instance_id
                {
                    continue;
                }
                let Some(member_ext_ids) = grp
                    .metadata
                    .get("member_light_external_ids")
                    .and_then(Value::as_array)
                else {
                    continue;
                };
                if !member_ext_ids
                    .iter()
                    .any(|v| v.as_str() == Some(updated.external_id.as_str()))
                {
                    continue;
                }
                let member_set: std::collections::HashSet<&str> =
                    member_ext_ids.iter().filter_map(Value::as_str).collect();

                let mut any_on = false;
                let mut lit_bri_sum: i64 = 0;
                let mut lit_bri_count: i64 = 0;
                for m in &all_resources {
                    if m.integration_instance_id != grp.integration_instance_id
                        || !member_set.contains(m.external_id.as_str())
                    {
                        continue;
                    }
                    let current = if m.id == updated.id { updated } else { m };
                    if current.health == ResourceHealth::Unreachable {
                        continue;
                    }
                    if current.state.get("on").and_then(Value::as_bool) == Some(true) {
                        any_on = true;
                        let b = current
                            .state
                            .get("brightness")
                            .and_then(Value::as_i64)
                            .unwrap_or(100);
                        lit_bri_sum += b;
                        lit_bri_count += 1;
                    }
                }

                let prev_on = grp
                    .state
                    .get("on")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let prev_bri = grp.state.get("brightness").and_then(Value::as_i64);
                let next_bri = if any_on && lit_bri_count > 0 {
                    Some((lit_bri_sum + lit_bri_count / 2) / lit_bri_count)
                } else {
                    None
                };

                let mut grp_patch = serde_json::Map::new();
                if prev_on != any_on {
                    grp_patch.insert("on".into(), json!(any_on));
                }
                if let Some(nb) = next_bri
                    && prev_bri != Some(nb)
                {
                    grp_patch.insert("brightness".into(), json!(nb));
                }
                if !grp_patch.is_empty()
                    && let Ok(updated_grp) = self
                        .store
                        .update_resource_state(grp.id, Value::Object(grp_patch), None)
                        .await
                {
                    self.runtime
                        .record_observed_resource(&updated_grp, correlation_id, true)
                        .await;
                }
            }
        }
    }

    // ==================== AUTOMATIONS ====================

    pub async fn list_automations(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AutomationDefinition>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_automations().await.map_err(map_storage)
    }

    pub async fn save_automation(
        &self,
        actor: &ActorContext,
        def: AutomationDefinition,
    ) -> DomainResult<AutomationDefinition> {
        require_scope(actor, PermissionScope::Admin)?;
        let dry = self.automations.dry_run(&def, self).await;
        if !dry.valid {
            let msg = dry
                .issues
                .into_iter()
                .map(|i| i.message)
                .collect::<Vec<_>>()
                .join("; ");
            return Err(DomainError::Validation(msg));
        }
        let saved = self
            .store
            .upsert_automation(&def)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "automation.save",
            "automation",
            Some(saved.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"name": saved.name, "enabled": saved.enabled}),
        )
        .await;
        Ok(saved)
    }

    pub async fn delete_automation(
        &self,
        actor: &ActorContext,
        id: AutomationId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .delete_automation(id)
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "automation.delete",
            "automation",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"automation_id": id}),
        )
        .await;
        Ok(())
    }

    pub async fn dry_run_automation(
        &self,
        actor: &ActorContext,
        def: &AutomationDefinition,
    ) -> DomainResult<DryRunResult> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.automations.dry_run(def, self).await)
    }

    pub async fn list_automation_runs(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<AutomationRun>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_automation_runs(limit)
            .await
            .map_err(map_storage)
    }

    // ==================== HOMEKIT, RUNTIME INTROSPECTION & SYSTEM ====================

    pub async fn homekit_status(&self, actor: &ActorContext) -> DomainResult<HomeKitStatus> {
        require_scope(actor, PermissionScope::Observe)?;
        self.homekit
            .status()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn homekit_pairings(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HomeKitPairingRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_homekit_pairings()
            .await
            .map_err(map_storage)
    }

    pub async fn homekit_published(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HomeKitPublishedAccessory>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_homekit_published()
            .await
            .map_err(map_storage)
    }

    pub async fn remove_homekit_pairing(
        &self,
        actor: &ActorContext,
        controller_id: String,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .remove_homekit_pairing(controller_id)
            .await
            .map_err(map_storage)?;
        self.homekit.refresh_mdns().await;
        Ok(())
    }

    pub async fn runtime_introspection(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<RuntimeIntrospection> {
        require_scope(actor, PermissionScope::Observe)?;
        let defs = self.store.list_automations().await.map_err(map_storage)?;
        let runs = self
            .store
            .list_automation_runs(100)
            .await
            .map_err(map_storage)?;
        let stats = AutomationStatsSummary {
            total_defined: defs.len(),
            enabled: defs.iter().filter(|d| d.enabled).count(),
            recent_succeeded: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Succeeded)
                .count(),
            recent_failed: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Failed)
                .count(),
            recent_skipped: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Skipped)
                .count(),
        };
        Ok(self.runtime.introspection(stats).await)
    }

    pub async fn set_resource_trust_state(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        trust_state: TrustState,
    ) -> DomainResult<Resource> {
        require_scope(actor, PermissionScope::Admin)?;
        let updated = self
            .store
            .set_resource_trust_state(id, trust_state)
            .await
            .map_err(map_storage)?;
        let corr = CorrelationId::new();
        self.record_audit(
            actor,
            "resource.trust_update",
            "resource",
            Some(id.to_string()),
            "succeeded",
            corr,
            json!({"trust_state": trust_state}),
        )
        .await;
        self.events
            .publish(
                DomainEvent::new(
                    "security.trust_changed",
                    "policy-engine",
                    Some(id),
                    json!({"trust_state": trust_state, "actor": actor.label}),
                )
                .with_severity(EventSeverity::Notice)
                .with_correlation(corr),
            )
            .await;
        Ok(updated)
    }

    pub async fn update_resource_assignment(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        req: UpdateResourceAssignmentRequest,
    ) -> DomainResult<Resource> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to assign household devices".into(),
            ));
        }

        // Validate IDs against BOTH real Sentinel user accounts AND non-account family/child profiles!
        let members = self.list_household_members_internal().await;
        let valid_ids: std::collections::HashSet<String> =
            members.into_iter().map(|m| m.id).collect();

        let mut clean_user_ids: Vec<String> = Vec::new();
        for raw_uid in req.assigned_user_ids {
            let trimmed = raw_uid.trim().to_string();
            if valid_ids.contains(&trimmed) && !clean_user_ids.contains(&trimmed) {
                clean_user_ids.push(trimmed);
            }
        }

        let mut clean_aliases: Vec<String> = Vec::new();
        let mut seen_lower: std::collections::HashSet<String> = std::collections::HashSet::new();
        for raw_alias in req.custom_aliases {
            let trimmed: String = raw_alias.trim().chars().take(48).collect();
            let lower = trimmed.to_ascii_lowercase();
            if trimmed.len() >= 2 && seen_lower.insert(lower) && clean_aliases.len() < 12 {
                clean_aliases.push(trimmed);
            }
        }

        let updated = self
            .store
            .update_resource_assignment(id, clean_user_ids.clone(), clean_aliases.clone())
            .await
            .map_err(map_storage)?;

        let corr = CorrelationId::new();
        self.record_audit(
            actor,
            "resource.assignment_update",
            "resource",
            Some(id.to_string()),
            "succeeded",
            corr,
            json!({
                "name": updated.name,
                "assigned_user_ids": clean_user_ids,
                "custom_aliases": clean_aliases,
            }),
        )
        .await;
        Ok(updated)
    }

    async fn load_stored_household_profiles(&self) -> Vec<StoredHouseholdProfile> {
        self.store
            .get_preference(HOUSEHOLD_MEMBER_PROFILES_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<Vec<StoredHouseholdProfile>>(v).ok())
            .unwrap_or_default()
    }

    async fn load_account_nicknames_map(&self) -> HashMap<String, Vec<String>> {
        self.store
            .get_preference(HOUSEHOLD_ACCOUNT_NICKNAMES_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<HashMap<String, Vec<String>>>(v).ok())
            .unwrap_or_default()
    }

    /// Unified list of ALL household members (Sentinel login accounts + non-account children, family & pets)
    /// along with their nicknames and currently assigned device IDs.
    pub async fn list_household_members_internal(&self) -> Vec<HouseholdMemberSummary> {
        let users = self.store.list_admin_users().await.unwrap_or_default();
        let roles: HashMap<String, RoleDefinition> = self
            .store
            .list_roles()
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        let profiles = self.load_stored_household_profiles().await;
        let acct_nicks = self.load_account_nicknames_map().await;
        let resources = self.store.list_resources().await.unwrap_or_default();

        let mut assigned_by_member: HashMap<String, Vec<String>> = HashMap::new();
        for res in &resources {
            for uid in crate::ai_memory::resource_assigned_user_ids(res) {
                assigned_by_member
                    .entry(uid)
                    .or_default()
                    .push(res.id.to_string());
            }
        }

        let mut out: Vec<HouseholdMemberSummary> = Vec::new();
        for u in users {
            let uid = u.id.to_string();
            let role_name = roles
                .get(&u.role_id)
                .map(|r| r.name.clone())
                .unwrap_or_else(|| u.role_id.clone());
            let name = u
                .display_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| u.username.clone());
            out.push(HouseholdMemberSummary {
                assigned_resource_ids: assigned_by_member.remove(&uid).unwrap_or_default(),
                nicknames: acct_nicks.get(&uid).cloned().unwrap_or_default(),
                id: uid,
                name,
                username: Some(u.username),
                member_kind: "account".to_string(),
                has_account: true,
                role_name: Some(role_name),
                avatar_data_url: u.avatar_data_url,
                avatar_emoji: None,
                room_hint: None,
            });
        }

        for p in profiles {
            out.push(HouseholdMemberSummary {
                assigned_resource_ids: assigned_by_member.remove(&p.id).unwrap_or_default(),
                id: p.id,
                name: p.name,
                username: None,
                member_kind: p.member_kind,
                has_account: false,
                role_name: None,
                avatar_data_url: None,
                avatar_emoji: p.avatar_emoji,
                nicknames: p.nicknames,
                room_hint: p.room_hint,
            });
        }

        out
    }

    pub async fn list_household_members(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HouseholdMemberSummary>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.list_household_members_internal().await)
    }

    pub async fn create_household_member(
        &self,
        actor: &ActorContext,
        req: SaveHouseholdMemberRequest,
    ) -> DomainResult<HouseholdMemberSummary> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to add household members".into(),
            ));
        }
        let name: String = req.name.trim().chars().take(48).collect();
        if name.len() < 2 {
            return Err(DomainError::Validation(
                "Member name must be at least 2 characters".into(),
            ));
        }
        let kind = match req.member_kind.trim().to_ascii_lowercase().as_str() {
            "child" | "kid" | "son" | "daughter" | "baby" => "child".to_string(),
            "pet" | "dog" | "cat" => "pet".to_string(),
            "guest" => "guest".to_string(),
            _ => "family".to_string(),
        };
        let nicknames = sanitize_member_nicknames(req.nicknames);
        let avatar_emoji = req
            .avatar_emoji
            .map(|s| s.trim().chars().take(8).collect::<String>())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                Some(match kind.as_str() {
                    "child" => "🧸".to_string(),
                    "pet" => "🐾".to_string(),
                    "guest" => "🏡".to_string(),
                    _ => "🙂".to_string(),
                })
            });
        let room_hint = req
            .room_hint
            .map(|s| s.trim().chars().take(48).collect::<String>())
            .filter(|s| !s.is_empty());

        let mut profiles = self.load_stored_household_profiles().await;
        if profiles.iter().any(|p| p.name.eq_ignore_ascii_case(&name)) {
            return Err(DomainError::Conflict(format!(
                "A household profile named '{name}' already exists"
            )));
        }
        let profile = StoredHouseholdProfile {
            id: format!("member:{}", uuid::Uuid::new_v4()),
            name: name.clone(),
            member_kind: kind.clone(),
            nicknames: nicknames.clone(),
            avatar_emoji: avatar_emoji.clone(),
            room_hint: room_hint.clone(),
            created_at: Utc::now(),
        };
        profiles.push(profile.clone());
        let val = serde_json::to_value(&profiles)
            .map_err(|e| DomainError::Internal(format!("serialize profiles: {e}")))?;
        self.store
            .set_preference(HOUSEHOLD_MEMBER_PROFILES_PREF_KEY.to_string(), val)
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "household.member_created",
            "household_member",
            Some(profile.id.clone()),
            "succeeded",
            CorrelationId::new(),
            json!({ "name": name, "member_kind": kind }),
        )
        .await;

        Ok(HouseholdMemberSummary {
            id: profile.id,
            name: profile.name,
            username: None,
            member_kind: profile.member_kind,
            has_account: false,
            role_name: None,
            avatar_data_url: None,
            avatar_emoji: profile.avatar_emoji,
            nicknames: profile.nicknames,
            room_hint: profile.room_hint,
            assigned_resource_ids: Vec::new(),
        })
    }

    pub async fn update_household_member(
        &self,
        actor: &ActorContext,
        id: &str,
        req: SaveHouseholdMemberRequest,
    ) -> DomainResult<HouseholdMemberSummary> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to update household members".into(),
            ));
        }
        let nicknames = sanitize_member_nicknames(req.nicknames);
        if id.starts_with("member:") {
            let mut profiles = self.load_stored_household_profiles().await;
            let Some(pos) = profiles.iter().position(|p| p.id == id) else {
                return Err(DomainError::NotFound("household member not found".into()));
            };
            let clean_name: String = req.name.trim().chars().take(48).collect();
            if clean_name.len() >= 2 {
                profiles[pos].name = clean_name;
            }
            let kind = match req.member_kind.trim().to_ascii_lowercase().as_str() {
                "child" | "kid" | "son" | "daughter" | "baby" => "child".to_string(),
                "pet" | "dog" | "cat" => "pet".to_string(),
                "guest" => "guest".to_string(),
                _ => "family".to_string(),
            };
            profiles[pos].member_kind = kind;
            profiles[pos].nicknames = nicknames;
            if let Some(em) = req.avatar_emoji {
                let t: String = em.trim().chars().take(8).collect();
                profiles[pos].avatar_emoji = if t.is_empty() { None } else { Some(t) };
            }
            if let Some(rh) = req.room_hint {
                let t: String = rh.trim().chars().take(48).collect();
                profiles[pos].room_hint = if t.is_empty() { None } else { Some(t) };
            }
            let val = serde_json::to_value(&profiles)
                .map_err(|e| DomainError::Internal(format!("serialize profiles: {e}")))?;
            self.store
                .set_preference(HOUSEHOLD_MEMBER_PROFILES_PREF_KEY.to_string(), val)
                .await
                .map_err(map_storage)?;
        } else {
            // Account member: persist nicknames map cleanly
            let mut map = self.load_account_nicknames_map().await;
            if nicknames.is_empty() {
                map.remove(id);
            } else {
                map.insert(id.to_string(), nicknames);
            }
            let val = serde_json::to_value(&map)
                .map_err(|e| DomainError::Internal(format!("serialize nicknames: {e}")))?;
            self.store
                .set_preference(HOUSEHOLD_ACCOUNT_NICKNAMES_PREF_KEY.to_string(), val)
                .await
                .map_err(map_storage)?;
        }

        self.list_household_members_internal()
            .await
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| DomainError::NotFound("household member not found".into()))
    }

    pub async fn delete_household_member(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<bool> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to remove household profiles".into(),
            ));
        }
        if !id.starts_with("member:") {
            return Err(DomainError::Validation(
                "Login accounts must be removed via the user account delete action".into(),
            ));
        }
        let mut profiles = self.load_stored_household_profiles().await;
        let before = profiles.len();
        profiles.retain(|p| p.id != id);
        if profiles.len() == before {
            return Ok(false);
        }
        let val = serde_json::to_value(&profiles)
            .map_err(|e| DomainError::Internal(format!("serialize profiles: {e}")))?;
        self.store
            .set_preference(HOUSEHOLD_MEMBER_PROFILES_PREF_KEY.to_string(), val)
            .await
            .map_err(map_storage)?;

        // Scrub deleted member ID from any assigned resources
        let resources = self.store.list_resources().await.unwrap_or_default();
        for res in resources {
            let mut uids = crate::ai_memory::resource_assigned_user_ids(&res);
            let old_len = uids.len();
            uids.retain(|u| u != id);
            if uids.len() != old_len {
                let aliases = crate::ai_memory::resource_custom_aliases(&res);
                let _ = self
                    .store
                    .update_resource_assignment(res.id, uids, aliases)
                    .await;
            }
        }

        self.record_audit(
            actor,
            "household.member_deleted",
            "household_member",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(true)
    }

    pub async fn security_posture(&self, actor: &ActorContext) -> DomainResult<SecurityPosture> {
        require_scope(actor, PermissionScope::Observe)?;
        let resources = self.store.list_resources().await.map_err(map_storage)?;
        let tokens = self.store.list_access_tokens().await.map_err(map_storage)?;
        let events = self
            .store
            .list_events(None, None, 200)
            .await
            .map_err(map_storage)?;
        let cmds = self
            .store
            .list_command_executions(100)
            .await
            .map_err(map_storage)?;

        let mut resources_by_trust = BTreeMap::new();
        for r in &resources {
            let key = serde_json::to_value(r.trust_state)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "unknown".into());
            *resources_by_trust.entry(key).or_insert(0) += 1;
        }
        let quarantined_resources = resources
            .iter()
            .filter(|r| matches!(r.trust_state, TrustState::Quarantined | TrustState::Revoked))
            .count();
        let active_tokens = tokens.iter().filter(|t| !t.revoked).count();
        let revoked_tokens = tokens.iter().filter(|t| t.revoked).count();
        let policy_violations_recent = events
            .iter()
            .filter(|e| e.event_type.starts_with("security.policy_violation"))
            .count();
        let privileged_commands_recent = cmds
            .iter()
            .filter(|c| {
                self.commands.get(&c.command_name).is_some_and(|d| {
                    d.requires_confirmation || d.required_scope == PermissionScope::Admin
                })
            })
            .count();

        Ok(SecurityPosture {
            default_deny_enforced: true,
            vault_encrypted_at_rest: true,
            resources_by_trust,
            active_tokens,
            revoked_tokens,
            policy_violations_recent,
            quarantined_resources,
            privileged_commands_recent,
        })
    }

    pub async fn system_diagnostics(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<SystemDiagnostics> {
        require_scope(actor, PermissionScope::Observe)?;
        let db = self
            .store
            .database()
            .diagnostics()
            .await
            .map_err(map_storage)?;
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let resources = self.store.list_resources().await.map_err(map_storage)?;

        Ok(SystemDiagnostics {
            version: env!("CARGO_PKG_VERSION").to_string(),
            uptime_seconds: self.started_at.elapsed().as_secs(),
            database: db.into(),
            event_bus_subscribers: self.events.receiver_count(),
            integrations_total: integrations.len(),
            integrations_healthy: integrations
                .iter()
                .filter(|i| i.status == IntegrationHealthStatus::Healthy)
                .count(),
            resources_total: resources.len(),
            homekit_bridged_count: resources
                .iter()
                .filter(|r| r.apple_home_mode == AppleHomeMode::BridgedBySentinel)
                .count(),
            apple_home_native_count: resources
                .iter()
                .filter(|r| r.apple_home_mode == AppleHomeMode::NativeDirect)
                .count(),
        })
    }

    pub async fn create_backup(
        &self,
        actor: &ActorContext,
        output_dir: PathBuf,
    ) -> DomainResult<(PathBuf, u64)> {
        require_scope(actor, PermissionScope::Admin)?;
        let ts = Utc::now().format("%Y%m%dT%H%M%SZ");
        let dest = output_dir.join(format!("sentinel-backup-{ts}.sqlite"));
        let bytes = self
            .store
            .database()
            .backup_to(dest.clone())
            .await
            .map_err(map_storage)?;
        self.record_audit(
            actor,
            "system.backup",
            "database",
            Some(dest.to_string_lossy().to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"bytes": bytes}),
        )
        .await;
        Ok((dest, bytes))
    }

    pub async fn list_preferences(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<BTreeMap<String, Value>> {
        require_scope(actor, PermissionScope::Observe)?;
        let raw = self.store.list_preferences().await.map_err(map_storage)?;
        let user_prefix = format!("user:{}:", actor.actor_id);
        let mut out = BTreeMap::new();
        for (k, v) in &raw {
            if is_internal_system_preference(k) {
                continue;
            }
            if is_shared_household_preference(k) {
                out.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in raw {
            if let Some(stripped) = k.strip_prefix(&user_prefix) {
                out.insert(stripped.to_string(), v);
            }
        }
        Ok(out)
    }

    pub async fn set_preference(
        &self,
        actor: &ActorContext,
        key: String,
        value: Value,
    ) -> DomainResult<()> {
        if is_internal_system_preference(&key) || key.starts_with("user:") {
            return Err(DomainError::Forbidden(format!(
                "preference key '{key}' is managed internally"
            )));
        }
        if is_shared_household_preference(&key) {
            require_scope(actor, PermissionScope::Control)?;
        } else {
            require_scope(actor, PermissionScope::Observe)?;
        }
        let storage_key = scoped_preference_key(actor, &key);
        self.store
            .set_preference(storage_key, value)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.preference_updated", json!({ "key": key }))
            .await;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn record_audit(
        &self,
        actor: &ActorContext,
        action: &str,
        target_type: &str,
        target_id: Option<String>,
        outcome: &str,
        correlation_id: CorrelationId,
        detail: Value,
    ) {
        let rec = AuditRecord {
            id: Uuid::now_v7().to_string(),
            actor_id: actor.actor_id,
            actor_label: actor.label.clone(),
            transport: actor.transport,
            action: action.to_string(),
            target_type: target_type.to_string(),
            target_id,
            outcome: outcome.to_string(),
            correlation_id,
            detail,
            created_at: Utc::now(),
        };
        if let Err(err) = self.store.insert_audit(&rec).await {
            tracing::warn!(error = %err, "failed to write audit record");
        } else {
            self.events
                .publish(
                    DomainEvent::new(
                        "audit.recorded",
                        format!("user:{}", actor.label),
                        None,
                        json!({
                            "audit_id": rec.id,
                            "actor_label": rec.actor_label,
                            "action": rec.action,
                            "target_type": rec.target_type,
                            "outcome": rec.outcome,
                            "detail": rec.detail,
                        }),
                    )
                    .with_correlation(correlation_id),
                )
                .await;
        }
    }

    pub async fn seed_dev_environment(&self) -> DomainResult<()> {
        let existing = self.store.list_integrations().await.map_err(map_storage)?;
        if !existing.is_empty() {
            self.hydrate_live_state().await?;
            return Ok(());
        }
        let sys = ActorContext::system("dev-seed");
        let house = self
            .create_space(
                &sys,
                "Main Residence".into(),
                SpaceKind::Building,
                None,
                Some("Primary household site".into()),
            )
            .await?;
        let exterior = self
            .create_space(
                &sys,
                "Exterior & Entry".into(),
                SpaceKind::Room,
                Some(house.id),
                Some("Front entry, driveway, and garage".into()),
            )
            .await?;
        let rack = self
            .create_space(
                &sys,
                "Infrastructure Rack".into(),
                SpaceKind::Network,
                Some(house.id),
                Some("Core LAN, home server node, and storage".into()),
            )
            .await?;
        let hallway = self
            .create_space(
                &sys,
                "Main Hallway".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;

        let inst = self
            .create_integration(
                &sys,
                "mock_household".into(),
                "Household Simulator (Dev)".into(),
                true,
                json!({"emit_interval_seconds": 0}),
            )
            .await?;

        let resources = self.sync_integration_instance(inst.id).await?;
        let mut floodlight_id = None;
        let mut doorbell_id = None;
        let mut host_id = None;
        let mut zfs_id = None;

        for r in &resources {
            let target_space = match r.external_id.as_str() {
                "home-server-host" => {
                    host_id = Some(r.id);
                    rack.id
                }
                "nas-zfs-tank" => {
                    zfs_id = Some(r.id);
                    rack.id
                }
                "hallway-thermostat" => hallway.id,
                "driveway-floodlight" => {
                    floodlight_id = Some(r.id);
                    exterior.id
                }
                "front-door-cam" => {
                    doorbell_id = Some(r.id);
                    exterior.id
                }
                _ => exterior.id,
            };
            let _ = self
                .create_relationship(
                    &sys,
                    r.id.to_string(),
                    target_space.to_string(),
                    RelationshipKind::LocatedIn,
                )
                .await;
        }

        if let (Some(zfs), Some(host)) = (zfs_id, host_id) {
            let _ = self
                .create_relationship(
                    &sys,
                    zfs.to_string(),
                    host.to_string(),
                    RelationshipKind::ManagedBy,
                )
                .await;
        }

        if let (Some(doorbell), Some(floodlight)) = (doorbell_id, floodlight_id) {
            let now = Utc::now();
            let auto = AutomationDefinition {
                id: AutomationId::new(),
                name: "Entry Motion -> Driveway Floodlight".into(),
                description: Some(
                    "Illuminates the driveway floodlight when Front Entry detects motion.".into(),
                ),
                enabled: true,
                triggers: vec![sentinel_core::AutomationTrigger::Event {
                    event_type: "motion.detected".into(),
                    resource_id: Some(doorbell),
                }],
                conditions: vec![],
                actions: vec![sentinel_core::AutomationAction::InvokeCommand {
                    command_name: "switch.set_state".into(),
                    resource_id: Some(floodlight),
                    input: json!({"on": true}),
                }],
                policy: Default::default(),
                created_at: now,
                updated_at: now,
            };
            let _ = self.save_automation(&sys, auto).await;
        }

        self.events
            .publish(
                DomainEvent::new(
                    "system.seeded",
                    "sentinel",
                    None,
                    json!({"resources": resources.len()}),
                )
                .with_severity(EventSeverity::Notice),
            )
            .await;

        Ok(())
    }
}

#[async_trait]
impl AutomationCommandInvoker for AppService {
    async fn invoke_command(
        &self,
        actor: &ActorContext,
        request: CommandRequest,
    ) -> Result<CommandExecution, DomainError> {
        self.execute_command(actor, request).await
    }

    async fn get_resource(&self, id: ResourceId) -> Result<Resource, DomainError> {
        self.store.get_resource(id).await.map_err(map_storage)
    }

    fn list_command_descriptors(&self) -> Vec<CommandDescriptor> {
        AppService::list_command_descriptors(self)
    }
}

fn build_canonical_command_registry() -> BTreeMap<String, CommandDescriptor> {
    let list = vec![
        CommandDescriptor {
            name: "switch.set_state".into(),
            title: "Set Switch State".into(),
            description: "Turn a switchable light, floodlight, or relay on or off.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({"type": "object", "required": ["on"], "properties": {"on": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_brightness".into(),
            title: "Set Light Brightness".into(),
            description: "Set brightness percentage (0-100) for a dimmable light or floodlight.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Dimmable),
            input_schema: json!({"type": "object", "required": ["brightness"], "properties": {"brightness": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_color".into(),
            title: "Set Light Color".into(),
            description: "Set color (hue 0-360, saturation 0-100, or xy CIE coordinates) and optional brightness on a color-capable light.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ColorControl),
            input_schema: json!({"type": "object", "properties": {"hue": {"type": "number", "minimum": 0, "maximum": 360}, "saturation": {"type": "number", "minimum": 0, "maximum": 100}, "brightness": {"type": "integer", "minimum": 0, "maximum": 100}, "x": {"type": "number", "minimum": 0, "maximum": 1}, "y": {"type": "number", "minimum": 0, "maximum": 1}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_color_temp".into(),
            title: "Set Light Color Temperature".into(),
            description: "Adjust color temperature in Kelvin (2000-6500K) or Mirek (153-500) on a tunable white light.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ColorTempControl),
            input_schema: json!({"type": "object", "properties": {"color_temp_k": {"type": "integer", "minimum": 2000, "maximum": 6500}, "mirek": {"type": "integer", "minimum": 153, "maximum": 500}, "brightness": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "scene.activate".into(),
            title: "Activate Lighting Scene".into(),
            description: "Recall a room or zone scene on a lighting controller such as Philips Hue or LIFX.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::SceneActivatable),
            input_schema: json!({"type": "object", "required": ["scene_id"], "properties": {"scene_id": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_label".into(),
            title: "Rename Smart Light".into(),
            description: "Set the display label directly on a local Wi-Fi bulb such as LIFX.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({"type": "object", "required": ["name"], "properties": {"name": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_room".into(),
            title: "Assign Light to Room".into(),
            description: "Assign a local Wi-Fi bulb to a Room group stored on-device.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({"type": "object", "required": ["room_name"], "properties": {"room_name": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "climate.set_mode".into(),
            title: "Set Thermostat HVAC Mode".into(),
            description: "Set thermostat target mode ('off', 'heat', 'cool', or 'auto').".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["off", "heat", "cool", "auto"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.set_target_temperature".into(),
            title: "Set Thermostat Target Temperature".into(),
            description: "Set target temperature in Fahrenheit or Celsius (or heat/cool band thresholds and optional mode).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "properties": {"mode": {"type": "string", "enum": ["off", "heat", "cool", "auto"]}, "target_temp_f": {"type": "number", "minimum": 45, "maximum": 95}, "target_temp_c": {"type": "number", "minimum": 7, "maximum": 35}, "heat_setpoint_f": {"type": "number", "minimum": 45, "maximum": 90}, "cool_setpoint_f": {"type": "number", "minimum": 50, "maximum": 95}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.set_comfort_mode".into(),
            title: "Set Ecobee Native Comfort Mode".into(),
            description: "Switch an Ecobee thermostat's native HomeKit comfort mode ('home', 'sleep', or 'away').".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "required": ["comfort_mode"], "properties": {"comfort_mode": {"type": "string", "enum": ["home", "sleep", "away"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.resume_schedule".into(),
            title: "Resume Thermostat Schedule".into(),
            description: "Clear any manual hold on an Ecobee thermostat and resume its active schedule over local HomeKit.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "properties": {}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "appliance.control".into(),
            title: "Control Smart Appliance".into(),
            description: "Send a control action ('start', 'stop', 'pause', 'power_on', 'power_off', 'set_percentage', 'set_preset_mode', 'set_humidity', 'set_mode') to a supported appliance.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ApplianceControl),
            input_schema: json!({"type": "object", "required": ["action"], "properties": {"action": {"type": "string", "enum": ["start", "stop", "pause", "power_on", "power_off", "set_percentage", "set_preset_mode", "set_humidity", "set_mode"]}, "program": {"type": "string"}, "percentage": {"type": "number"}, "humidity": {"type": "number"}, "mode": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "mqtt.publish".into(),
            title: "Publish MQTT Message".into(),
            description: "Publish a payload to an MQTT broker topic.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "properties": {"topic": {"type": "string"}, "payload": {}, "retain": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.play".into(),
            title: "Play Media".into(),
            description: "Start or resume playback on a Sonos, Plex, or AirPlay player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.pause".into(),
            title: "Pause Media".into(),
            description: "Pause playback on a Sonos, Plex, or AirPlay player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.stop".into(),
            title: "Stop Media".into(),
            description: "Stop playback on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.next".into(),
            title: "Next Track".into(),
            description: "Skip to the next track on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.previous".into(),
            title: "Previous Track".into(),
            description: "Return to the previous track on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.set_volume".into(),
            title: "Set Media Volume".into(),
            description: "Adjust media player volume (0-100%).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.set_mute".into(),
            title: "Mute Media Player".into(),
            description: "Mute or unmute a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object", "required": ["muted"], "properties": {"muted": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "lock.lock".into(),
            title: "Lock Smart Lock".into(),
            description: "Engage the deadbolt on a smart lock.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::LockControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "lock.unlock".into(),
            title: "Unlock Smart Lock".into(),
            description: "Disengage the deadbolt on a smart lock (security-gated).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::LockControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "garage.open".into(),
            title: "Open Garage Door".into(),
            description: "Open a connected garage door (security-gated).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "garage.close".into(),
            title: "Close Garage Door".into(),
            description: "Close a connected garage door.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "garage.stop".into(),
            title: "Stop Garage Door".into(),
            description: "Halt garage door movement immediately.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "vehicle.climate_start".into(),
            title: "Start EV Pre-Conditioning".into(),
            description: "Warm up or cool down an EV cabin remotely.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "vehicle.climate_stop".into(),
            title: "Stop EV Climate".into(),
            description: "Turn off remote EV cabin climate.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.charge_start".into(),
            title: "Start EV Charging".into(),
            description: "Begin charging a plugged-in EV.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.charge_stop".into(),
            title: "Stop EV Charging".into(),
            description: "Stop active EV charging.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.set_charge_limit".into(),
            title: "Set EV Charge Limit".into(),
            description: "Set EV daily or trip charge limit percentage (50-100%).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object", "required": ["percent"], "properties": {"percent": {"type": "integer", "minimum": 50, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.lock".into(),
            title: "Lock Vehicle".into(),
            description: "Lock a connected EV.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "camera.set_status_led".into(),
            title: "Set Camera Status LED".into(),
            description: "Enable or disable the physical status LED on a camera.".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["enabled"], "properties": {"enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_hdr".into(),
            title: "Set Camera HDR Mode".into(),
            description: "Configure camera HDR mode ('auto', 'normal', 'off').".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["auto", "normal", "off"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_ir_mode".into(),
            title: "Set Camera Night Vision IR Mode".into(),
            description: "Configure camera infrared night vision mode ('auto', 'on', 'off', 'autoFilterOnly').".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["auto", "on", "off", "autoFilterOnly"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_privacy".into(),
            title: "Toggle Camera Privacy Mode".into(),
            description: "Enable or disable privacy masking on a security camera (privileged operation requiring confirmation).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["enabled"], "properties": {"enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_lcd_message".into(),
            title: "Set Doorbell LCD Message".into(),
            description: "Display a preset or custom message on a doorbell LCD screen with optional auto-reset timer, or reset to default.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Doorbell),
            input_schema: json!({"type": "object", "properties": {"message_type": {"type": "string", "enum": ["CUSTOM_MESSAGE", "LEAVE_PACKAGE_AT_DOOR", "DO_NOT_DISTURB", "WELCOME", "RESET"]}, "text": {"type": "string", "maxLength": 30}, "duration_minutes": {"type": "integer", "minimum": 0}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "camera.speak".into(),
            title: "Speak Through Camera Speaker".into(),
            description: "Play a spoken text-to-speech announcement or recorded voice clip through a camera or doorbell speaker.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::TwoWayAudio),
            input_schema: json!({"type": "object", "properties": {"text": {"type": "string", "maxLength": 500}, "voice": {"type": "string"}, "audio_base64": {"type": "string"}, "audio_mime": {"type": "string"}, "volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 30000,
        },
        CommandDescriptor {
            name: "camera.set_speaker_volume".into(),
            title: "Set Camera Speaker Volume".into(),
            description: "Adjust built-in camera or doorbell speaker volume (0-100).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::TwoWayAudio),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "chime.set_volume".into(),
            title: "Set Smart Chime Volume".into(),
            description: "Adjust chime speaker volume (0-100).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Chime),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "device.reboot".into(),
            title: "Reboot Resource".into(),
            description: "Gracefully restart a managed device or compute host (requires confirmation).".into(),
            required_scope: PermissionScope::Admin,
            required_capability: Some(CapabilityKind::Restartable),
            input_schema: json!({"type": "object", "properties": {}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.get_guest_wifi".into(),
            title: "Fetch Guest Wi-Fi Credentials".into(),
            description: "Live-fetch UniFi Wi-Fi networks and current passphrase for generating a Guest Wi-Fi QR code (never logged or stored).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "properties": {}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "network.set_wlan_enabled".into(),
            title: "Toggle Wi-Fi Network".into(),
            description: "Enable or disable a UniFi Wi-Fi SSID such as your Guest Wi-Fi network.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["wlan_id", "enabled"], "properties": {"wlan_id": {"type": "string"}, "enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.set_wlan_passphrase".into(),
            title: "Update Wi-Fi Passphrase".into(),
            description: "Rotate or update a UniFi Wi-Fi network passphrase (8-63 characters) so guests can scan a fresh QR code.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["wlan_id", "passphrase"], "properties": {"wlan_id": {"type": "string"}, "passphrase": {"type": "string", "minLength": 8, "maxLength": 63}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.authorize_guest".into(),
            title: "Authorize UniFi Guest Wi-Fi Client".into(),
            description: "Authorizes a guest client MAC address via UniFi Hotspot stamgr so Sentinel can serve as your native External Captive Portal.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["mac"], "properties": {"mac": {"type": "string"}, "ap_mac": {"type": "string"}, "minutes": {"type": "integer", "minimum": 5, "maximum": 43200}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.unauthorize_guest".into(),
            title: "Unauthorize UniFi Guest Wi-Fi Client".into(),
            description: "Revokes a guest client's UniFi Hotspot authorization so they must re-authenticate through the Guest Portal.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["mac"], "properties": {"mac": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "integration.sync".into(),
            title: "Reconcile Integration".into(),
            description: "Trigger immediate discovery and state reconciliation for an integration instance.".into(),
            required_scope: PermissionScope::Admin,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["integration_id"], "properties": {"integration_id": {"type": "string", "format": "uuid"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "homekit.publish_resource".into(),
            title: "Publish or Unpublish Resource to Apple Home".into(),
            description: "Selectively publish a non-native resource via Sentinel's HomeKit bridge (blocks redundant proxying of NativeDirect devices).".into(),
            required_scope: PermissionScope::Admin,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["published"], "properties": {"published": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "automation.trigger".into(),
            title: "Trigger Automation Manually".into(),
            description: "Execute an automation definition immediately through the canonical command bus.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["automation_id"], "properties": {"automation_id": {"type": "string", "format": "uuid"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 30000,
        },
        CommandDescriptor {
            name: "launcher.upsert_app".into(),
            title: "Create or Update Launcher Application".into(),
            description: "Create or update an application or bookmark in Sentinel's launcher registry.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["name", "url"]}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "launcher.delete_app".into(),
            title: "Delete Launcher Application".into(),
            description: "Delete an application or bookmark from Sentinel's launcher registry.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["app_id"]}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "workspace.upsert".into(),
            title: "Create or Update Workspace".into(),
            description: "Create or update a personal workspace layout, widgets, and theme override.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["name"]}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "feed.subscribe".into(),
            title: "Subscribe to RSS/Atom Feed".into(),
            description: "Subscribe to an RSS or Atom feed with automatic feed discovery and SSRF validation.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["url"]}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "feed.refresh".into(),
            title: "Refresh RSS/Atom Feed".into(),
            description: "Immediately refresh one or all RSS/Atom feed subscriptions.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 20000,
        },
        CommandDescriptor {
            name: "theme.update_appearance".into(),
            title: "Update Theme & Appearance".into(),
            description: "Switch active Sentinel theme, fonts, density, or appearance settings.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
    ];
    list.into_iter().map(|d| (d.name.clone(), d)).collect()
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

#[async_trait::async_trait]
impl HomeKitMediaDelegate for AppService {
    async fn fetch_snapshot(&self, resource_id: ResourceId) -> anyhow::Result<Vec<u8>> {
        let res = self.store.get_resource(resource_id).await?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await?;
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            anyhow::anyhow!("integration provider {} unavailable", inst.provider_key)
        })?;
        let bytes = provider
            .fetch_snapshot(inst.id, &cfg, &res.external_id)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(bytes)
    }

    async fn resolve_stream_url(&self, resource_id: ResourceId) -> anyhow::Result<String> {
        let res = self.store.get_resource(resource_id).await?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await?;
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            anyhow::anyhow!("integration provider {} unavailable", inst.provider_key)
        })?;
        let ep = provider
            .provision_stream(inst.id, &cfg, &res.external_id)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(ep.rtsp_url)
    }

    async fn execute_characteristic_command(
        &self,
        resource_id: ResourceId,
        command_name: &str,
        input: Value,
    ) -> anyhow::Result<()> {
        let actor = ActorContext::system("homekit-bridge");
        let req = CommandRequest {
            command_name: command_name.to_string(),
            resource_id: Some(resource_id),
            input,
            idempotency_key: None,
            confirmation_token: None,
            deadline_ms: Some(10_000),
            correlation_id: CorrelationId::new(),
        };
        let _ = self
            .execute_command(&actor, req)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(())
    }
}

pub(crate) fn map_storage(err: sentinel_storage::StorageError) -> DomainError {
    match err {
        sentinel_storage::StorageError::NotFound(m) => DomainError::NotFound(m),
        sentinel_storage::StorageError::Conflict(m) => DomainError::Conflict(m),
        other => DomainError::Internal(other.to_string()),
    }
}

fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

fn generate_secret_string(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    format!("{prefix}{}", hex::encode(bytes))
}

fn hash_password(password: &str) -> DomainResult<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| DomainError::Internal(e.to_string()))
}

fn verify_password(password: &str, hash: &str) -> DomainResult<()> {
    let parsed = PasswordHash::new(hash).map_err(|e| DomainError::Internal(e.to_string()))?;
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .map_err(|_| DomainError::Unauthorized("invalid credentials".into()))
}

fn verify_dummy_password(password: &str) {
    static DUMMY_HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let hash = DUMMY_HASH.get_or_init(|| {
        hash_password("sentinel-constant-time-dummy-password-pad")
            .unwrap_or_else(|_| "$argon2id$v=19$m=19456,t=2,p=1$c2VudGluZWxkdW1teXNhbHQ$0000000000000000000000000000000000000000000".to_string())
    });
    let _ = verify_password(password, hash);
}

fn sanitize_member_nicknames(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in raw {
        let trimmed: String = item.trim().chars().take(48).collect();
        let lower = trimmed.to_ascii_lowercase();
        if trimmed.len() >= 2 && seen.insert(lower) && out.len() < 12 {
            out.push(trimmed);
        }
    }
    out
}
