//! Zero-internal-IP-leaking 10-foot 4K intermission canvas payload builder for `/tv/:room`.

use std::collections::HashMap;

use chrono::{Duration, Utc};
use serde_json::Value;
use tv_protocol::{
    ActionMode, DEFAULT_MAX_COMMERCIAL_SECS, DetectedProgram, IntermissionLayout, TvPlaybackState,
};

use sentinel_core::{DomainError, DomainResult, ResourceHealth, ResourceId, ResourceKind};
use sentinel_integrations::{LOCAL_STATION_PREF_KEY, PersistedLocalStation};

use crate::service::AppService;

use super::types::{TvCameraMotionCard, TvCanvasPayload, TvCanvasWeatherSummary};

fn map_storage_err(err: sentinel_storage::StorageError) -> DomainError {
    DomainError::Internal(format!("storage_error: {err}"))
}

impl AppService {
    pub async fn build_tv_canvas_payload(&self, room_slug: &str) -> DomainResult<TvCanvasPayload> {
        let slug = room_slug.trim().to_ascii_lowercase();
        let node = self
            .store
            .get_tv_node_by_slug(&slug)
            .await
            .map_err(map_storage_err)?;
        let profiles = self.ensure_and_list_tv_profiles().await?;
        let live = self.tv.sessions.read().await.get(&slug).cloned();

        let display_name = node
            .as_ref()
            .map(|n| n.display_name.clone())
            .unwrap_or_else(|| title_case_slug(&slug));
        let active_state = node
            .as_ref()
            .map(|n| TvPlaybackState::parse(&n.active_state))
            .unwrap_or(TvPlaybackState::ProgramActive);
        let detected_program = node
            .as_ref()
            .and_then(|n| n.detected_program_json.as_deref())
            .and_then(|s| serde_json::from_str::<DetectedProgram>(s).ok());
        let active_profile = node
            .as_ref()
            .and_then(|n| n.active_profile_id.as_deref())
            .and_then(|id| profiles.iter().find(|p| p.id == id).cloned())
            .or_else(|| {
                profiles
                    .iter()
                    .find(|p| p.match_rules.default_fallback && p.enabled)
                    .cloned()
            });

        let layout = active_profile
            .as_ref()
            .map(|p| p.intermission_layout)
            .unwrap_or(IntermissionLayout::CalmAmbientHouse);
        let action_mode = active_profile
            .as_ref()
            .map(|p| p.action_mode)
            .unwrap_or(ActionMode::SmartSwap);
        let active_profile_name = active_profile
            .as_ref()
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "Calm Ambient House".into());

        let commercial_elapsed_secs = live
            .as_ref()
            .and_then(|l| l.commercial_started_at)
            .map(|started| (Utc::now() - started).num_seconds().max(0) as u64)
            .unwrap_or(0);

        let golf_leaderboard = if layout == IntermissionLayout::GolfLeaderboard {
            self.tv.sports().get_pga_leaderboard().await
        } else {
            None
        };

        let (active_game, league_ticker) = if matches!(
            layout,
            IntermissionLayout::SportsGamecast
                | IntermissionLayout::MultiLeagueTicker
                | IntermissionLayout::HighlightsAndStats
        ) {
            let primary_league = detected_program
                .as_ref()
                .and_then(|p| p.league.as_deref())
                .unwrap_or("NFL");
            let primary_games = self.tv.sports().get_league_games(primary_league).await;
            let matched = detected_program
                .as_ref()
                .and_then(|p| p.event_id.as_deref())
                .and_then(|eid| primary_games.iter().find(|g| g.event_id == eid).cloned())
                .or_else(|| primary_games.iter().find(|g| g.is_live).cloned())
                .or_else(|| primary_games.first().cloned());
            let ticker = self
                .tv
                .sports()
                .get_multi_league_ticker(&["NFL", "NBA", "MLB", "NHL", "CFB"])
                .await;
            (matched, ticker)
        } else {
            (None, Vec::new())
        };

        let (weather, recent_camera_motion, household_status_label) =
            self.build_ambient_house_context().await;

        Ok(TvCanvasPayload {
            room_slug: slug,
            display_name,
            node_connected: live.as_ref().and_then(|l| l.tx.as_ref()).is_some(),
            active_state,
            audio_armed: active_state != TvPlaybackState::Dormant,
            auto_return_ready: active_state != TvPlaybackState::Dormant,
            commercial_elapsed_secs,
            max_commercial_secs: DEFAULT_MAX_COMMERCIAL_SECS,
            layout,
            action_mode,
            active_profile_name,
            detected_program,
            dormant_reason: live.and_then(|l| l.dormant_reason),
            snoozed_until: node.and_then(|n| n.snoozed_until),
            golf_leaderboard,
            active_game,
            league_ticker,
            weather,
            recent_camera_motion,
            household_status_label,
            updated_at: Utc::now(),
        })
    }

    async fn build_ambient_house_context(
        &self,
    ) -> (
        Option<TvCanvasWeatherSummary>,
        Option<TvCameraMotionCard>,
        String,
    ) {
        let resources = self.store.list_resources().await.unwrap_or_default();
        let mut weather: Option<TvCanvasWeatherSummary> = None;

        if let Ok(Some(loc)) = self.store.get_preference("home_location").await
            && let (Some(lat), Some(lon)) = (
                loc.get("latitude")
                    .or_else(|| loc.get("lat"))
                    .and_then(Value::as_f64),
                loc.get("longitude")
                    .or_else(|| loc.get("lon"))
                    .and_then(Value::as_f64),
            )
        {
            let persisted = self
                .store
                .get_preference(LOCAL_STATION_PREF_KEY)
                .await
                .ok()
                .flatten()
                .and_then(|v| serde_json::from_value::<PersistedLocalStation>(v).ok());
            if let Ok(forecast) = self
                .weather
                .get_forecast(lat, lon, persisted, &resources, true)
                .await
            {
                weather = Some(TvCanvasWeatherSummary {
                    temp_f: forecast.current.temp_f,
                    condition: wmo_code_label(forecast.current.weather_code).to_string(),
                    high_f: forecast.daily.first().map(|d| d.temp_max_f),
                    low_f: forecast.daily.first().map(|d| d.temp_min_f),
                    location_label: loc
                        .get("label")
                        .or_else(|| loc.get("name"))
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                });
            }
        }

        let mut recent_camera_motion = None;
        let cutoff = Utc::now() - Duration::minutes(30);
        let entry_cameras: HashMap<ResourceId, String> = resources
            .iter()
            .filter(|r| {
                matches!(r.kind, ResourceKind::Camera | ResourceKind::Doorbell) && {
                    let n = r.name.to_ascii_lowercase();
                    n.contains("front")
                        || n.contains("door")
                        || n.contains("driveway")
                        || n.contains("porch")
                }
            })
            .map(|r| (r.id, r.name.clone()))
            .collect();

        if !entry_cameras.is_empty()
            && let Ok(events) = self.store.list_events(None, None, 40).await
        {
            for ev in events {
                if ev.timestamp < cutoff {
                    continue;
                }
                let Some(rid) = ev.resource_id else {
                    continue;
                };
                let Some(cam_name) = entry_cameras.get(&rid) else {
                    continue;
                };
                if ev.event_type.contains("motion")
                    || ev.event_type.contains("person")
                    || ev.event_type.contains("vehicle")
                    || ev.event_type.contains("doorbell")
                    || ev.event_type.contains("package")
                {
                    let label = ev
                        .payload
                        .get("detection_kind")
                        .and_then(Value::as_str)
                        .unwrap_or("Motion detected")
                        .to_string();
                    let event_ref = ev
                        .payload
                        .get("protect_event_id")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    let thumbnail_url = if let Some(eid) = event_ref {
                        format!("/api/v1/resources/{rid}/events/{eid}/thumbnail")
                    } else {
                        format!("/api/v1/resources/{rid}/snapshot")
                    };
                    recent_camera_motion = Some(TvCameraMotionCard {
                        camera_name: cam_name.clone(),
                        event_label: label,
                        thumbnail_url,
                        occurred_at: ev.timestamp,
                    });
                    break;
                }
            }
        }

        let degraded_count = resources
            .iter()
            .filter(|r| {
                matches!(
                    r.health,
                    ResourceHealth::Degraded | ResourceHealth::Unreachable
                )
            })
            .count();
        let household_status_label = if degraded_count == 0 {
            "All Systems Quiet".into()
        } else if degraded_count == 1 {
            "1 Device Attention".into()
        } else {
            format!("{degraded_count} Devices Attention")
        };

        (weather, recent_camera_motion, household_status_label)
    }
}

fn wmo_code_label(code: i32) -> &'static str {
    match code {
        0 => "Clear",
        1..=3 => "Partly Cloudy",
        45 | 48 => "Fog",
        51..=57 => "Drizzle",
        61..=67 | 80..=82 => "Rain",
        71..=77 | 85..=86 => "Snow",
        95..=99 => "Thunderstorm",
        _ => "Cloudy",
    }
}

fn title_case_slug(slug: &str) -> String {
    slug.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}
