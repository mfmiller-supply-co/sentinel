use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, Query};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use chrono::{Duration as ChronoDuration, Utc};
use sentinel_core::{CapabilityKind, IntegrationInstanceId, MetricValue, StreamSource, metrics};
use sentinel_integration_protect::UniFiProtectProvider;
use sentinel_integration_protect::mock_nvr::start_mock_nvr;
use sentinel_integration_protect::models::{
    ProtectCamera, ProtectCameraChannel, ProtectCameraFeatures, ProtectWiredConnectionState,
};
use sentinel_integrations::{
    AlderRidgeDemoProvider, EcobeeProvider, IntegrationError, IntegrationProvider, LifxProvider,
    MockHouseholdProvider, RtspCamerasProvider,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn as_media_provider_returns_some_for_camera_providers_and_none_for_non_media() {
    let protect = UniFiProtectProvider::new();
    assert!(protect.as_media_provider().is_some());

    let rtsp = RtspCamerasProvider::new();
    assert!(rtsp.as_media_provider().is_some());

    let demo = AlderRidgeDemoProvider::default();
    assert!(demo.as_media_provider().is_some());

    let mock = MockHouseholdProvider::default();
    assert!(mock.as_media_provider().is_some());

    let lifx = LifxProvider::new();
    assert!(lifx.as_media_provider().is_none());

    let ecobee = EcobeeProvider::new();
    assert!(ecobee.as_media_provider().is_none());
}

#[tokio::test]
async fn fetch_snapshot_and_provision_stream_route_main_vs_package_and_reject_unknown_lens() {
    let main_hits = Arc::new(AtomicUsize::new(0));
    let pkg_hits = Arc::new(AtomicUsize::new(0));
    let main_hits_route = main_hits.clone();
    let pkg_hits_route = pkg_hits.clone();

    let main_jpeg = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x01, 0xFF, 0xD9];
    let pkg_jpeg = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x02, 0xFF, 0xD9];
    let main_jpeg_route = main_jpeg.clone();
    let pkg_jpeg_route = pkg_jpeg.clone();

    let router = Router::new()
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/snapshot",
            get(move |headers: HeaderMap, Path(_id): Path<String>| {
                let hits = main_hits_route.clone();
                let bytes = main_jpeg_route.clone();
                async move {
                    if headers.get("X-API-Key").and_then(|v| v.to_str().ok())
                        != Some("lens-routing-key")
                    {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    hits.fetch_add(1, Ordering::SeqCst);
                    ([(axum::http::header::CONTENT_TYPE, "image/jpeg")], bytes).into_response()
                }
            }),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/package-snapshot",
            get(move |headers: HeaderMap, Path(_id): Path<String>| {
                let hits = pkg_hits_route.clone();
                let bytes = pkg_jpeg_route.clone();
                async move {
                    if headers.get("X-API-Key").and_then(|v| v.to_str().ok())
                        != Some("lens-routing-key")
                    {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    hits.fetch_add(1, Ordering::SeqCst);
                    ([(axum::http::header::CONTENT_TYPE, "image/jpeg")], bytes).into_response()
                }
            }),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/rtsp",
            post(|Path(id): Path<String>| async move {
                axum::Json(json!({
                    "high": format!("rtsps://127.0.0.1:7441/{id}-high?enableSrtp"),
                    "medium": format!("rtsps://127.0.0.1:7441/{id}-medium?enableSrtp"),
                    "low": format!("rtsps://127.0.0.1:7441/{id}-low?enableSrtp"),
                }))
            }),
        )
        .route(
            "/proxy/protect/integration/v1/cameras/{id}/rtsps-stream",
            post(|Path(id): Path<String>| async move {
                axum::Json(json!({
                    "package": format!("rtsps://127.0.0.1:7441/{id}-package?enableSrtp"),
                }))
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|e| panic!("bind mock server: {e}"));
    let addr = listener
        .local_addr()
        .unwrap_or_else(|e| panic!("local addr: {e}"));
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let cfg = json!({
        "host": format!("http://{addr}"),
        "api_key": "lens-routing-key",
        "accept_invalid_certs": true
    });
    let provider = UniFiProtectProvider::new();
    let media = provider
        .as_media_provider()
        .unwrap_or_else(|| panic!("expected Some(CameraMediaProvider)"));
    let inst_id = IntegrationInstanceId::new();

    // Main lens snapshot routes to /snapshot
    let fetched_main = media
        .fetch_snapshot(inst_id, &cfg, "camera:cam-entry-01", "main")
        .await
        .unwrap_or_else(|e| panic!("main snapshot failed: {e}"));
    assert_eq!(fetched_main, main_jpeg);
    assert_eq!(main_hits.load(Ordering::SeqCst), 1);
    assert_eq!(pkg_hits.load(Ordering::SeqCst), 0);

    // Package lens snapshot routes to /package-snapshot
    let fetched_pkg = media
        .fetch_snapshot(inst_id, &cfg, "camera:cam-entry-01", "package")
        .await
        .unwrap_or_else(|e| panic!("package snapshot failed: {e}"));
    assert_eq!(fetched_pkg, pkg_jpeg);
    assert_eq!(main_hits.load(Ordering::SeqCst), 1);
    assert_eq!(pkg_hits.load(Ordering::SeqCst), 1);

    // Unknown lens_id returns an error
    let rear_snap = media
        .fetch_snapshot(inst_id, &cfg, "camera:cam-entry-01", "rear")
        .await;
    assert!(
        matches!(rear_snap, Err(IntegrationError::UnsupportedCommand(_))),
        "expected UnsupportedCommand for unknown lens 'rear', got: {rear_snap:?}"
    );

    // Main lens stream provisioning returns StreamSource::Rtsp with main lens_id
    let main_stream = media
        .provision_stream(inst_id, &cfg, "camera:cam-entry-01", "main", "high")
        .await
        .unwrap_or_else(|e| panic!("main stream failed: {e}"));
    assert_eq!(main_stream.lens_id, "main");
    assert!(matches!(main_stream.source, StreamSource::Rtsp { .. }));
    assert_eq!(
        main_stream.source.rtsp_url(),
        Some("rtsps://127.0.0.1:7441/cam-entry-01-high?enableSrtp")
    );

    // Package lens stream provisioning returns StreamSource::Rtsp with package lens_id
    let pkg_stream = media
        .provision_stream(inst_id, &cfg, "camera:cam-entry-01", "package", "high")
        .await
        .unwrap_or_else(|e| panic!("package stream failed: {e}"));
    assert_eq!(pkg_stream.lens_id, "package");
    assert!(matches!(pkg_stream.source, StreamSource::Rtsp { .. }));
    assert_eq!(
        pkg_stream.source.rtsp_url(),
        Some("rtsps://127.0.0.1:7441/cam-entry-01-package?enableSrtp")
    );

    // Unknown lens_id on provision_stream returns an error
    let rear_stream = media
        .provision_stream(inst_id, &cfg, "camera:cam-entry-01", "rear", "high")
        .await;
    assert!(
        matches!(rear_stream, Err(IntegrationError::UnsupportedCommand(_))),
        "expected UnsupportedCommand for unknown lens 'rear', got: {rear_stream:?}"
    );

    handle.abort();
}

#[tokio::test]
async fn multi_lens_detection_uses_hardware_channel_metadata_not_camera_name_sniffing() {
    let nvr = start_mock_nvr("multilens-key")
        .await
        .unwrap_or_else(|e| panic!("start mock nvr: {e}"));

    {
        let mut cams = nvr.state.cameras.write().await;
        cams.clear();

        // 1) Camera NOT named "Doorbell Pro" at all, but has featureFlags.hasPackageCamera = true
        cams.push(ProtectCamera {
            id: "cam-front-entry".into(),
            name: "Front Entry Cam".into(),
            state: "CONNECTED".into(),
            model_key: Some("camera".into()),
            device_type: Some("UVC AI Theta".into()),
            firmware_version: Some("4.73.88".into()),
            is_motion_detected: false,
            last_motion: None,
            last_ring: None,
            is_mic_enabled: true,
            mic_volume: Some(90),
            video_mode: Some("default".into()),
            hdr_type: Some("auto".into()),
            privacy_mode: Some(false),
            isp_settings: None,
            feature_flags: Some(ProtectCameraFeatures {
                has_speaker: false,
                has_chime: false,
                has_lcd_screen: false,
                has_package_camera: true,
                smart_detect_types: vec!["person".into(), "package".into()],
            }),
            led_settings: None,
            osd_settings: None,
            lcd_message: None,
            speaker_settings: None,
            talkback_settings: None,
            active_patrol_slot: None,
            channels: vec![],
            power_w: Some(7.2),
            wired_connection_state: None,
        });

        // 2) Camera named "Doorbell Pro" (with matching device_type too) WITHOUT package camera metadata
        cams.push(ProtectCamera {
            id: "cam-fake-doorbell-pro".into(),
            name: "Doorbell Pro".into(),
            state: "CONNECTED".into(),
            model_key: Some("camera".into()),
            device_type: Some("UVC G4 Doorbell Pro".into()),
            firmware_version: Some("4.73.88".into()),
            is_motion_detected: false,
            last_motion: None,
            last_ring: None,
            is_mic_enabled: true,
            mic_volume: Some(80),
            video_mode: Some("default".into()),
            hdr_type: Some("auto".into()),
            privacy_mode: Some(false),
            isp_settings: None,
            feature_flags: Some(ProtectCameraFeatures {
                has_speaker: true,
                has_chime: true,
                has_lcd_screen: true,
                has_package_camera: false,
                smart_detect_types: vec!["person".into()],
            }),
            led_settings: None,
            osd_settings: None,
            lcd_message: None,
            speaker_settings: None,
            talkback_settings: None,
            active_patrol_slot: None,
            channels: vec![ProtectCameraChannel {
                id: 0,
                name: "High".into(),
                enabled: true,
                is_rtsp_enabled: true,
                rtsp_alias: Some("main-alias".into()),
                width: 1920,
                height: 1080,
                fps: 24,
            }],
            power_w: None,
            wired_connection_state: None,
        });

        // 3) Camera whose package lens is advertised via channel metadata (channel id 3 / package)
        cams.push(ProtectCamera {
            id: "cam-loading-dock".into(),
            name: "Loading Dock Cam".into(),
            state: "CONNECTED".into(),
            model_key: Some("camera".into()),
            device_type: Some("UVC Multi Sensor".into()),
            firmware_version: Some("4.73.88".into()),
            is_motion_detected: false,
            last_motion: None,
            last_ring: None,
            is_mic_enabled: false,
            mic_volume: None,
            video_mode: Some("default".into()),
            hdr_type: Some("auto".into()),
            privacy_mode: Some(false),
            isp_settings: None,
            feature_flags: Some(ProtectCameraFeatures {
                has_speaker: false,
                has_chime: false,
                has_lcd_screen: false,
                has_package_camera: false,
                smart_detect_types: vec!["package".into()],
            }),
            led_settings: None,
            osd_settings: None,
            lcd_message: None,
            speaker_settings: None,
            talkback_settings: None,
            active_patrol_slot: None,
            channels: vec![
                ProtectCameraChannel {
                    id: 0,
                    name: "High".into(),
                    enabled: true,
                    is_rtsp_enabled: true,
                    rtsp_alias: Some("dock-main".into()),
                    width: 1920,
                    height: 1080,
                    fps: 24,
                },
                ProtectCameraChannel {
                    id: 3,
                    name: "Package".into(),
                    enabled: true,
                    is_rtsp_enabled: true,
                    rtsp_alias: Some("dock-pkg".into()),
                    width: 1600,
                    height: 1200,
                    fps: 20,
                },
            ],
            power_w: None,
            wired_connection_state: Some(ProtectWiredConnectionState {
                poe_power: Some(9.4),
            }),
        });
    }

    let cfg = json!({
        "host": nvr.base_url(),
        "api_key": "multilens-key",
        "accept_invalid_certs": true
    });
    let provider = UniFiProtectProvider::new();
    let resources = provider
        .discover_and_sync(IntegrationInstanceId::new(), &cfg)
        .await
        .unwrap_or_else(|e| panic!("discover_and_sync failed: {e}"));

    let front_entry = resources
        .iter()
        .find(|r| r.external_id == "camera:cam-front-entry")
        .unwrap_or_else(|| panic!("missing camera:cam-front-entry"));
    assert_eq!(front_entry.name, "Front Entry Cam");
    assert!(
        front_entry
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens),
        "camera with hasPackageCamera=true must receive CapabilityKind::MultiLens regardless of name"
    );
    assert_eq!(front_entry.state["has_package_camera"], true);
    assert_eq!(
        front_entry.metadata.get("has_package_camera"),
        Some(&json!(true))
    );
    assert_eq!(
        front_entry.metadata.get("lenses"),
        Some(&json!([
            { "id": "main", "label": "Main Camera", "default": true },
            { "id": "package", "label": "Package Camera", "default": false }
        ]))
    );

    let single_lens_named_doorbell_pro = resources
        .iter()
        .find(|r| r.external_id == "camera:cam-fake-doorbell-pro")
        .unwrap_or_else(|| panic!("missing camera:cam-fake-doorbell-pro"));
    assert_eq!(single_lens_named_doorbell_pro.name, "Doorbell Pro");
    assert!(
        !single_lens_named_doorbell_pro
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens),
        "single-lens camera named 'Doorbell Pro' without package metadata must NOT get MultiLens"
    );
    assert_eq!(
        single_lens_named_doorbell_pro.state["has_package_camera"],
        false
    );
    assert!(
        !single_lens_named_doorbell_pro
            .metadata
            .contains_key("lenses"),
        "single-lens camera must not expose multi-lens metadata"
    );

    let loading_dock = resources
        .iter()
        .find(|r| r.external_id == "camera:cam-loading-dock")
        .unwrap_or_else(|| panic!("missing camera:cam-loading-dock"));
    assert!(
        loading_dock
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens),
        "camera with package channel metadata must receive CapabilityKind::MultiLens"
    );
    assert!(loading_dock.metadata.contains_key("lenses"));
    assert_eq!(loading_dock.state["power_w"], 9.4);

    nvr.stop();
}

#[tokio::test]
async fn structured_detection_kind_and_telemetry_sink_samples_emitted() {
    let nvr = start_mock_nvr("telemetry-key")
        .await
        .unwrap_or_else(|e| panic!("start mock nvr: {e}"));
    let cfg = json!({
        "host": nvr.base_url(),
        "api_key": "telemetry-key",
        "accept_invalid_certs": true
    });

    let inst_id = IntegrationInstanceId::new();
    let provider = UniFiProtectProvider::new();
    let (tel_tx, mut tel_rx) = mpsc::channel(64);
    provider.attach_telemetry_sink(tel_tx);

    // 1) Discovery emits power_w / poe_power_w TelemetrySamples
    let _resources = provider
        .discover_and_sync(inst_id, &cfg)
        .await
        .unwrap_or_else(|e| panic!("discover_and_sync failed: {e}"));

    let mut discovery_samples = Vec::new();
    while let Ok(sample) = tel_rx.try_recv() {
        discovery_samples.push(sample);
    }

    let power_sample = discovery_samples
        .iter()
        .find(|s| s.metric == metrics::POWER_W)
        .unwrap_or_else(|| panic!("expected power_w telemetry sample during discovery"));
    assert_eq!(power_sample.provider_key, "unifi_protect");
    assert_eq!(power_sample.value, MetricValue::Number(10.5));
    assert_eq!(power_sample.unit.as_deref(), Some("W"));
    assert_eq!(
        power_sample.integration_instance_id,
        Some(inst_id.as_uuid())
    );
    assert_eq!(
        power_sample.tags.get("external_id").map(String::as_str),
        Some("camera:cam-doorbell-01")
    );

    // 2) Live WS subscription emits structured detection_kind / detection_kinds + CAMERA_DETECTION_COUNT
    let (ev_tx, mut ev_rx) = mpsc::channel(16);
    let cancel = CancellationToken::new();
    let cancel_sub = cancel.clone();
    let cfg_sub = cfg.clone();
    let provider_sub = provider.clone();
    let sub_handle = tokio::spawn(async move {
        let _ = provider_sub
            .subscribe_events(inst_id, &cfg_sub, ev_tx, cancel_sub)
            .await;
    });

    tokio::time::sleep(Duration::from_millis(80)).await;

    // Motion event
    nvr.state.emit_event(json!({
        "type": "add",
        "item": {
            "type": "motion",
            "device": "cam-backyard-02",
            "start": 1700000010000i64
        }
    }));
    let motion_ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("motion event timeout: {e}"))
        .unwrap_or_else(|| panic!("motion event channel closed"));
    assert_eq!(motion_ev.event_type, "motion.detected");
    assert_eq!(motion_ev.payload["detection_kind"], "motion");
    assert_eq!(motion_ev.payload["detection_kinds"], json!(["motion"]));
    assert_eq!(
        motion_ev
            .state_patch
            .as_ref()
            .and_then(|p| p.get("detection_kind")),
        Some(&json!("motion"))
    );

    let motion_tel = tokio::time::timeout(Duration::from_secs(2), tel_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("motion telemetry timeout: {e}"))
        .unwrap_or_else(|| panic!("motion telemetry channel closed"));
    assert_eq!(motion_tel.metric, metrics::CAMERA_DETECTION_COUNT);
    assert_eq!(motion_tel.value, MetricValue::Number(1.0));
    assert_eq!(
        motion_tel.tags.get("detection_kind").map(String::as_str),
        Some("motion")
    );
    assert_eq!(
        motion_tel.tags.get("external_id").map(String::as_str),
        Some("camera:cam-backyard-02")
    );

    // Multi-tag smart detection (person + vehicle)
    nvr.state.emit_event(json!({
        "type": "add",
        "item": {
            "id": "smart-zone-42",
            "type": "smartDetectZone",
            "device": "cam-doorbell-01",
            "smartDetectTypes": ["vehicle", "person"],
            "start": 1700000020000i64
        }
    }));
    let smart_ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("smart event timeout: {e}"))
        .unwrap_or_else(|| panic!("smart event channel closed"));
    assert_eq!(smart_ev.event_type, "smart.detected");
    assert_eq!(smart_ev.payload["detection_kind"], "person");
    assert_eq!(
        smart_ev.payload["detection_kinds"],
        json!(["vehicle", "person"])
    );

    let smart_tel = tokio::time::timeout(Duration::from_secs(2), tel_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("smart telemetry timeout: {e}"))
        .unwrap_or_else(|| panic!("smart telemetry channel closed"));
    assert_eq!(smart_tel.metric, metrics::CAMERA_DETECTION_COUNT);
    assert_eq!(
        smart_tel.tags.get("detection_kind").map(String::as_str),
        Some("person")
    );

    // Protect audio alarm smart detection (alrmSmoke -> smoke)
    nvr.state.emit_event(json!({
        "type": "add",
        "item": {
            "id": "smart-audio-09",
            "type": "smartAudioDetect",
            "device": "cam-doorbell-01",
            "smartDetectTypes": ["alrmSmoke"],
            "start": 1700000030000i64
        }
    }));
    let smoke_ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("smoke event timeout: {e}"))
        .unwrap_or_else(|| panic!("smoke event channel closed"));
    assert_eq!(smoke_ev.payload["detection_kind"], "smoke");
    assert_eq!(smoke_ev.payload["detection_kinds"], json!(["smoke"]));

    let smoke_tel = tokio::time::timeout(Duration::from_secs(2), tel_rx.recv())
        .await
        .unwrap_or_else(|e| panic!("smoke telemetry timeout: {e}"))
        .unwrap_or_else(|| panic!("smoke telemetry channel closed"));
    assert_eq!(smoke_tel.metric, metrics::CAMERA_DETECTION_COUNT);
    assert_eq!(
        smoke_tel.tags.get("detection_kind").map(String::as_str),
        Some("smoke")
    );

    cancel.cancel();
    let _ = sub_handle.await;
    nvr.stop();
}

async fn synthesize_test_mp4_if_ffmpeg_available() -> Option<Vec<u8>> {
    let check = tokio::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .await
        .ok()?;
    if !check.status.success() {
        return None;
    }

    let tmp_mp4 =
        std::env::temp_dir().join(format!("media-lane-test-{}.mp4", uuid::Uuid::new_v4()));
    let status = tokio::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=green:s=160x120:d=2",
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
        .ok()?;

    if !status.success() {
        let _ = tokio::fs::remove_file(&tmp_mp4).await;
        return None;
    }
    let bytes = tokio::fs::read(&tmp_mp4).await.ok();
    let _ = tokio::fs::remove_file(&tmp_mp4).await;
    bytes
}

#[tokio::test]
async fn fetch_snapshot_at_falls_back_to_clip_export_and_ffmpeg_or_errors_cleanly() {
    let maybe_mp4 = synthesize_test_mp4_if_ffmpeg_available().await;
    let export_calls = Arc::new(AtomicUsize::new(0));
    let export_calls_route = export_calls.clone();
    let mp4_payload = maybe_mp4
        .clone()
        .unwrap_or_else(|| b"not-a-real-mp4-when-ffmpeg-absent".to_vec());

    let router = Router::new()
        .route(
            "/api/auth/login",
            post(|| async { axum::Json(json!({ "ok": true })) }),
        )
        .route(
            "/proxy/protect/api/cameras/{id}/snapshot",
            get(|| async {
                // Non-image 200 payload forces historical MP4 fallback path
                (
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    r#"{"error":"not available"}"#,
                )
            }),
        )
        .route(
            "/proxy/protect/api/cameras/{id}/package-snapshot",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/plain")],
                    "not an image",
                )
            }),
        )
        .route(
            "/proxy/protect/api/video/export",
            get(move |Query(_q): Query<Value>| {
                let calls = export_calls_route.clone();
                let bytes = mp4_payload.clone();
                async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    ([(axum::http::header::CONTENT_TYPE, "video/mp4")], bytes)
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|e| panic!("bind mock server: {e}"));
    let addr = listener
        .local_addr()
        .unwrap_or_else(|e| panic!("local addr: {e}"));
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
    let media = provider
        .as_media_provider()
        .unwrap_or_else(|| panic!("expected Some(CameraMediaProvider)"));
    let inst_id = IntegrationInstanceId::new();
    let historical_ts = Utc::now() - ChronoDuration::seconds(90);

    let result = media
        .fetch_snapshot_at(inst_id, &cfg, "camera:cam-01", "main", historical_ts)
        .await;

    // Fallback must always invoke video/export when native snapshot returns non-image
    assert_eq!(export_calls.load(Ordering::SeqCst), 1);

    if maybe_mp4.is_some() {
        let jpeg = result.unwrap_or_else(|e| panic!("expected JPEG from FFmpeg fallback: {e}"));
        assert!(jpeg.len() > 2);
        assert_eq!(&jpeg[0..2], &[0xFF, 0xD8]);
    } else {
        assert!(
            matches!(result, Err(IntegrationError::Upstream(_))),
            "expected clean Upstream IntegrationError when ffmpeg is absent, got: {result:?}"
        );
    }

    // Package lens non-image response must return a clean IntegrationError without panicking
    let pkg_err = media
        .fetch_snapshot_at(inst_id, &cfg, "camera:cam-01", "package", historical_ts)
        .await;
    assert!(
        matches!(pkg_err, Err(IntegrationError::Upstream(_))),
        "expected clean Upstream error for non-image package historical snapshot, got: {pkg_err:?}"
    );

    // Unknown lens on fetch_snapshot_at returns UnsupportedCommand cleanly
    let unknown_err = media
        .fetch_snapshot_at(inst_id, &cfg, "camera:cam-01", "rear", historical_ts)
        .await;
    assert!(
        matches!(unknown_err, Err(IntegrationError::UnsupportedCommand(_))),
        "expected UnsupportedCommand for unknown lens 'rear', got: {unknown_err:?}"
    );

    handle.abort();
}

#[tokio::test]
async fn fetch_snapshot_at_returns_clean_error_when_native_404_and_clip_export_fails() {
    let router = Router::new()
        .route(
            "/api/auth/login",
            post(|| async { axum::Json(json!({ "ok": true })) }),
        )
        .route(
            "/proxy/protect/api/cameras/{id}/snapshot",
            get(|| async { (StatusCode::NOT_FOUND, "missing snapshot") }),
        )
        .route(
            "/proxy/protect/api/video/export",
            get(|| async { (StatusCode::BAD_GATEWAY, "export failed") }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|e| panic!("bind mock server: {e}"));
    let addr = listener
        .local_addr()
        .unwrap_or_else(|e| panic!("local addr: {e}"));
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
    let media = provider
        .as_media_provider()
        .unwrap_or_else(|| panic!("expected Some(CameraMediaProvider)"));

    let res = media
        .fetch_snapshot_at(
            IntegrationInstanceId::new(),
            &cfg,
            "camera:cam-01",
            "main",
            Utc::now() - ChronoDuration::seconds(60),
        )
        .await;
    assert!(
        matches!(res, Err(IntegrationError::Upstream(_))),
        "expected clean Upstream error when both snapshot-at and export fail, got: {res:?}"
    );

    handle.abort();
}
