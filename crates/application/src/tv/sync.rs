//! Inbound WebSocket message ingestion from `sentinel-tv-node`, cross-TV ad fingerprint
//! delta synchronization, and Main Bus domain event emission.

use chrono::Utc;
use serde_json::json;
use tokio::sync::mpsc;
use tv_protocol::{
    AdFingerprintRecord, CoreToNodeMessage, DEFAULT_MAX_COMMERCIAL_SECS, DetectedProgram,
    FingerprintDelta, NodeToCoreMessage, TvPlaybackState,
};
use uuid::Uuid;

use sentinel_core::{DomainError, DomainEvent, DomainResult, EventSeverity};
use sentinel_storage::{TvAdFingerprintRecord, TvEventRecord, TvNodeRecord};

use crate::service::AppService;

use super::sports::resolve_program_and_profile;

fn map_storage_err(err: sentinel_storage::StorageError) -> DomainError {
    DomainError::Internal(format!("storage_error: {err}"))
}

impl AppService {
    /// Processes a message from a connected `sentinel-tv-node`.
    /// Returns `Some((room_slug, node_id))` when the node completes `Register`.
    pub async fn handle_tv_node_message(
        &self,
        msg: NodeToCoreMessage,
        sender: &mpsc::Sender<CoreToNodeMessage>,
    ) -> DomainResult<Option<(String, String)>> {
        match msg {
            NodeToCoreMessage::Register {
                node_id,
                room_slug,
                display_name,
                hdmi_primary_phys_addr,
                hdmi_intermission_phys_addr,
                tv_driver,
                tv_ip,
                infer_url,
                ..
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                let existing = self
                    .store
                    .get_tv_node_by_slug(&slug)
                    .await
                    .map_err(map_storage_err)?;
                let profiles = self.ensure_and_list_tv_profiles().await?;
                let active_profile = existing
                    .as_ref()
                    .and_then(|ex| ex.active_profile_id.as_deref())
                    .and_then(|id| profiles.iter().find(|p| p.id == id).cloned())
                    .or_else(|| {
                        profiles
                            .iter()
                            .find(|p| p.match_rules.default_fallback && p.enabled)
                            .cloned()
                    });

                let now = Utc::now();
                let snoozed_until = existing
                    .as_ref()
                    .and_then(|ex| ex.snoozed_until)
                    .filter(|dt| *dt > now);
                let dormant_reason = if snoozed_until.is_some() {
                    Some("manual_snooze".into())
                } else {
                    self.detect_ad_free_media_session(&slug).await
                };
                let dormant = dormant_reason.is_some();
                let initial_state = if dormant {
                    TvPlaybackState::Dormant
                } else {
                    TvPlaybackState::ProgramActive
                };

                let _ = self
                    .store
                    .upsert_tv_node(TvNodeRecord {
                        id: node_id.clone(),
                        room_slug: slug.clone(),
                        display_name,
                        hdmi_primary_phys_addr: hdmi_primary_phys_addr.clone(),
                        hdmi_intermission_phys_addr,
                        tv_driver: tv_driver.as_str().into(),
                        tv_ip,
                        infer_url,
                        status: "online".into(),
                        active_state: initial_state.as_str().into(),
                        detected_program_json: existing.and_then(|e| e.detected_program_json),
                        active_profile_id: active_profile.as_ref().map(|p| p.id.clone()),
                        snoozed_until,
                        last_seen_at: now,
                    })
                    .await
                    .map_err(map_storage_err)?;

                self.tv
                    .register_node_sender(&slug, &node_id, &hdmi_primary_phys_addr, sender.clone())
                    .await;
                if let Some(sess) = self.tv.sessions.write().await.get_mut(&slug) {
                    sess.dormant_reason = dormant_reason.clone();
                }

                let fps = self
                    .store
                    .list_tv_ad_fingerprints()
                    .await
                    .map_err(map_storage_err)?;
                let delta = FingerprintDelta {
                    upsert: fps
                        .into_iter()
                        .map(|f| AdFingerprintRecord {
                            id: f.id,
                            label: f.label,
                            source_room: f.source_room,
                            hashes: f.hashes,
                            hit_count: f.hit_count.max(0) as u64,
                            last_matched_at: f.last_matched_at,
                            created_at: f.created_at,
                        })
                        .collect(),
                    remove_ids: Vec::new(),
                    revision: self.tv.current_fingerprint_revision(),
                };

                let classifier_model = self.get_or_default_tv_model(&slug).await.ok();

                let _ = sender.try_send(CoreToNodeMessage::Welcome {
                    node_id: node_id.clone(),
                    room_slug: slug.clone(),
                    active_profile,
                    profiles,
                    fingerprint_delta: delta,
                    classifier_model,
                    dormant,
                    dormant_reason,
                    snoozed_until,
                    max_commercial_secs: DEFAULT_MAX_COMMERCIAL_SECS,
                });
                return Ok(Some((slug, node_id)));
            }

            NodeToCoreMessage::Heartbeat {
                room_slug,
                state,
                telemetry,
                active_hdmi_input,
                muted,
                ..
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                let ad_free_reason = self.detect_ad_free_media_session(&slug).await;
                let existing = self.store.get_tv_node_by_slug(&slug).await.ok().flatten();
                let snooze_active = existing
                    .as_ref()
                    .and_then(|n| n.snoozed_until)
                    .is_some_and(|dt| dt > Utc::now());
                let desired_dormant = if snooze_active {
                    Some("manual_snooze".into())
                } else {
                    ad_free_reason
                };
                {
                    let mut guard = self.tv.sessions.write().await;
                    let sess = guard.entry(slug.clone()).or_default();
                    sess.telemetry = telemetry;
                    sess.active_hdmi_input = active_hdmi_input;
                    sess.muted = muted;
                    if desired_dormant.is_some() != sess.dormant_reason.is_some() {
                        sess.dormant_reason = desired_dormant.clone();
                        let _ = sender.try_send(CoreToNodeMessage::SetDormant {
                            dormant: desired_dormant.is_some(),
                            reason: desired_dormant,
                            snoozed_until: existing.as_ref().and_then(|n| n.snoozed_until),
                        });
                    }
                }
                if let Some(ex) = existing {
                    let _ = self
                        .store
                        .update_tv_node_runtime(
                            &slug,
                            "online",
                            state.as_str(),
                            ex.detected_program_json,
                            ex.active_profile_id,
                            ex.snoozed_until,
                        )
                        .await;
                }
                self.tv.notify_canvas(&slug);
            }

            NodeToCoreMessage::StateTransition {
                node_id,
                room_slug,
                from,
                to,
                reason,
                confidence,
                matched_fingerprint_id,
                detected_program,
                features,
                timestamp,
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                if let Some(ref fp_id) = matched_fingerprint_id {
                    let _ = self.store.record_tv_fingerprint_hit(fp_id).await;
                }
                let duration_secs: Option<i64> = {
                    let mut guard = self.tv.sessions.write().await;
                    let sess = guard.entry(slug.clone()).or_default();
                    if to == TvPlaybackState::CommercialActive {
                        sess.commercial_started_at.get_or_insert(timestamp);
                        None
                    } else if matches!(
                        to,
                        TvPlaybackState::ProgramActive | TvPlaybackState::Dormant
                    ) {
                        sess.commercial_started_at
                            .take()
                            .map(|started| (timestamp - started).num_seconds().max(0))
                    } else {
                        None
                    }
                };

                let existing = self.store.get_tv_node_by_slug(&slug).await.ok().flatten();
                let program_title =
                    detected_program
                        .as_ref()
                        .map(|p| p.title.clone())
                        .or_else(|| {
                            existing
                                .as_ref()
                                .and_then(|e| e.detected_program_json.as_deref())
                                .and_then(|raw| serde_json::from_str::<DetectedProgram>(raw).ok())
                                .map(|p| p.title)
                        });
                let prog_json = detected_program
                    .as_ref()
                    .and_then(|p| serde_json::to_string(p).ok())
                    .or_else(|| {
                        existing
                            .as_ref()
                            .and_then(|e| e.detected_program_json.clone())
                    });
                let active_profile_id = existing.as_ref().and_then(|e| e.active_profile_id.clone());
                let _ = self
                    .store
                    .update_tv_node_runtime(
                        &slug,
                        "online",
                        to.as_str(),
                        prog_json,
                        active_profile_id.clone(),
                        existing.and_then(|e| e.snoozed_until),
                    )
                    .await;

                let bus_event_type = if to == TvPlaybackState::CommercialActive
                    && from != TvPlaybackState::ProgramReturnCandidate
                {
                    Some("tv.commercial.started")
                } else if matches!(
                    to,
                    TvPlaybackState::ProgramActive | TvPlaybackState::Dormant
                ) && matches!(
                    from,
                    TvPlaybackState::CommercialActive | TvPlaybackState::ProgramReturnCandidate
                ) {
                    Some("tv.commercial.ended")
                } else {
                    None
                };

                let payload = json!({
                    "node_id": node_id,
                    "room_slug": slug,
                    "from": from.as_str(),
                    "to": to.as_str(),
                    "reason": reason,
                    "confidence": confidence,
                    "matched_fingerprint_id": matched_fingerprint_id,
                    "active_profile_id": active_profile_id,
                    "program_title": program_title,
                    "duration_secs": duration_secs,
                    "features": features,
                });
                let _ = self
                    .store
                    .insert_tv_event(TvEventRecord {
                        id: Uuid::new_v4().to_string(),
                        node_id,
                        room_slug: slug.clone(),
                        event_type: bus_event_type.unwrap_or("tv.state.transition").to_string(),
                        from_state: Some(from.as_str().into()),
                        to_state: Some(to.as_str().into()),
                        reason,
                        confidence,
                        payload_json: payload.to_string(),
                        created_at: timestamp,
                    })
                    .await;

                if let Some(ev_name) = bus_event_type {
                    self.events
                        .publish(
                            DomainEvent::new(ev_name, "sentinel-tv", None, payload)
                                .with_severity(EventSeverity::Info),
                        )
                        .await;
                }
                self.tv.notify_canvas(&slug);
            }

            NodeToCoreMessage::FingerprintLearned {
                node_id,
                room_slug,
                label,
                hashes,
                source_window_secs,
                timestamp,
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                if !hashes.is_empty() {
                    let fp_id = format!("ad-{}", Uuid::new_v4());
                    let stored = TvAdFingerprintRecord {
                        id: fp_id.clone(),
                        hashes: hashes.clone(),
                        label: label.clone(),
                        source_room: slug.clone(),
                        hit_count: 1,
                        last_matched_at: Some(timestamp),
                        created_at: timestamp,
                    };
                    if let Ok((saved, evicted)) = self.store.save_tv_ad_fingerprint(stored).await {
                        let rev = self.tv.next_fingerprint_revision();
                        let delta = FingerprintDelta {
                            upsert: vec![AdFingerprintRecord {
                                id: saved.id,
                                label: saved.label,
                                source_room: saved.source_room,
                                hashes: saved.hashes,
                                hit_count: saved.hit_count.max(0) as u64,
                                last_matched_at: saved.last_matched_at,
                                created_at: saved.created_at,
                            }],
                            remove_ids: evicted,
                            revision: rev,
                        };
                        let _ = self
                            .tv
                            .broadcast_to_all_nodes(
                                CoreToNodeMessage::FingerprintSync { delta },
                                None,
                            )
                            .await;
                    }
                    let _ = self
                        .store
                        .insert_tv_event(TvEventRecord {
                            id: Uuid::new_v4().to_string(),
                            node_id,
                            room_slug: slug,
                            event_type: "tv.fingerprint.learned".into(),
                            from_state: None,
                            to_state: None,
                            reason: format!("learned {label} ({source_window_secs}s)"),
                            confidence: 1.0,
                            payload_json: json!({
                                "fingerprint_id": fp_id,
                                "hash_count": hashes.len()
                            })
                            .to_string(),
                            created_at: timestamp,
                        })
                        .await;
                }
            }

            NodeToCoreMessage::FalsePositiveReported {
                node_id,
                room_slug,
                fingerprint_id,
                reason,
                timestamp,
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                if let Some(ref fp_id) = fingerprint_id {
                    let _ = self.store.delete_tv_ad_fingerprint(fp_id).await;
                    let rev = self.tv.next_fingerprint_revision();
                    let _ = self
                        .tv
                        .broadcast_to_all_nodes(
                            CoreToNodeMessage::FingerprintSync {
                                delta: FingerprintDelta {
                                    upsert: Vec::new(),
                                    remove_ids: vec![fp_id.clone()],
                                    revision: rev,
                                },
                            },
                            None,
                        )
                        .await;
                }
                let _ = self
                    .store
                    .insert_tv_event(TvEventRecord {
                        id: Uuid::new_v4().to_string(),
                        node_id,
                        room_slug: slug.clone(),
                        event_type: "tv.false_positive.reported".into(),
                        from_state: None,
                        to_state: Some(TvPlaybackState::ProgramActive.as_str().into()),
                        reason,
                        confidence: 1.0,
                        payload_json: json!({ "removed_fingerprint_id": fingerprint_id })
                            .to_string(),
                        created_at: timestamp,
                    })
                    .await;
                self.tv.notify_canvas(&slug);
            }

            NodeToCoreMessage::ProgramTranscriptHint {
                node_id,
                room_slug,
                transcript,
                entities,
                timestamp,
                ..
            } => {
                let slug = room_slug.trim().to_ascii_lowercase();
                let profiles = self.ensure_and_list_tv_profiles().await?;
                let golf = if entities
                    .leagues
                    .iter()
                    .any(|l| l.eq_ignore_ascii_case("PGA"))
                    || entities
                        .sports
                        .iter()
                        .any(|s| s.eq_ignore_ascii_case("golf"))
                {
                    self.tv.sports().get_pga_leaderboard().await
                } else {
                    None
                };
                let mut games = Vec::new();
                for lg in &entities.leagues {
                    if !lg.eq_ignore_ascii_case("PGA") {
                        games.extend(self.tv.sports().get_league_games(lg).await);
                    }
                }
                let (detected, matched_profile) = resolve_program_and_profile(
                    &transcript,
                    &entities,
                    golf.as_ref(),
                    &games,
                    &profiles,
                );
                if let Some(ref prog) = detected {
                    let existing = self.store.get_tv_node_by_slug(&slug).await.ok().flatten();
                    let state_str = existing
                        .as_ref()
                        .map(|e| e.active_state.clone())
                        .unwrap_or_else(|| TvPlaybackState::ProgramActive.as_str().into());
                    let new_prof_id = matched_profile
                        .as_ref()
                        .map(|p| p.id.clone())
                        .or_else(|| existing.as_ref().and_then(|e| e.active_profile_id.clone()));
                    let _ = self
                        .store
                        .update_tv_node_runtime(
                            &slug,
                            "online",
                            &state_str,
                            serde_json::to_string(prog).ok(),
                            new_prof_id.clone(),
                            existing.and_then(|e| e.snoozed_until),
                        )
                        .await;
                    if let Some(ref prof) = matched_profile {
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
                    }
                    let ev_payload = json!({
                        "node_id": node_id,
                        "room_slug": slug,
                        "program": prog,
                        "active_profile_id": new_prof_id,
                    });
                    let _ = self
                        .store
                        .insert_tv_event(TvEventRecord {
                            id: Uuid::new_v4().to_string(),
                            node_id,
                            room_slug: slug.clone(),
                            event_type: "tv.program.identified".into(),
                            from_state: None,
                            to_state: None,
                            reason: prog.title.clone(),
                            confidence: prog.confidence,
                            payload_json: ev_payload.to_string(),
                            created_at: timestamp,
                        })
                        .await;
                    self.events
                        .publish(DomainEvent::new(
                            "tv.program.identified",
                            "sentinel-tv",
                            None,
                            ev_payload,
                        ))
                        .await;
                    self.tv.notify_canvas(&slug);
                }
            }

            NodeToCoreMessage::CommandAck { .. } => {}
        }
        Ok(None)
    }
}
