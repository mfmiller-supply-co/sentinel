//! Deterministic Mock UniFi Protect NVR implementing the official Integration API v1
//! (HTTP REST + WebSocket events) so development and CI require zero live hardware.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use tokio::sync::{RwLock, broadcast};

use crate::models::{
    ProtectBatteryStatus, ProtectCamera, ProtectCameraFeatures, ProtectChime, ProtectIspSettings,
    ProtectLedSettings, ProtectLight, ProtectLightSettings, ProtectMetricValue, ProtectNvr,
    ProtectSensor, ProtectSensorStats,
};

#[derive(Clone)]
pub struct MockNvrState {
    pub expected_api_key: String,
    pub cameras: Arc<RwLock<Vec<ProtectCamera>>>,
    pub lights: Arc<RwLock<Vec<ProtectLight>>>,
    pub sensors: Arc<RwLock<Vec<ProtectSensor>>>,
    pub chimes: Arc<RwLock<Vec<ProtectChime>>>,
    pub event_tx: broadcast::Sender<Value>,
}

impl MockNvrState {
    #[must_use]
    pub fn with_defaults(api_key: impl Into<String>) -> Self {
        let (event_tx, _) = broadcast::channel(64);
        Self {
            expected_api_key: api_key.into(),
            cameras: Arc::new(RwLock::new(vec![
                ProtectCamera {
                    id: "cam-doorbell-01".into(),
                    name: "Front Porch Doorbell".into(),
                    state: "CONNECTED".into(),
                    model_key: Some("camera".into()),
                    device_type: Some("UVC G4 Doorbell Pro".into()),
                    firmware_version: Some("4.73.88".into()),
                    is_motion_detected: false,
                    last_motion: None,
                    last_ring: None,
                    is_mic_enabled: true,
                    mic_volume: Some(100),
                    video_mode: Some("default".into()),
                    hdr_type: Some("auto".into()),
                    privacy_mode: Some(false),
                    isp_settings: Some(ProtectIspSettings {
                        ir_led_mode: Some("auto".into()),
                        icr_sensitivity: None,
                    }),
                    feature_flags: Some(ProtectCameraFeatures {
                        has_speaker: true,
                        has_chime: true,
                        has_lcd_screen: true,
                        has_package_camera: true,
                        smart_detect_types: vec![
                            "person".into(),
                            "package".into(),
                            "vehicle".into(),
                        ],
                    }),
                    led_settings: Some(ProtectLedSettings { is_enabled: true }),
                    osd_settings: None,
                    lcd_message: None,
                    speaker_settings: None,
                    talkback_settings: None,
                    active_patrol_slot: None,
                    channels: vec![],
                    power_w: Some(10.5),
                    wired_connection_state: None,
                },
                ProtectCamera {
                    id: "cam-backyard-02".into(),
                    name: "Backyard G5 Turret".into(),
                    state: "CONNECTED".into(),
                    model_key: Some("camera".into()),
                    device_type: Some("UVC G5 Turret Ultra".into()),
                    firmware_version: Some("4.73.88".into()),
                    is_motion_detected: false,
                    last_motion: None,
                    last_ring: None,
                    is_mic_enabled: true,
                    mic_volume: Some(85),
                    video_mode: Some("default".into()),
                    hdr_type: Some("auto".into()),
                    privacy_mode: Some(false),
                    isp_settings: Some(ProtectIspSettings {
                        ir_led_mode: Some("auto".into()),
                        icr_sensitivity: None,
                    }),
                    feature_flags: Some(ProtectCameraFeatures {
                        has_speaker: false,
                        has_chime: false,
                        has_lcd_screen: false,
                        has_package_camera: false,
                        smart_detect_types: vec!["person".into(), "animal".into()],
                    }),
                    led_settings: Some(ProtectLedSettings { is_enabled: true }),
                    osd_settings: None,
                    lcd_message: None,
                    speaker_settings: None,
                    talkback_settings: None,
                    active_patrol_slot: None,
                    channels: vec![],
                    power_w: None,
                    wired_connection_state: None,
                },
            ])),
            lights: Arc::new(RwLock::new(vec![ProtectLight {
                id: "light-driveway-01".into(),
                name: "Driveway Floodlight".into(),
                state: "CONNECTED".into(),
                firmware_version: Some("1.14.2".into()),
                is_light_on: false,
                is_pir_motion_detected: false,
                light_device_settings: Some(ProtectLightSettings {
                    led_level: 5,
                    pir_duration: 60_000,
                }),
                power_w: None,
            }])),
            sensors: Arc::new(RwLock::new(vec![ProtectSensor {
                id: "sensor-garage-01".into(),
                name: "Garage Door Sensor".into(),
                state: "CONNECTED".into(),
                firmware_version: Some("1.3.0".into()),
                is_opened: Some(false),
                is_motion_detected: false,
                battery_status: Some(ProtectBatteryStatus {
                    percentage: Some(92),
                    is_low: false,
                }),
                stats: Some(ProtectSensorStats {
                    temperature: Some(ProtectMetricValue { value: Some(18.5) }),
                    humidity: Some(ProtectMetricValue { value: Some(48.0) }),
                    light: Some(ProtectMetricValue { value: Some(120.0) }),
                }),
            }])),
            chimes: Arc::new(RwLock::new(vec![ProtectChime {
                id: "chime-foyer-01".into(),
                name: "Foyer Smart Chime".into(),
                state: "CONNECTED".into(),
                firmware_version: Some("1.6.1".into()),
                volume: 75,
                power_w: None,
            }])),
            event_tx,
        }
    }

    pub fn emit_event(&self, event: Value) {
        let _ = self.event_tx.send(event);
    }
}

pub struct RunningMockNvr {
    pub addr: SocketAddr,
    pub state: MockNvrState,
    handle: tokio::task::JoinHandle<()>,
}

impl RunningMockNvr {
    #[must_use]
    pub fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn stop(self) {
        self.handle.abort();
    }
}

pub async fn start_mock_nvr(api_key: impl Into<String>) -> std::io::Result<RunningMockNvr> {
    let state = MockNvrState::with_defaults(api_key);
    let router = Router::new()
        .route("/proxy/protect/integration/v1/nvr", get(get_nvr))
        .route("/proxy/protect/integration/v1/cameras", get(get_cameras))
        .route(
            "/proxy/protect/integration/v1/cameras/{id}",
            patch(patch_camera),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/snapshot",
            get(get_snapshot),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/package-snapshot",
            get(get_snapshot),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/rtsp",
            post(post_rtsp),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/rtsps-stream",
            post(post_rtsp),
        )
        .route("/proxy/protect/integration/v1/lights", get(get_lights))
        .route(
            "/proxy/protect/integration/v1/lights/{id}",
            patch(patch_light),
        )
        .route("/proxy/protect/integration/v1/sensors", get(get_sensors))
        .route("/proxy/protect/integration/v1/chimes", get(get_chimes))
        .route(
            "/proxy/protect/integration/v1/chimes/{id}",
            patch(patch_chime),
        )
        .route(
            "/proxy/protect/integration/v1/subscribe/events",
            get(ws_events),
        )
        .with_state(state.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(RunningMockNvr {
        addr,
        state,
        handle,
    })
}

fn check_key(headers: &HeaderMap, state: &MockNvrState) -> Result<(), StatusCode> {
    let provided = headers
        .get("X-API-Key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if provided == state.expected_api_key {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn get_nvr(
    headers: HeaderMap,
    State(state): State<MockNvrState>,
) -> Result<Json<ProtectNvr>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(ProtectNvr {
        id: "nvr-mock-01".into(),
        name: "Household UNVR Pro".into(),
        host: Some("127.0.0.1".into()),
        version: Some("5.2.42".into()),
        firmware_version: Some("4.1.11".into()),
        doorbells: None,
        ports: None,
        power_w: None,
    }))
}

async fn get_cameras(
    headers: HeaderMap,
    State(state): State<MockNvrState>,
) -> Result<Json<Vec<ProtectCamera>>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(state.cameras.read().await.clone()))
}

async fn patch_camera(
    headers: HeaderMap,
    Path(id): Path<String>,
    State(state): State<MockNvrState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    check_key(&headers, &state)?;
    let mut cams = state.cameras.write().await;
    if let Some(cam) = cams.iter_mut().find(|c| c.id == id) {
        if let Some(led) = body
            .pointer("/ledSettings/isEnabled")
            .and_then(Value::as_bool)
        {
            cam.led_settings = Some(ProtectLedSettings { is_enabled: led });
        }
        if let Some(hdr) = body.get("hdrType").and_then(Value::as_str) {
            cam.hdr_type = Some(hdr.to_string());
        }
        return Ok(Json(json!({"id": id, "updated": body})));
    }
    Err(StatusCode::NOT_FOUND)
}

async fn get_snapshot(
    headers: HeaderMap,
    Path(_id): Path<String>,
    State(state): State<MockNvrState>,
) -> Result<impl IntoResponse, StatusCode> {
    check_key(&headers, &state)?;
    // Valid JPEG SOI + EOI marker payload
    Ok((
        [(axum::http::header::CONTENT_TYPE, "image/jpeg")],
        vec![0xFFu8, 0xD8, 0xFF, 0xD9],
    ))
}

async fn post_rtsp(
    headers: HeaderMap,
    Path(id): Path<String>,
    State(state): State<MockNvrState>,
) -> Result<Json<Value>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(json!({
        "high": format!("rtsps://127.0.0.1:7441/{id}-high?enableSrtp"),
        "medium": format!("rtsps://127.0.0.1:7441/{id}-medium?enableSrtp"),
        "low": format!("rtsps://127.0.0.1:7441/{id}-low?enableSrtp"),
        "package": format!("rtsps://127.0.0.1:7441/{id}-package?enableSrtp"),
    })))
}

async fn get_lights(
    headers: HeaderMap,
    State(state): State<MockNvrState>,
) -> Result<Json<Vec<ProtectLight>>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(state.lights.read().await.clone()))
}

async fn patch_light(
    headers: HeaderMap,
    Path(id): Path<String>,
    State(state): State<MockNvrState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    check_key(&headers, &state)?;
    let mut lights = state.lights.write().await;
    if let Some(l) = lights.iter_mut().find(|l| l.id == id) {
        if let Some(on) = body.get("isLightOn").and_then(Value::as_bool) {
            l.is_light_on = on;
        }
        return Ok(Json(json!({"id": id, "isLightOn": l.is_light_on})));
    }
    Err(StatusCode::NOT_FOUND)
}

async fn get_sensors(
    headers: HeaderMap,
    State(state): State<MockNvrState>,
) -> Result<Json<Vec<ProtectSensor>>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(state.sensors.read().await.clone()))
}

async fn get_chimes(
    headers: HeaderMap,
    State(state): State<MockNvrState>,
) -> Result<Json<Vec<ProtectChime>>, StatusCode> {
    check_key(&headers, &state)?;
    Ok(Json(state.chimes.read().await.clone()))
}

async fn patch_chime(
    headers: HeaderMap,
    Path(id): Path<String>,
    State(state): State<MockNvrState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    check_key(&headers, &state)?;
    let mut chimes = state.chimes.write().await;
    if let Some(c) = chimes.iter_mut().find(|c| c.id == id) {
        if let Some(vol) = body.get("volume").and_then(Value::as_u64) {
            c.volume = vol as u8;
        }
        return Ok(Json(json!({"id": id, "volume": c.volume})));
    }
    Err(StatusCode::NOT_FOUND)
}

async fn ws_events(
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    State(state): State<MockNvrState>,
) -> Result<impl IntoResponse, StatusCode> {
    check_key(&headers, &state)?;
    Ok(ws.on_upgrade(move |socket| handle_ws(socket, state)))
}

async fn handle_ws(mut socket: WebSocket, state: MockNvrState) {
    let mut rx = state.event_tx.subscribe();
    while let Ok(ev) = rx.recv().await {
        let payload = serde_json::to_string(&ev).unwrap_or_default();
        if socket.send(Message::Text(payload.into())).await.is_err() {
            break;
        }
    }
}
