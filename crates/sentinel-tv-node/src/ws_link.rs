//! Reconnecting authenticated WebSocket transport between `sentinel-tv-node` and Sentinel Core.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tracing::{info, warn};
use tv_protocol::{CoreToNodeMessage, NodeToCoreMessage};

pub fn spawn_core_ws_link(
    ws_url: String,
    token: Option<String>,
    register_msg: NodeToCoreMessage,
    mut outbound_rx: mpsc::Receiver<NodeToCoreMessage>,
    inbound_tx: mpsc::Sender<CoreToNodeMessage>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut backoff_secs = 1u64;
        loop {
            let req = match ws_url.as_str().into_client_request() {
                Ok(mut r) => {
                    if let Some(ref tok) = token
                        && let Ok(val) = http::HeaderValue::from_str(&format!("Bearer {tok}"))
                    {
                        r.headers_mut().insert(http::header::AUTHORIZATION, val);
                    }
                    r
                }
                Err(e) => {
                    warn!(error = %e, "invalid Sentinel Core WS URL");
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    continue;
                }
            };

            match tokio_tungstenite::connect_async(req).await {
                Ok((ws_stream, _)) => {
                    info!(url = %ws_url, "connected to Sentinel Core TV WS");
                    backoff_secs = 1;
                    let (mut sink, mut stream) = ws_stream.split();
                    if let Ok(raw) = serde_json::to_string(&register_msg)
                        && sink.send(WsMessage::Text(raw.into())).await.is_err()
                    {
                        continue;
                    }

                    loop {
                        tokio::select! {
                            Some(out_msg) = outbound_rx.recv() => {
                                if let Ok(raw) = serde_json::to_string(&out_msg)
                                    && sink.send(WsMessage::Text(raw.into())).await.is_err()
                                {
                                    break;
                                }
                            }
                            incoming = stream.next() => {
                                match incoming {
                                    Some(Ok(WsMessage::Text(txt))) => {
                                        if let Ok(core_msg) = serde_json::from_str::<CoreToNodeMessage>(&txt) {
                                            let _ = inbound_tx.send(core_msg).await;
                                        }
                                    }
                                    Some(Ok(WsMessage::Ping(p))) => {
                                        let _ = sink.send(WsMessage::Pong(p)).await;
                                    }
                                    Some(Ok(WsMessage::Close(_))) | None => break,
                                    Some(Err(e)) => {
                                        warn!(error = %e, "Sentinel Core WS read error");
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!(error = %e, backoff_secs, "failed to connect to Sentinel Core WS; retrying");
                }
            }
            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(30);
        }
    })
}
