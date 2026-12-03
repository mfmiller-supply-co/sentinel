use std::collections::HashMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, ActorId, DomainError, DomainEvent, DomainResult, LinkedDeviceSummary,
    PermissionScope,
};
use sentinel_storage::{LinkedDeviceRecord, UpdateLinkedDevicePatch, UpsertLinkedDeviceRecord};

use crate::runtime_state::{AggregatedLiveDevice, LiveDeviceSession, TargetedDeviceCommand};
use crate::service::AppService;

#[must_use]
pub fn hash_session_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

const ALLOWED_KINDS: &[&str] = &[
    "iphone", "ipad", "mac", "android", "tablet", "desktop", "tv",
];

#[derive(Debug, Clone)]
pub struct DevicePresenceInput {
    pub connection_id: String,
    pub device_id: String,
    pub device_name: String,
    pub device_kind: String,
    pub platform: Option<String>,
    pub browser: Option<String>,
    pub is_pwa: bool,
    pub current_route: String,
    pub visibility: String,
    pub kiosk_mode: bool,
    pub user_agent: Option<String>,
    pub client_ip: Option<String>,
    pub session_token_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateLinkedDeviceRequest {
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub device_kind: Option<String>,
    #[serde(default)]
    pub push_muted: Option<bool>,
    #[serde(default)]
    pub default_route: Option<String>,
    #[serde(default)]
    pub room_context: Option<String>,
    #[serde(default)]
    pub wall_config: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SendDeviceCommandRequest {
    pub action: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub from_device_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SendDeviceCommandResponse {
    pub device_id: String,
    pub action: String,
    pub delivered_live: bool,
}

fn sanitize_device_id(raw: &str) -> DomainResult<String> {
    let clean = raw.trim();
    if clean.len() < 6 || clean.len() > 72 {
        return Err(DomainError::Validation(
            "device_id must be between 6 and 72 characters".into(),
        ));
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(DomainError::Validation(
            "device_id may only contain ASCII letters, numbers, '-' or '_'".into(),
        ));
    }
    Ok(clean.to_string())
}

fn sanitize_device_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Sentinel Device".to_string();
    }
    trimmed.chars().take(64).collect()
}

fn sanitize_device_kind(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if ALLOWED_KINDS.contains(&lower.as_str()) {
        lower
    } else {
        "desktop".to_string()
    }
}

fn sanitize_route(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return "/".to_string();
    }
    trimmed.chars().take(160).collect()
}

fn sanitize_opt_short(raw: Option<String>, max_len: usize) -> Option<String> {
    raw.map(|s| s.trim().chars().take(max_len).collect::<String>())
        .filter(|s| !s.is_empty())
}

fn to_summary(
    rec: LinkedDeviceRecord,
    user_labels: &HashMap<ActorId, String>,
    live_map: &HashMap<String, AggregatedLiveDevice>,
) -> LinkedDeviceSummary {
    let live = live_map.get(&rec.id);
    let user_label = user_labels
        .get(&rec.user_id)
        .cloned()
        .unwrap_or_else(|| "User".to_string());
    LinkedDeviceSummary {
        id: rec.id,
        user_id: rec.user_id,
        user_label,
        device_name: rec.device_name,
        device_kind: rec.device_kind,
        platform: rec.platform,
        browser: rec.browser,
        is_pwa: rec.is_pwa,
        last_ip: rec.last_ip,
        push_muted: rec.push_muted,
        default_route: rec.default_route,
        room_context: rec.room_context,
        wall_config: rec.wall_config,
        trust_status: rec.trust_status,
        trust_expires_at: rec.trust_expires_at,
        lan_only: rec.lan_only,
        online: live.is_some(),
        visibility: live.map(|l| l.visibility.clone()),
        current_route: live.map(|l| l.current_route.clone()),
        kiosk_mode: live.is_some_and(|l| l.kiosk_mode),
        active_connections: live.map_or(0, |l| l.active_connections),
        connected_at: live.map(|l| l.connected_at),
        last_seen_at: rec.last_seen_at,
        created_at: rec.created_at,
    }
}

impl AppService {
    async fn emit_device_presence_changed(&self, user_id: ActorId, device_id: &str) {
        let mut ev = DomainEvent::new(
            "device.presence_changed",
            "sentinel.devices",
            None,
            json!({
                "user_id": user_id.to_string(),
                "device_id": device_id,
            }),
        );
        ev.persist = false;
        self.runtime().emit_event(ev).await;
    }

    async fn build_user_label_map(&self) -> HashMap<ActorId, String> {
        let users = self.store().list_admin_users().await.unwrap_or_default();
        users
            .into_iter()
            .map(|u| {
                let label = u
                    .display_name
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(u.username);
                (u.id, label)
            })
            .collect()
    }

    /// Records a WebSocket client's device presence (persisted metadata + live in-memory state).
    pub async fn record_device_presence(
        &self,
        actor: &ActorContext,
        input: DevicePresenceInput,
    ) -> DomainResult<LinkedDeviceRecord> {
        let device_id = sanitize_device_id(&input.device_id)?;
        let device_name = sanitize_device_name(&input.device_name);
        let device_kind = sanitize_device_kind(&input.device_kind);
        let current_route = sanitize_route(&input.current_route);
        let visibility = if input.visibility.eq_ignore_ascii_case("hidden") {
            "hidden".to_string()
        } else {
            "visible".to_string()
        };

        let record = self
            .store()
            .upsert_linked_device(UpsertLinkedDeviceRecord {
                id: device_id.clone(),
                user_id: actor.actor_id,
                device_name,
                device_kind,
                platform: sanitize_opt_short(input.platform, 48),
                browser: sanitize_opt_short(input.browser, 48),
                is_pwa: input.is_pwa,
                user_agent: sanitize_opt_short(input.user_agent, 256),
                last_ip: sanitize_opt_short(input.client_ip, 64),
                session_token_hash: input.session_token_hash,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if record.revoked {
            return Ok(record);
        }

        let now = Utc::now();
        self.runtime()
            .register_device_presence(LiveDeviceSession {
                connection_id: input.connection_id,
                device_id: device_id.clone(),
                user_id: actor.actor_id,
                current_route,
                visibility,
                kiosk_mode: input.kiosk_mode,
                connected_at: now,
                updated_at: now,
            })
            .await;

        self.emit_device_presence_changed(actor.actor_id, &device_id)
            .await;

        Ok(record)
    }

    /// Unregisters a disconnected WebSocket connection and updates the device's last-seen timestamp.
    pub async fn disconnect_device_connection(&self, connection_id: &str) {
        if let Some(sess) = self
            .runtime()
            .unregister_device_connection(connection_id)
            .await
        {
            let _ = self
                .store()
                .touch_linked_device_seen(sess.device_id.clone())
                .await;
            self.emit_device_presence_changed(sess.user_id, &sess.device_id)
                .await;
        }
    }

    /// Lists linked devices for the current user (or all household devices if `include_household`
    /// is requested by an Admin), merged with real-time WebSocket presence.
    pub async fn list_linked_devices(
        &self,
        actor: &ActorContext,
        include_household: bool,
    ) -> DomainResult<Vec<LinkedDeviceSummary>> {
        let filter_user = if include_household && actor.has_scope(PermissionScope::Admin) {
            None
        } else {
            Some(actor.actor_id)
        };
        let records = self
            .store()
            .list_linked_devices(filter_user)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        let user_labels = self.build_user_label_map().await;
        let live_map = self.runtime().live_device_presence().await;

        let mut summaries: Vec<LinkedDeviceSummary> = records
            .into_iter()
            .map(|rec| to_summary(rec, &user_labels, &live_map))
            .collect();

        summaries.sort_by(|a, b| {
            let rank = |d: &LinkedDeviceSummary| -> u8 {
                if d.online && d.visibility.as_deref() == Some("visible") {
                    0
                } else if d.online {
                    1
                } else {
                    2
                }
            };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| b.last_seen_at.cmp(&a.last_seen_at))
                .then_with(|| a.device_name.cmp(&b.device_name))
        });

        Ok(summaries)
    }

    async fn load_authorized_device(
        &self,
        actor: &ActorContext,
        device_id: &str,
    ) -> DomainResult<LinkedDeviceRecord> {
        let clean_id = sanitize_device_id(device_id)?;
        let device = self
            .store()
            .find_linked_device(clean_id.clone())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| {
                DomainError::NotFound(format!("linked device '{clean_id}' not found"))
            })?;

        if device.user_id != actor.actor_id && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "you can only manage your own linked devices".into(),
            ));
        }
        Ok(device)
    }

    /// Updates a linked device's nickname, icon kind, push mute state, or default landing route.
    pub async fn update_linked_device(
        &self,
        actor: &ActorContext,
        device_id: &str,
        req: UpdateLinkedDeviceRequest,
    ) -> DomainResult<LinkedDeviceSummary> {
        let existing = self.load_authorized_device(actor, device_id).await?;

        let patch = UpdateLinkedDevicePatch {
            device_name: req.device_name.map(|n| sanitize_device_name(&n)),
            device_kind: req.device_kind.map(|k| sanitize_device_kind(&k)),
            push_muted: req.push_muted,
            default_route: req.default_route.map(|r| {
                let trimmed = r.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(sanitize_route(trimmed))
                }
            }),
            room_context: req.room_context.map(|rc| {
                let trimmed = rc.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.chars().take(64).collect())
                }
            }),
            wall_config: req.wall_config.filter(Value::is_object),
        };

        let updated = self
            .store()
            .update_linked_device(existing.id.clone(), patch)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("linked device not found".into()))?;

        self.emit_device_presence_changed(updated.user_id, &updated.id)
            .await;

        let user_labels = self.build_user_label_map().await;
        let live_map = self.runtime().live_device_presence().await;
        Ok(to_summary(updated, &user_labels, &live_map))
    }

    /// Sends a real-time remote handoff command (navigate, wall_mode, reload, ping) to another device.
    pub async fn send_linked_device_command(
        &self,
        actor: &ActorContext,
        device_id: &str,
        req: SendDeviceCommandRequest,
    ) -> DomainResult<SendDeviceCommandResponse> {
        let target = self.load_authorized_device(actor, device_id).await?;
        let action = req.action.trim().to_ascii_lowercase();
        let payload: Value = match action.as_str() {
            "navigate" => {
                let raw_path = req.path.as_deref().unwrap_or("/");
                if !raw_path.starts_with('/') || raw_path.starts_with("//") {
                    return Err(DomainError::Validation(
                        "navigate path must be an internal route starting with '/'".into(),
                    ));
                }
                json!({ "path": sanitize_route(raw_path) })
            }
            "wall_mode" => {
                json!({ "enabled": req.enabled.unwrap_or(true) })
            }
            "reload" | "ping" => json!({}),
            _ => {
                return Err(DomainError::Validation(format!(
                    "unsupported device action '{action}' (allowed: navigate, wall_mode, reload, ping)"
                )));
            }
        };

        let live_map = self.runtime().live_device_presence().await;
        let delivered_live = live_map.contains_key(&target.id);

        if delivered_live {
            self.runtime().send_device_command(TargetedDeviceCommand {
                user_id: target.user_id,
                target_device_id: target.id.clone(),
                action: action.clone(),
                payload,
                from_device_name: sanitize_opt_short(req.from_device_name, 64),
                timestamp: Utc::now(),
            });
        }

        Ok(SendDeviceCommandResponse {
            device_id: target.id,
            action,
            delivered_live,
        })
    }

    /// Remotely signs out a linked device: marks it revoked, deletes its active session cookie,
    /// and immediately kicks any open WebSocket connection on that device.
    pub async fn revoke_linked_device(
        &self,
        actor: &ActorContext,
        device_id: &str,
    ) -> DomainResult<()> {
        let target = self.load_authorized_device(actor, device_id).await?;

        self.store()
            .revoke_linked_device(target.id.clone())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if let Some(hash) = target.session_token_hash {
            let _ = self.store().delete_session(hash).await;
        }

        self.runtime().send_device_command(TargetedDeviceCommand {
            user_id: target.user_id,
            target_device_id: target.id.clone(),
            action: "revoke".to_string(),
            payload: json!({ "reason": "Signed out remotely" }),
            from_device_name: Some(actor.label.clone()),
            timestamp: Utc::now(),
        });

        self.emit_device_presence_changed(target.user_id, &target.id)
            .await;
        Ok(())
    }

    /// Removes a linked device from the list (signing it out first if still active).
    pub async fn delete_linked_device(
        &self,
        actor: &ActorContext,
        device_id: &str,
    ) -> DomainResult<()> {
        let target = self.load_authorized_device(actor, device_id).await?;

        if let Some(hash) = target.session_token_hash {
            let _ = self.store().delete_session(hash).await;
        }

        self.runtime().send_device_command(TargetedDeviceCommand {
            user_id: target.user_id,
            target_device_id: target.id.clone(),
            action: "revoke".to_string(),
            payload: json!({ "reason": "Device removed" }),
            from_device_name: Some(actor.label.clone()),
            timestamp: Utc::now(),
        });

        self.store()
            .delete_linked_device(target.id.clone())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        self.emit_device_presence_changed(target.user_id, &target.id)
            .await;
        Ok(())
    }
}
