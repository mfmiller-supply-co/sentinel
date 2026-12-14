#![allow(clippy::unwrap_used)]

use std::time::Duration;

use axum::Router;
use axum::extract::Query;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use chrono::{Duration as ChronoDuration, Utc};
use sentinel_core::{CapabilityKind, IntegrationInstanceId, metrics};
use sentinel_integration_protect::UniFiProtectProvider;
use sentinel_integration_protect::media::extract_jpeg_frame_from_mp4;
use sentinel_integration_protect::mock_nvr::start_mock_nvr;
use sentinel_integrations::IntegrationProvider;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn protect_provider_discovers_controls_streams_and_receives_ws_events() {
    let nvr = start_mock_nvr("test-protect-key-123").await.unwrap();
    let cfg = json!({
        "host": nvr.base_url(),
        "api_key": "test-protect-key-123",
        "accept_invalid_certs": true
    });

    let provider = UniFiProtectProvider::new();
    provider.validate_config(&cfg).unwrap();

    // Descriptor exposes schema-driven UI metadata & setup flows
    let desc = provider.descriptor();
    assert_eq!(desc.ui_schema["category"], "network_security");
    assert_eq!(desc.ui_schema["supports_test_connection"], true);
    assert!(desc.ui_schema["fields"].is_array());
    assert!(!desc.setup_flows.is_empty());

    let (tel_tx, mut tel_rx) = mpsc::channel(32);
    provider.attach_telemetry_sink(tel_tx);

    let inst_id = IntegrationInstanceId::new();
    let resources = provider.discover_and_sync(inst_id, &cfg).await.unwrap();
    // 1 NVR + 2 cameras + 1 floodlight + 1 sensor + 1 chime = 6
    assert_eq!(resources.len(), 6);

    let doorbell = resources
        .iter()
        .find(|r| r.external_id == "camera:cam-doorbell-01")
        .unwrap();
    assert!(
        doorbell
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens)
    );
    assert_eq!(doorbell.state["power_w"], 10.5);
    assert_eq!(
        doorbell.metadata.get("lenses").unwrap(),
        &json!([
            { "id": "main", "label": "Main Camera", "default": true },
            { "id": "package", "label": "Package Camera", "default": false }
        ])
    );

    let backyard = resources
        .iter()
        .find(|r| r.external_id == "camera:cam-backyard-02")
        .unwrap();
    assert!(
        !backyard
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens)
    );

    // Collect telemetry samples emitted during discovery (power_w, poe_power_w, sensor metrics)
    let mut discovery_metrics = Vec::new();
    while let Ok(sample) = tel_rx.try_recv() {
        discovery_metrics.push(sample);
    }
    assert!(
        discovery_metrics
            .iter()
            .any(|s| s.metric == metrics::POWER_W && s.value.as_f64() == Some(10.5))
    );
    assert!(
        discovery_metrics
            .iter()
            .any(|s| s.metric == metrics::POE_POWER_W && s.value.as_f64() == Some(10.5))
    );
    // 18.5°C -> 65.3°F
    assert!(
        discovery_metrics
            .iter()
            .any(|s| s.metric == metrics::TEMP_F && s.value.as_f64() == Some(65.3))
    );

    // Execute command on floodlight
    let res = provider
        .execute_command(
            inst_id,
            &cfg,
            "light:light-driveway-01",
            "switch.set_state",
            &json!({"on": true}),
        )
        .await
        .unwrap();
    assert!(res.confirmed);
    assert_eq!(res.state_patch.unwrap()["on"], true);

    // Snapshot & RTSP stream provisioning via CameraMediaProvider
    let media = provider.as_media_provider().unwrap();

    let snap = media
        .fetch_snapshot(inst_id, &cfg, "camera:cam-doorbell-01", "main")
        .await
        .unwrap();
    assert_eq!(&snap[0..2], &[0xFF, 0xD8]);

    let pkg_snap = media
        .fetch_snapshot(inst_id, &cfg, "camera:cam-doorbell-01", "package")
        .await
        .unwrap();
    assert_eq!(&pkg_snap[0..2], &[0xFF, 0xD8]);

    assert!(
        media
            .fetch_snapshot(inst_id, &cfg, "camera:cam-doorbell-01", "thermal")
            .await
            .is_err()
    );

    let stream = media
        .provision_stream(inst_id, &cfg, "camera:cam-doorbell-01", "main", "high")
        .await
        .unwrap();
    assert_eq!(stream.lens_id, "main");
    assert!(
        stream
            .source
            .rtsp_url()
            .unwrap()
            .contains("cam-doorbell-01")
    );

    let pkg_stream = media
        .provision_stream(inst_id, &cfg, "camera:cam-doorbell-01", "package", "high")
        .await
        .unwrap();
    assert_eq!(pkg_stream.lens_id, "package");
    assert!(pkg_stream.source.rtsp_url().unwrap().contains("package"));

    assert!(
        media
            .provision_stream(inst_id, &cfg, "camera:cam-doorbell-01", "unknown", "high")
            .await
            .is_err()
    );

    // Real-time WebSocket event subscription + structured DetectionKind & TelemetrySample
    let (tx, mut rx) = mpsc::channel(8);
    let (ws_tel_tx, mut ws_tel_rx) = mpsc::channel(8);
    let cancel = CancellationToken::new();
    let cancel_sub = cancel.clone();
    let cfg_sub = cfg.clone();
    let sub_provider = UniFiProtectProvider::new();
    sub_provider.attach_telemetry_sink(ws_tel_tx);
    let sub_task = tokio::spawn(async move {
        let _ = sub_provider
            .subscribe_events(inst_id, &cfg_sub, tx, cancel_sub)
            .await;
    });

    tokio::time::sleep(Duration::from_millis(80)).await;
    nvr.state.emit_event(json!({
        "type": "add",
        "item": {
            "type": "ring",
            "device": "cam-doorbell-01",
            "timestamp": 1700000000000i64
        }
    }));

    let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ev.event_type, "doorbell.ring");
    assert_eq!(
        ev.external_resource_id.as_deref(),
        Some("camera:cam-doorbell-01")
    );
    assert_eq!(ev.payload["detection_kind"], "ring");
    assert_eq!(ev.payload["detection_kinds"], json!(["ring"]));

    let tel_ring = tokio::time::timeout(Duration::from_secs(2), ws_tel_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tel_ring.metric, metrics::CAMERA_DETECTION_COUNT);
    assert_eq!(
        tel_ring.tags.get("detection_kind").map(String::as_str),
        Some("ring")
    );

    nvr.state.emit_event(json!({
        "type": "add",
        "item": {
            "id": "smart-ev-01",
            "type": "smartDetectZone",
            "device": "cam-doorbell-01",
            "smartDetectTypes": ["person", "package"],
            "start": 1700000005000i64
        }
    }));

    let smart_ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(smart_ev.event_type, "smart.detected");
    assert_eq!(smart_ev.payload["detection_kind"], "package");
    assert_eq!(
        smart_ev.payload["detection_kinds"],
        json!(["person", "package"])
    );

    let tel_smart = tokio::time::timeout(Duration::from_secs(2), ws_tel_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tel_smart.metric, metrics::CAMERA_DETECTION_COUNT);
    assert_eq!(
        tel_smart.tags.get("detection_kind").map(String::as_str),
        Some("package")
    );

    cancel.cancel();
    let _ = sub_task.await;
    nvr.stop();
}

#[tokio::test]
async fn protect_fetch_snapshot_at_falls_back_to_mp4_ffmpeg_extraction() {
    // Build a tiny deterministic 1-second synthetic MP4 in memory via ffmpeg
    let tmp_mp4 = std::env::temp_dir().join(format!("protect-test-{}.mp4", uuid::Uuid::new_v4()));
    let status = tokio::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=320x240:d=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "faststart",
            "-y",
        ])
        .arg(&tmp_mp4)
        .status()
        .await
        .unwrap();
    assert!(status.success(), "ffmpeg failed to synthesize test MP4");
    let mp4_bytes = tokio::fs::read(&tmp_mp4).await.unwrap();
    let _ = tokio::fs::remove_file(&tmp_mp4).await;

    // Direct helper check
    let extracted = extract_jpeg_frame_from_mp4(&mp4_bytes, 0.5).await.unwrap();
    assert_eq!(&extracted[0..2], &[0xFF, 0xD8]);

    // End-to-end provider fetch_snapshot_at fallback check against local-session mock
    let mp4_for_route = mp4_bytes.clone();
    let router = Router::new()
        .route(
            "/api/auth/login",
            post(|| async { axum::Json(json!({"ok": true})) }),
        )
        .route(
            "/proxy/protect/api/cameras/{id}/snapshot",
            get(|Query(_q): Query<Value>| async {
                // Return non-image error payload to force MP4+FFmpeg fallback
                (StatusCode::NOT_FOUND, "no native snapshot").into_response()
            }),
        )
        .route(
            "/proxy/protect/api/video/export",
            get(move || {
                let bytes = mp4_for_route.clone();
                async move { ([(axum::http::header::CONTENT_TYPE, "video/mp4")], bytes) }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let cfg = json!({
        "host": format!("http://{addr}"),
        "username": "localadmin",
        "password": "localpassword",
        "accept_invalid_certs": true
    });
    let provider = UniFiProtectProvider::new();
    let media = provider.as_media_provider().unwrap();
    let inst_id = IntegrationInstanceId::new();
    let historical_ts = Utc::now() - ChronoDuration::seconds(120);

    let jpeg = media
        .fetch_snapshot_at(inst_id, &cfg, "camera:cam-01", "main", historical_ts)
        .await
        .unwrap();
    assert_eq!(&jpeg[0..2], &[0xFF, 0xD8]);

    handle.abort();
}

#[tokio::test]
async fn protect_sensor_celsius_to_fahrenheit_telemetry_is_accurate() {
    let nvr = start_mock_nvr("test-protect-temp-key").await.unwrap();
    {
        let mut sensors = nvr.state.sensors.write().await;
        if let Some(sensor) = sensors.first_mut()
            && let Some(stats) = sensor.stats.as_mut()
            && let Some(temp) = stats.temperature.as_mut()
        {
            temp.value = Some(20.0);
        }
    }

    let cfg = json!({
        "host": nvr.base_url(),
        "api_key": "test-protect-temp-key",
        "accept_invalid_certs": true
    });
    let provider = UniFiProtectProvider::new();
    let (tel_tx, mut tel_rx) = mpsc::channel(16);
    provider.attach_telemetry_sink(tel_tx);

    let inst_id = IntegrationInstanceId::new();
    let _ = provider.discover_and_sync(inst_id, &cfg).await.unwrap();

    let mut samples = Vec::new();
    while let Ok(sample) = tel_rx.try_recv() {
        samples.push(sample);
    }

    let temp_sample = samples
        .iter()
        .find(|s| s.metric == metrics::TEMP_F)
        .unwrap();
    assert_eq!(temp_sample.value.as_f64(), Some(68.0));

    nvr.stop();
}
