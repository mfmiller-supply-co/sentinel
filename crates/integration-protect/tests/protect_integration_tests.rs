#![allow(clippy::unwrap_used)]

use std::time::Duration;

use sentinel_core::IntegrationInstanceId;
use sentinel_integration_protect::UniFiProtectProvider;
use sentinel_integration_protect::mock_nvr::start_mock_nvr;
use sentinel_integrations::IntegrationProvider;
use serde_json::json;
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

    let inst_id = IntegrationInstanceId::new();
    let resources = provider.discover_and_sync(inst_id, &cfg).await.unwrap();
    // 1 NVR + 2 cameras + 1 floodlight + 1 sensor + 1 chime = 6
    assert_eq!(resources.len(), 6);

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

    // Snapshot & RTSP stream provisioning
    let snap = provider
        .fetch_snapshot(inst_id, &cfg, "camera:cam-doorbell-01")
        .await
        .unwrap();
    assert_eq!(&snap[0..2], &[0xFF, 0xD8]);

    let stream = provider
        .provision_stream(inst_id, &cfg, "camera:cam-doorbell-01")
        .await
        .unwrap();
    assert!(stream.rtsp_url.contains("cam-doorbell-01"));

    // Real-time WebSocket event subscription
    let (tx, mut rx) = mpsc::channel(8);
    let cancel = CancellationToken::new();
    let cancel_sub = cancel.clone();
    let cfg_sub = cfg.clone();
    let sub_task = tokio::spawn(async move {
        let _ = UniFiProtectProvider::new()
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

    cancel.cancel();
    let _ = sub_task.await;
    nvr.stop();
}
