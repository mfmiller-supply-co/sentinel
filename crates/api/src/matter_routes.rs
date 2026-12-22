use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message as TungMessage;
use tracing::warn;

use crate::{ApiError, ApiState, authenticate};

pub(crate) async fn get_matter_status_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .get_matter_status(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

#[derive(Debug, Deserialize)]
pub(crate) struct SaveMatterWifiRequest {
    wifi_ssid: String,
    #[serde(default)]
    wifi_password: Option<String>,
    #[serde(default)]
    default_vlan_id: Option<String>,
    #[serde(default)]
    default_vlan_name: Option<String>,
    #[serde(default)]
    controller_url: Option<String>,
}

pub(crate) async fn put_matter_wifi_credentials_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveMatterWifiRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .save_matter_wifi_credentials(
            &actor,
            req.wifi_ssid,
            req.wifi_password,
            req.default_vlan_id,
            req.default_vlan_name,
            req.controller_url,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub(crate) struct StartMatterCommissionRequest {
    pairing_code: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    room_name: Option<String>,
    #[serde(default)]
    wifi_ssid: Option<String>,
    #[serde(default)]
    wifi_password: Option<String>,
    #[serde(default)]
    target_network_id: Option<String>,
    #[serde(default)]
    target_network_name: Option<String>,
    #[serde(default)]
    prefer_ble: Option<bool>,
}

pub(crate) async fn post_matter_commission_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<StartMatterCommissionRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .start_matter_commission(
            &actor,
            req.pairing_code,
            req.name,
            req.room_name,
            req.wifi_ssid,
            req.wifi_password,
            req.target_network_id,
            req.target_network_name,
            req.prefer_ble,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

pub(crate) async fn get_matter_commission_job_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(job_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .get_matter_commission_job(&actor, &job_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

/// Authenticated WebSocket proxy bridging Chrome Web Bluetooth (or an ESP32 BLE proxy)
/// directly to `sentinel-matter`'s local `/ble` WebSocket endpoint.
pub(crate) async fn ws_matter_ble_proxy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let upstream_url = state
        .app
        .resolve_matter_ble_proxy_ws_url(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(ws.on_upgrade(move |client_ws| relay_ble_ws(client_ws, upstream_url)))
}

async fn relay_ble_ws(mut client_ws: WebSocket, upstream_url: String) {
    let upstream = match tokio_tungstenite::connect_async(&upstream_url).await {
        Ok((ws, _)) => ws,
        Err(err) => {
            warn!(error = %err, "Failed to connect BLE proxy upstream to sentinel-matter");
            let _ = client_ws
                .send(Message::Text(
                    json!({
                        "type": "error",
                        "error": format!("sentinel-matter controller offline: {err}")
                    })
                    .to_string()
                    .into(),
                ))
                .await;
            return;
        }
    };

    let (mut up_tx, mut up_rx) = upstream.split();
    let (mut cli_tx, mut cli_rx) = client_ws.split();

    let c2u = async {
        while let Some(Ok(msg)) = cli_rx.next().await {
            let mapped = match msg {
                Message::Text(t) => TungMessage::Text(t.to_string().into()),
                Message::Binary(b) => TungMessage::Binary(b),
                Message::Ping(p) => TungMessage::Ping(p),
                Message::Pong(p) => TungMessage::Pong(p),
                Message::Close(_) => break,
            };
            if up_tx.send(mapped).await.is_err() {
                break;
            }
        }
    };

    let u2c = async {
        while let Some(Ok(msg)) = up_rx.next().await {
            let mapped = match msg {
                TungMessage::Text(t) => Message::Text(t.to_string().into()),
                TungMessage::Binary(b) => Message::Binary(b),
                TungMessage::Ping(p) => Message::Ping(p),
                TungMessage::Pong(p) => Message::Pong(p),
                TungMessage::Close(_) => break,
                TungMessage::Frame(_) => continue,
            };
            if cli_tx.send(mapped).await.is_err() {
                break;
            }
        }
    };

    tokio::select! {
        () = c2u => {},
        () = u2c => {},
    }
}
