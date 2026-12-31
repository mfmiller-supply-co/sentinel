//! Sentinel TV HTTP, WebSocket, and pre-warmed SSE Canvas routes organized by concern:
//! - `ws`: `/api/v1/tv/ws` device-token authenticated node WebSocket
//! - `rest`: rooms, profiles, overrides, mark-commercial, false-positive, events
//! - `canvas`: LAN/Tailscale zero-login (Passkey externally) `/canvas` + SSE `/canvas/stream`
//! - `training`: switch history feed + 👍/👎 online model calibration endpoints

mod canvas;
mod rest;
mod training;
mod ws;

use axum::Router;
use axum::http::HeaderMap;
use axum::routing::{delete, get, post};

use crate::{ApiState, extract_client_ip};

pub(crate) fn tv_router() -> Router<ApiState> {
    Router::new()
        .route("/tv/ws", get(ws::ws_tv_node_upgrade))
        .route("/tv/rooms", get(rest::list_tv_rooms_api))
        .route(
            "/tv/rooms/{slug}/profile",
            post(rest::assign_tv_room_profile_api),
        )
        .route(
            "/tv/rooms/{slug}/override",
            post(rest::trigger_tv_override_api),
        )
        .route(
            "/tv/rooms/{slug}/mark-commercial",
            post(rest::mark_tv_commercial_api),
        )
        .route(
            "/tv/rooms/{slug}/false-positive",
            post(rest::mark_tv_false_positive_api),
        )
        .route(
            "/tv/rooms/{slug}/canvas",
            get(canvas::get_tv_room_canvas_api),
        )
        .route(
            "/tv/rooms/{slug}/canvas/stream",
            get(canvas::stream_tv_room_canvas_sse),
        )
        .route(
            "/tv/profiles",
            get(rest::list_tv_profiles_api).post(rest::save_tv_profile_api),
        )
        .route("/tv/profiles/{id}", delete(rest::delete_tv_profile_api))
        .route("/tv/events", get(rest::list_tv_events_api))
        .route("/tv/activity", get(training::list_tv_activity_api))
        .route("/tv/training", get(training::get_tv_training_api))
        .route(
            "/tv/events/{id}/feedback",
            post(training::rate_tv_event_api),
        )
        .route("/tv/training/reset", post(training::reset_tv_training_api))
}

pub(crate) fn is_lan_or_tailscale_request(headers: &HeaderMap) -> bool {
    if headers.contains_key("cf-connecting-ip") {
        return false;
    }
    match extract_client_ip(headers) {
        Some(ip) => sentinel_application::policy_engine::is_lan_or_tailscale_ip(&ip),
        None => true,
    }
}
