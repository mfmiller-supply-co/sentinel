#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;
use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

use sentinel_api::{ApiState, build_router};
use sentinel_application::{AppService, default_house_storage_from_data_dir};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{AlderRidgeDemoProvider, IntegrationRegistry};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};

async fn build_demo_router() -> (TempDir, axum::Router) {
    let dir = TempDir::new().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("sentinel.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let stwin_dir = repo_root.join("demo/alder_ridge_demo.stwin");
    let cameras_dir = repo_root.join("demo/cameras");

    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(AlderRidgeDemoProvider::new(Some(cameras_dir))));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24)
        .with_house_storage(default_house_storage_from_data_dir(dir.path()));

    let report = app
        .seed_alder_ridge_demo(Some(&stwin_dir))
        .await
        .expect("demo seed should succeed");
    assert_eq!(report.house_name, "Alder Ridge House");
    assert!(report.stwin_release_id.is_some());
    assert!(report.resources_seeded >= 21);
    assert!(report.house_assets_seeded >= 14);
    assert!(report.circuits_seeded >= 24);
    assert!(report.automations_seeded >= 4);

    let router = build_router(
        ApiState {
            app,
            backup_dir: dir.path().join("backups"),
            demo_mode: true,
        },
        32,
        false,
    );
    (dir, router)
}

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = to_bytes(resp.into_body(), 16 * 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn demo_mode_auto_authenticates_serves_twin_and_blocks_admin_mutations() {
    let (_dir, router) = build_demo_router().await;

    // 1. Zero-login auth status returns demo_mode=true & authenticated=true
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let status = read_json(resp).await;
    assert_eq!(status["demo_mode"], json!(true));
    assert_eq!(status["authenticated"], json!(true));
    assert_eq!(status["setup_required"], json!(false));

    // 2. 3D Digital Twin scene & seasonal events load cleanly with zero cookie
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/twin/scene")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let scene = read_json(resp).await;
    assert_eq!(scene["floors"].as_array().unwrap().len(), 5);
    assert_eq!(scene["rooms"].as_array().unwrap().len(), 17);
    assert_eq!(scene["equipment"].as_array().unwrap().len(), 70);

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/twin/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let events = read_json(resp).await;
    assert_eq!(events["events"].as_array().unwrap().len(), 4);

    // 3. Simulated camera still returns a real JPEG (> 10 KB)
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/resources")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let resources = read_json(resp).await;
    let list = resources.as_array().unwrap();
    let cam = list
        .iter()
        .find(|r| r["external_id"] == "cam.doorbell")
        .expect("demo doorbell camera seeded");
    let cam_id = cam["id"].as_str().unwrap();

    let snap_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/resources/{cam_id}/snapshot"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(snap_resp.status(), StatusCode::OK);
    let snap_bytes = to_bytes(snap_resp.into_body(), 16 * 1024 * 1024)
        .await
        .unwrap();
    assert!(
        snap_bytes.len() > 10_000,
        "expected real Alder Ridge JPEG still"
    );
    assert_eq!(&snap_bytes[0..2], &[0xFF, 0xD8]);

    // 4. Interactive light command succeeds in sandbox
    let light = list
        .iter()
        .find(|r| r["external_id"] == "light.kitchen_island_pendants")
        .expect("demo kitchen pendant light seeded");
    let light_id = light["id"].as_str().unwrap();
    let cmd_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "resource_id": light_id,
                        "command_name": "light.set_brightness",
                        "input": { "brightness": 42 }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_resp.status(), StatusCode::OK);

    // 4b. Regression: demo thermostat & EV charger carry canonical ClimateControl / VehicleControl
    // capabilities so strict AppService::execute_command validation succeeds (not CapabilityMissing).
    let thermostat = list
        .iter()
        .find(|r| r["external_id"] == "climate.main_heat_pump")
        .expect("demo thermostat seeded");
    let thermostat_id = thermostat["id"].as_str().unwrap();

    for (cmd_name, payload) in [
        (
            "climate.set_target_temperature",
            json!({ "target_temp_f": 71 }),
        ),
        (
            "climate.set_comfort_mode",
            json!({ "comfort_mode": "sleep" }),
        ),
    ] {
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/commands/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "resource_id": thermostat_id,
                            "command_name": cmd_name,
                            "input": payload
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let body = read_json(resp).await;
        assert_eq!(
            status,
            StatusCode::OK,
            "{cmd_name} on demo thermostat failed: {body}"
        );
    }

    let ev_charger = list
        .iter()
        .find(|r| r["external_id"] == "ev.wall_connector")
        .expect("demo EV wall connector seeded");
    let ev_id = ev_charger["id"].as_str().unwrap();
    let ev_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "resource_id": ev_id,
                        "command_name": "vehicle.set_charge_limit",
                        "input": { "percent": 80 }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let ev_status = ev_resp.status();
    let ev_body = read_json(ev_resp).await;
    assert_eq!(
        ev_status,
        StatusCode::OK,
        "vehicle.set_charge_limit on demo EV charger failed: {ev_body}"
    );

    // 5. Unsafe administrative / external mutations are strictly blocked (403)
    for (method, uri) in [
        ("POST", "/api/v1/integrations"),
        ("POST", "/api/v1/users"),
        ("POST", "/api/v1/tokens"),
        ("POST", "/api/v1/system/backup"),
        ("POST", "/api/v1/system/update/apply"),
        ("POST", "/api/v1/telemetry/ingest"),
    ] {
        let blocked = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            blocked.status(),
            StatusCode::FORBIDDEN,
            "{method} {uri} must be blocked in demo mode"
        );
        let body = read_json(blocked).await;
        assert_eq!(body["code"], json!("demo_mode_restricted"));
    }
}
