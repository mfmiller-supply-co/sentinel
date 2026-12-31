//! Authenticated WebSocket endpoint (`/api/v1/tv/ws`) for `sentinel-tv-node` edge agents.

use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, Method};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tracing::warn;
use tv_protocol::{CoreToNodeMessage, NodeToCoreMessage};

use crate::{ApiError, ApiState, authenticate};

pub(super) async fn ws_tv_node_upgrade(
    ws: WebSocketUpgrade,
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Response, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let app = state.app.clone();
    Ok(ws.on_upgrade(move |socket| handle_tv_node_ws(socket, app)))
}

async fn handle_tv_node_ws(socket: WebSocket, app: sentinel_application::AppService) {
    let (mut ws_sink, mut ws_stream) = socket.split();
    let (out_tx, mut out_rx) = mpsc::channel::<CoreToNodeMessage>(64);

    let mut writer_task = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let Ok(raw) = serde_json::to_string(&msg) else {
                continue;
            };
            if ws_sink.send(Message::Text(raw.into())).await.is_err() {
                break;
            }
        }
    });

    let mut registered: Option<(String, String)> = None;
    let mut ping_tick = tokio::time::interval(Duration::from_secs(20));
    ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ping_tick.tick().await;

    loop {
        tokio::select! {
            _ = &mut writer_task => break,
            _ = ping_tick.tick() => {
                let _ = out_tx.try_send(CoreToNodeMessage::Ping { timestamp: chrono::Utc::now() });
            }
            incoming = ws_stream.next() => {
                let Some(Ok(frame)) = incoming else {
                    break;
                };
                match frame {
                    Message::Text(txt) => {
                        match serde_json::from_str::<NodeToCoreMessage>(&txt) {
                            Ok(node_msg) => {
                                match app.handle_tv_node_message(node_msg, &out_tx).await {
                                    Ok(Some((slug, node_id))) => {
                                        registered = Some((slug, node_id));
                                    }
                                    Ok(None) => {}
                                    Err(err) => {
                                        warn!(error = %err, "failed to process sentinel-tv-node WS message");
                                    }
                                }
                            }
                            Err(err) => {
                                warn!(error = %err, "malformed sentinel-tv-node WS JSON");
                            }
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    writer_task.abort();
    if let Some((slug, node_id)) = registered {
        app.tv().unregister_node_sender(&slug, &node_id).await;
    }
}
