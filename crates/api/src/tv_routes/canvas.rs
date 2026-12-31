//! LAN/Tailscale zero-login (Passkey externally) 4K60 intermission canvas HTTP + SSE endpoints.
//! Continuously pre-warms `/tv/:room` so HDMI 2 flips active with zero loading flash.

use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method};
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::Stream;
use tokio::sync::mpsc;

use sentinel_application::TvCanvasPayload;
use sentinel_core::CorrelationId;

use crate::{ApiError, ApiState, authenticate};

use super::is_lan_or_tailscale_request;

pub(super) async fn get_tv_room_canvas_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
) -> Result<Json<TvCanvasPayload>, ApiError> {
    if !is_lan_or_tailscale_request(&headers) {
        let _ = authenticate(&state, &headers, &method).await?;
    }
    let payload = state
        .app
        .build_tv_canvas_payload(&slug)
        .await
        .map_err(|e| ApiError::from_domain(e, CorrelationId::new().to_string()))?;
    Ok(Json(payload))
}

pub(super) async fn stream_tv_room_canvas_sse(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    if !is_lan_or_tailscale_request(&headers) {
        let _ = authenticate(&state, &headers, &method).await?;
    }
    let room_slug = slug.trim().to_ascii_lowercase();
    let app = state.app.clone();
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(16);

    tokio::spawn(async move {
        let mut updates = app.tv().subscribe_canvas_updates();
        let mut refresh_tick = tokio::time::interval(Duration::from_secs(15));
        refresh_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        if let Ok(initial) = app.build_tv_canvas_payload(&room_slug).await
            && let Ok(json_str) = serde_json::to_string(&initial)
            && tx
                .send(Ok(Event::default().event("canvas").data(json_str)))
                .await
                .is_err()
        {
            return;
        }
        refresh_tick.tick().await;

        loop {
            tokio::select! {
                _ = tx.closed() => break,
                _ = refresh_tick.tick() => {
                    if let Ok(snap) = app.build_tv_canvas_payload(&room_slug).await
                        && let Ok(json_str) = serde_json::to_string(&snap)
                        && tx.send(Ok(Event::default().event("canvas").data(json_str))).await.is_err()
                    {
                        break;
                    }
                }
                ev = updates.recv() => {
                    match ev {
                        Ok(changed_room) if changed_room == room_slug || changed_room == "*" => {
                            if let Ok(snap) = app.build_tv_canvas_payload(&room_slug).await
                                && let Ok(json_str) = serde_json::to_string(&snap)
                                && tx.send(Ok(Event::default().event("canvas").data(json_str))).await.is_err()
                            {
                                break;
                            }
                        }
                        Ok(_) => {}
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    let stream = tokio_stream::wrappers::ReceiverStream::new(rx);
    Ok(Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("keep-alive"),
    ))
}
