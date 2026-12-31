//! Show profile management, room summary listing, manual overrides, and Plex/Infuse dormant guard.

use std::collections::HashMap;

use chrono::{Duration, Utc};
use serde_json::{Value, json};
use tv_protocol::{
    ActionMode, CoreToNodeMessage, DetectedProgram, IntermissionLayout, ProfileMatchRules,
    ShowProfileConfig, TvDriverKind, TvOverrideAction, TvPlaybackState,
};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, DomainError, DomainEvent, DomainResult, PermissionScope, ResourceKind,
};
use sentinel_storage::TvShowProfileRecord;

use crate::service::AppService;

use super::types::{SaveTvShowProfileRequest, TvRoomSummary};

fn map_storage_err(err: sentinel_storage::StorageError) -> DomainError {
    DomainError::Internal(format!("storage_error: {err}"))
}

fn require_tv_scope(actor: &ActorContext, scope: PermissionScope) -> DomainResult<()> {
    if actor.has_scope(scope) || actor.has_scope(PermissionScope::Admin) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(format!(
            "Missing required permission scope: {scope:?}"
        )))
    }
}

pub(crate) fn record_to_profile(r: TvShowProfileRecord) -> ShowProfileConfig {
    let match_rules: ProfileMatchRules =
        serde_json::from_str(&r.match_rules_json).unwrap_or_default();
    ShowProfileConfig {
        id: r.id,
        name: r.name,
        priority: r.priority,
        match_rules,
        action_mode: ActionMode::parse(&r.action_mode).unwrap_or_default(),
        intermission_layout: IntermissionLayout::parse(&r.intermission_layout).unwrap_or_default(),
        lighting_scene_on_ad: r.lighting_scene_on_ad,
        auto_skip_max_jumps: r.auto_skip_max_jumps.max(0) as u32,
        enabled: r.enabled,
    }
}

fn default_seed_profiles() -> Vec<TvShowProfileRecord> {
    vec![
        TvShowProfileRecord {
            id: "tv-prof-pga".into(),
            name: "PGA Tour → Leaderboard".into(),
            priority: 95,
            match_rules_json: json!({
                "sports": ["golf"],
                "leagues": ["PGA"],
                "keywords": ["masters", "pga tour", "fedexcup", "leaderboard"]
            })
            .to_string(),
            action_mode: ActionMode::SmartSwap.as_str().into(),
            intermission_layout: IntermissionLayout::GolfLeaderboard.as_str().into(),
            lighting_scene_on_ad: None,
            auto_skip_max_jumps: 0,
            enabled: true,
        },
        TvShowProfileRecord {
            id: "tv-prof-sports".into(),
            name: "Live Sports → Gamecast".into(),
            priority: 85,
            match_rules_json: json!({
                "leagues": ["NFL", "CFB", "NBA", "MLB", "NHL"]
            })
            .to_string(),
            action_mode: ActionMode::SmartSwap.as_str().into(),
            intermission_layout: IntermissionLayout::SportsGamecast.as_str().into(),
            lighting_scene_on_ad: None,
            auto_skip_max_jumps: 0,
            enabled: true,
        },
        TvShowProfileRecord {
            id: "tv-prof-calm".into(),
            name: "Calm Ambient House".into(),
            priority: 10,
            match_rules_json: json!({ "default_fallback": true }).to_string(),
            action_mode: ActionMode::CalmIntermission.as_str().into(),
            intermission_layout: IntermissionLayout::CalmAmbientHouse.as_str().into(),
            lighting_scene_on_ad: None,
            auto_skip_max_jumps: 0,
            enabled: true,
        },
    ]
}

impl AppService {
    pub async fn ensure_and_list_tv_profiles(&self) -> DomainResult<Vec<ShowProfileConfig>> {
        let mut rows = self
            .store
            .list_tv_show_profiles()
            .await
            .map_err(map_storage_err)?;
        if rows.is_empty() {
            for seed in default_seed_profiles() {
                if let Ok(saved) = self.store.upsert_tv_show_profile(seed).await {
                    rows.push(saved);
                }
            }
        }
        Ok(rows.into_iter().map(record_to_profile).collect())
    }

    pub async fn list_tv_profiles_api(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<ShowProfileConfig>> {
        require_tv_scope(actor, PermissionScope::Observe)?;
        self.ensure_and_list_tv_profiles().await
    }

    pub async fn save_tv_profile_api(
        &self,
        actor: &ActorContext,
        req: SaveTvShowProfileRequest,
    ) -> DomainResult<ShowProfileConfig> {
        require_tv_scope(actor, PermissionScope::Control)?;
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("tv-prof-{}", Uuid::new_v4()));
        let rec = TvShowProfileRecord {
            id,
            name: req.name.trim().to_string(),
            priority: req.priority,
            match_rules_json: serde_json::to_string(&req.match_rules)
                .unwrap_or_else(|_| "{}".into()),
            action_mode: req.action_mode.as_str().to_string(),
            intermission_layout: req.intermission_layout.as_str().to_string(),
            lighting_scene_on_ad: req.lighting_scene_on_ad.filter(|s| !s.trim().is_empty()),
            auto_skip_max_jumps: req.auto_skip_max_jumps.min(20) as i32,
            enabled: req.enabled,
        };
        let saved = self
            .store
            .upsert_tv_show_profile(rec)
            .await
            .map_err(map_storage_err)?;
        let prof = record_to_profile(saved);
        let all = self.ensure_and_list_tv_profiles().await?;
        let _ = self
            .tv
            .broadcast_to_all_nodes(
                CoreToNodeMessage::ProfileSync {
                    active_profile: None,
                    profiles: all,
                },
                None,
            )
            .await;
        Ok(prof)
    }

    pub async fn delete_tv_profile_api(
        &self,
        actor: &ActorContext,
        profile_id: &str,
    ) -> DomainResult<bool> {
        require_tv_scope(actor, PermissionScope::Control)?;
        self.store
            .delete_tv_show_profile(profile_id)
            .await
            .map_err(map_storage_err)
    }

    /// Detects whether an ad-free Plex or Infuse session is playing in `room_slug`.
    pub async fn detect_ad_free_media_session(&self, room_slug: &str) -> Option<String> {
        let slug_norm = room_slug
            .trim()
            .to_ascii_lowercase()
            .replace(['-', '_'], " ");
        let resources = self.store.list_resources().await.unwrap_or_default();
        for r in resources {
            if r.kind != ResourceKind::MediaPlayer {
                continue;
            }
            let backend = r
                .metadata
                .get("media_backend")
                .or_else(|| r.state.get("backend"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let app = r
                .state
                .get("app")
                .or_else(|| r.state.get("app_name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            if !backend.contains("plex") && !app.contains("plex") && !app.contains("infuse") {
                continue;
            }
            let playing = r
                .state
                .get("state")
                .or_else(|| r.state.get("playback_state"))
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("playing"))
                || r.state
                    .get("active_sessions")
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
                    > 0;
            if !playing {
                continue;
            }
            let name_norm = r.name.to_ascii_lowercase().replace(['-', '_'], " ");
            let room_match = name_norm.contains(&slug_norm)
                || r.state
                    .get("player_room")
                    .and_then(Value::as_str)
                    .is_some_and(|pr| {
                        pr.to_ascii_lowercase()
                            .replace(['-', '_'], " ")
                            .contains(&slug_norm)
                    })
                || backend == "plex";
            if room_match {
                let label = if app.contains("infuse") {
                    "infuse_ad_free_session"
                } else {
                    "plex_ad_free_session"
                };
                return Some(label.to_string());
            }
        }
        None
    }

    pub async fn list_tv_rooms(&self, actor: &ActorContext) -> DomainResult<Vec<TvRoomSummary>> {
        require_tv_scope(actor, PermissionScope::Observe)?;
        let nodes = self.store.list_tv_nodes().await.map_err(map_storage_err)?;
        let profiles = self.ensure_and_list_tv_profiles().await?;
        let profile_by_id: HashMap<&str, &ShowProfileConfig> =
            profiles.iter().map(|p| (p.id.as_str(), p)).collect();
        let sessions = self.tv.sessions.read().await;

        let mut out = Vec::with_capacity(nodes.len());
        for n in nodes {
            let live = sessions.get(&n.room_slug);
            let detected_program = n
                .detected_program_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<DetectedProgram>(s).ok());
            let active_profile = n
                .active_profile_id
                .as_deref()
                .and_then(|id| profile_by_id.get(id).copied().cloned())
                .or_else(|| {
                    profiles
                        .iter()
                        .find(|p| p.match_rules.default_fallback && p.enabled)
                        .cloned()
                });
            let connected = live.and_then(|l| l.tx.as_ref()).is_some();
            out.push(TvRoomSummary {
                id: n.id,
                room_slug: n.room_slug,
                display_name: n.display_name,
                status: if connected { "online".into() } else { n.status },
                connected,
                active_state: TvPlaybackState::parse(&n.active_state),
                active_hdmi_input: live
                    .map(|l| l.active_hdmi_input.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| n.hdmi_primary_phys_addr.clone()),
                muted: live.is_some_and(|l| l.muted),
                hdmi_primary_phys_addr: n.hdmi_primary_phys_addr,
                hdmi_intermission_phys_addr: n.hdmi_intermission_phys_addr,
                tv_driver: TvDriverKind::parse(&n.tv_driver),
                detected_program,
                active_profile,
                dormant_reason: live.and_then(|l| l.dormant_reason.clone()),
                snoozed_until: n.snoozed_until,
                telemetry: live.map(|l| l.telemetry.clone()).unwrap_or_default(),
                last_seen_at: n.last_seen_at,
            });
        }
        Ok(out)
    }

    pub async fn assign_tv_room_profile(
        &self,
        actor: &ActorContext,
        room_slug: &str,
        profile_id_or_name: &str,
    ) -> DomainResult<ShowProfileConfig> {
        require_tv_scope(actor, PermissionScope::Control)?;
        let slug = room_slug.trim().to_ascii_lowercase();
        let needle = profile_id_or_name.trim().to_ascii_lowercase();
        let profiles = self.ensure_and_list_tv_profiles().await?;
        let prof = profiles
            .iter()
            .find(|p| {
                p.id.eq_ignore_ascii_case(&needle)
                    || p.name.to_ascii_lowercase().contains(&needle)
                    || p.intermission_layout.as_str().eq_ignore_ascii_case(&needle)
            })
            .cloned()
            .ok_or_else(|| {
                DomainError::NotFound(format!("TV profile '{profile_id_or_name}' not found"))
            })?;

        if let Some(ex) = self
            .store
            .get_tv_node_by_slug(&slug)
            .await
            .map_err(map_storage_err)?
        {
            let _ = self
                .store
                .update_tv_node_runtime(
                    &slug,
                    &ex.status,
                    &ex.active_state,
                    ex.detected_program_json,
                    Some(prof.id.clone()),
                    ex.snoozed_until,
                )
                .await;
        }
        let _ = self
            .tv
            .send_to_room(
                &slug,
                CoreToNodeMessage::ProfileSync {
                    active_profile: Some(prof.clone()),
                    profiles: Vec::new(),
                },
            )
            .await;
        self.tv.notify_canvas(&slug);
        Ok(prof)
    }

    pub async fn trigger_tv_override(
        &self,
        actor: &ActorContext,
        room_slug: &str,
        action: TvOverrideAction,
    ) -> DomainResult<Value> {
        require_tv_scope(actor, PermissionScope::Control)?;
        let slug = room_slug.trim().to_ascii_lowercase();
        let now = Utc::now();
        if let Some(ex) = self
            .store
            .get_tv_node_by_slug(&slug)
            .await
            .map_err(map_storage_err)?
        {
            let (new_state, new_snooze) = match &action {
                TvOverrideAction::ReturnToTv | TvOverrideAction::MarkFalsePositive => (
                    TvPlaybackState::ProgramActive.as_str().to_string(),
                    ex.snoozed_until,
                ),
                TvOverrideAction::ForceIntermission
                | TvOverrideAction::MarkLastSecondsAsCommercial { .. } => (
                    TvPlaybackState::CommercialActive.as_str().to_string(),
                    ex.snoozed_until,
                ),
                TvOverrideAction::Snooze { minutes } => (
                    TvPlaybackState::Dormant.as_str().to_string(),
                    Some(now + Duration::minutes(i64::from((*minutes).clamp(5, 720)))),
                ),
                TvOverrideAction::ClearSnooze => {
                    (TvPlaybackState::ProgramActive.as_str().to_string(), None)
                }
                TvOverrideAction::AutoSkipStep { .. } => {
                    (ex.active_state.clone(), ex.snoozed_until)
                }
            };
            let _ = self
                .store
                .update_tv_node_runtime(
                    &slug,
                    &ex.status,
                    &new_state,
                    ex.detected_program_json,
                    ex.active_profile_id,
                    new_snooze,
                )
                .await;
            let mut guard = self.tv.sessions.write().await;
            let sess = guard.entry(slug.clone()).or_default();
            match &action {
                TvOverrideAction::ForceIntermission
                | TvOverrideAction::MarkLastSecondsAsCommercial { .. } => {
                    sess.commercial_started_at = Some(now);
                }
                TvOverrideAction::ReturnToTv | TvOverrideAction::MarkFalsePositive => {
                    sess.commercial_started_at = None;
                }
                TvOverrideAction::Snooze { minutes } => {
                    sess.commercial_started_at = None;
                    sess.dormant_reason = Some(format!("manual_snooze_{minutes}m"));
                }
                TvOverrideAction::ClearSnooze => sess.dormant_reason = None,
                TvOverrideAction::AutoSkipStep { .. } => {}
            }
        }

        let cmd_id = Uuid::new_v4().to_string();
        let dispatched = self
            .tv
            .send_to_room(
                &slug,
                CoreToNodeMessage::OverrideCommand {
                    command_id: cmd_id.clone(),
                    action: action.clone(),
                },
            )
            .await;

        let ev_payload = json!({
            "command_id": cmd_id,
            "room_slug": slug,
            "action": action,
            "actor": actor.label,
            "dispatched_to_node": dispatched,
        });
        self.events
            .publish(DomainEvent::new(
                "tv.override.triggered",
                "sentinel-tv",
                None,
                ev_payload.clone(),
            ))
            .await;
        self.tv.notify_canvas(&slug);
        Ok(ev_payload)
    }
}
