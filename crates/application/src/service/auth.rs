use std::collections::{BTreeSet, HashMap};

use chrono::Utc;
use serde_json::json;
use uuid::Uuid;

use sentinel_core::{
    ALL_ROLE_SECTIONS, AccessTokenSummary, ActorContext, ActorId, CorrelationId, DomainError,
    DomainResult, PermissionScope, RoleDefinition, TokenId, TransportKind,
};
use sentinel_storage::{AdminUserRecord, SessionRecord};

use super::{
    AppService, AuthSessionInfo, CreatedToken, RoleSummary, SaveRoleRequest,
    UpdateUserProfileRequest, UserAccountSummary, generate_secret_string, hash_password,
    map_storage, require_scope, sha256_hex, verify_dummy_password, verify_password,
};

impl AppService {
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

    pub(super) async fn build_session_context(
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
}
