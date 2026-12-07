use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AppleHomeMode, AutomationDefinition, AutomationId, CorrelationId, DomainError,
    DomainEvent, DomainResult, EventSeverity, IntegrationHealthStatus, PermissionScope,
    RelationshipKind, Resource, ResourceId, RoleDefinition, SpaceKind, TrustState,
};
use sentinel_storage::AuditRecord;

use super::{
    AppService, HOUSEHOLD_ACCOUNT_NICKNAMES_PREF_KEY, HOUSEHOLD_MEMBER_PROFILES_PREF_KEY,
    HouseholdMemberSummary, SaveHouseholdMemberRequest, SecurityPosture, StoredHouseholdProfile,
    SystemDiagnostics, UpdateResourceAssignmentRequest, is_internal_system_preference,
    is_shared_household_preference, map_storage, require_scope, sanitize_member_nicknames,
    scoped_preference_key,
};

impl AppService {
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
        let valid_ids: HashSet<String> = members.into_iter().map(|m| m.id).collect();

        let mut clean_user_ids: Vec<String> = Vec::new();
        for raw_uid in req.assigned_user_ids {
            let trimmed = raw_uid.trim().to_string();
            if valid_ids.contains(&trimmed) && !clean_user_ids.contains(&trimmed) {
                clean_user_ids.push(trimmed);
            }
        }

        let mut clean_aliases: Vec<String> = Vec::new();
        let mut seen_lower: HashSet<String> = HashSet::new();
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
            id: format!("member:{}", Uuid::new_v4()),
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
