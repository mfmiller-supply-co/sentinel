use std::collections::HashMap;

use chrono::Utc;
use serde_json::json;

use sentinel_core::{
    ActorContext, ActorId, CorrelationId, DomainError, DomainResult, PermissionScope,
};
use sentinel_storage::SessionRecord;

use crate::pwa_service::{
    self, FinishPasskeyLoginRequest, FinishPasskeyRegisterRequest, PasskeyChallengeResponse,
    PasskeySummary,
};

use super::{AppService, AuthSessionInfo, generate_secret_string, map_storage, sha256_hex};

impl AppService {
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

    pub(super) async fn is_user_passkey_only(&self, user_id: ActorId) -> bool {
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
}
