//! Sentinel TV application layer, organized by single responsibility:
//! - `types`: API view DTOs & canvas payload schemas
//! - `hub`: in-memory node session registry, broadcast & fingerprint revisioning
//! - `profiles`: profile CRUD, room status listing, manual overrides, Plex/Infuse dormant guard
//! - `sync`: node WebSocket message ingestion, cross-TV fingerprint delta fan-out, Main Bus events
//! - `canvas`: zero-IP-leak 10-foot 4K intermission canvas payload builder
//! - `sports`: `$0` public ESPN feeds + entity-to-profile resolver

pub mod canvas;
pub mod hub;
pub mod profiles;
pub mod sports;
pub mod sync;
pub mod types;

pub use hub::TvOrchestrator;
pub use sports::{
    GolfLeaderboardView, GolfPlayerRow, LeagueTickerItem, SportsFeedEngine, SportsGameView,
    parse_espn_golf_leaderboard, parse_espn_team_scoreboard, resolve_program_and_profile,
};
pub use types::{
    SaveTvShowProfileRequest, TvCameraMotionCard, TvCanvasPayload, TvCanvasWeatherSummary,
    TvRoomSummary,
};

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use chrono::Utc;
    use tokio::sync::mpsc;
    use tv_protocol::{CoreToNodeMessage, NodeToCoreMessage, TvDriverKind, TvPlaybackState};

    use crate::ai_guardrails::{ToolExecutionTier, tool_execution_tier};
    use crate::service::AppService;
    use sentinel_homekit::HomeKitBridge;
    use sentinel_integrations::IntegrationRegistry;
    use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};

    #[test]
    fn tv_agent_tools_have_expected_guardrail_tiers() {
        assert_eq!(
            tool_execution_tier("get_tv_status"),
            Some(ToolExecutionTier::Tier0AutoRead)
        );
        assert_eq!(
            tool_execution_tier("set_tv_profile"),
            Some(ToolExecutionTier::Tier0AutoSafeHome)
        );
        assert_eq!(
            tool_execution_tier("control_tv_intermission"),
            Some(ToolExecutionTier::Tier0AutoSafeHome)
        );
        assert_eq!(
            tool_execution_tier("mark_tv_commercial"),
            Some(ToolExecutionTier::Tier0AutoSafeHome)
        );
    }

    #[tokio::test]
    async fn cross_tv_fingerprint_delta_sync_and_main_bus_events() {
        let db = Database::open(&DatabaseConfig::in_memory());
        assert!(db.is_ok());
        let Ok(db) = db else {
            return;
        };
        let store = Store::new(db, SecretBox::new(MasterKey::generate()));
        let app = AppService::new(
            store.clone(),
            Arc::new(IntegrationRegistry::new()),
            HomeKitBridge::new(store, false, "ffmpeg"),
            24,
        );

        let (tx1, mut rx1) = mpsc::channel(16);
        let (tx2, mut rx2) = mpsc::channel(16);
        let mut bus_rx = app.events().subscribe();

        let _ = app
            .handle_tv_node_message(
                NodeToCoreMessage::Register {
                    node_id: "node-1".into(),
                    room_slug: "living-room".into(),
                    display_name: "Living Room".into(),
                    hdmi_primary_phys_addr: "1.0.0.0".into(),
                    hdmi_intermission_phys_addr: "2.0.0.0".into(),
                    tv_driver: TvDriverKind::Mock,
                    tv_ip: None,
                    infer_url: None,
                    capabilities: vec!["mock".into()],
                    firmware_version: "0.1.0".into(),
                },
                &tx1,
            )
            .await;
        let _ = app
            .handle_tv_node_message(
                NodeToCoreMessage::Register {
                    node_id: "node-2".into(),
                    room_slug: "den".into(),
                    display_name: "Den".into(),
                    hdmi_primary_phys_addr: "1.0.0.0".into(),
                    hdmi_intermission_phys_addr: "2.0.0.0".into(),
                    tv_driver: TvDriverKind::Mock,
                    tv_ip: None,
                    infer_url: None,
                    capabilities: vec!["mock".into()],
                    firmware_version: "0.1.0".into(),
                },
                &tx2,
            )
            .await;
        let _ = rx1.try_recv();
        let _ = rx2.try_recv();

        let _ = app
            .handle_tv_node_message(
                NodeToCoreMessage::FingerprintLearned {
                    node_id: "node-1".into(),
                    room_slug: "living-room".into(),
                    label: "Insurance Ad".into(),
                    hashes: vec![11, 22, 33, 44],
                    source_window_secs: 5,
                    timestamp: Utc::now(),
                },
                &tx1,
            )
            .await;

        let synced = rx2.try_recv();
        assert!(matches!(
            synced,
            Ok(CoreToNodeMessage::FingerprintSync { ref delta }) if delta.upsert.len() == 1
        ));

        let _ = app
            .handle_tv_node_message(
                NodeToCoreMessage::StateTransition {
                    node_id: "node-1".into(),
                    room_slug: "living-room".into(),
                    from: TvPlaybackState::CommercialCandidate,
                    to: TvPlaybackState::CommercialActive,
                    reason: "commercial_confirmed".into(),
                    confidence: 0.91,
                    matched_fingerprint_id: None,
                    detected_program: None,
                    timestamp: Utc::now(),
                },
                &tx1,
            )
            .await;

        let bus_ev = bus_rx.try_recv();
        assert!(matches!(
            bus_ev,
            Ok(ev) if ev.event_type == "tv.commercial.started"
        ));
    }
}
