#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;
use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use chrono::{Duration, Utc};
use sentinel_api::{ApiState, build_router, openapi_spec};
use sentinel_application::AppService;
use sentinel_core::{ActorContext, NormalizedLanClient, PermissionScope};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{
    AlderRidgeDemoProvider, IntegrationRegistry, MqttBridgeProvider, WeatherProvider,
    register_builtin_providers,
};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use tower::ServiceExt;
use uuid::Uuid;

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = to_bytes(resp.into_body(), 16 * 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

struct TestHarness {
    _dir: TempDir,
    app: AppService,
    router: axum::Router,
    admin_token: String,
    observe_token: String,
}

async fn build_test_harness(include_demo: bool) -> TestHarness {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("api_bus.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    register_builtin_providers(&mut reg, include_demo);
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);
    if include_demo {
        app.seed_dev_environment().await.unwrap();
    }
    app.hydrate_live_state().await.unwrap();

    let sys = ActorContext::system("test");
    let obs_tok = app
        .create_access_token(
            &sys,
            "Telemetry Reader".into(),
            "mcp".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let admin_tok = app
        .create_access_token(
            &sys,
            "Telemetry Admin".into(),
            "cli".into(),
            vec![
                PermissionScope::Observe,
                PermissionScope::Control,
                PermissionScope::Security,
                PermissionScope::Admin,
            ],
            None,
        )
        .await
        .unwrap();

    let router = build_router(
        ApiState {
            app: app.clone(),
            backup_dir: dir.path().join("backups"),
            demo_mode: false,
        },
        64,
        false,
    );

    TestHarness {
        _dir: dir,
        app,
        router,
        admin_token: admin_tok.plaintext_token,
        observe_token: obs_tok.plaintext_token,
    }
}

async fn build_demo_harness() -> (TempDir, axum::Router) {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("demo_bus.sqlite"))).unwrap();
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
    let app = AppService::new(store, Arc::new(reg), hk, 24);
    app.seed_alder_ridge_demo(Some(&stwin_dir)).await.unwrap();
    app.hydrate_live_state().await.unwrap();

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

#[tokio::test]
async fn telemetry_ingest_and_series_roundtrip_validation_and_demo_guard() {
    let h = build_test_harness(true).await;

    // 1. OpenAPI spec includes the new Telemetry & Introspection endpoints
    let spec = openapi_spec();
    assert!(spec.paths.paths.contains_key("/api/v1/telemetry/ingest"));
    assert!(spec.paths.paths.contains_key("/api/v1/telemetry/series"));
    assert!(spec.paths.paths.contains_key("/api/v1/system/architecture"));
    assert!(spec.paths.paths.contains_key("/api/v1/network/clients"));

    // 2. Unauthenticated and observe-only requests cannot ingest telemetry
    let unauth = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "samples": [] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let obs_forbidden = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "samples": [{
                            "metric": "power_w",
                            "value": 42.0
                        }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(obs_forbidden.status(), StatusCode::FORBIDDEN);

    // 3. Valid batch ingest canonicalizes "watts" -> "power_w" and persists samples
    let now = Utc::now();
    let t1 = (now - Duration::minutes(10)).to_rfc3339();
    let t2 = (now - Duration::minutes(5)).to_rfc3339();
    let t3 = (now - Duration::minutes(2)).to_rfc3339();

    let ingest_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "samples": [
                            {
                                "ts": t1,
                                "provider_key": "smart_outlets",
                                "metric": "power_w",
                                "value": 120.5,
                                "unit": "W",
                                "tags": { "room": "Office" }
                            },
                            {
                                "ts": t2,
                                "provider_key": "mqtt_bridge",
                                "metric": "watts",
                                "value": 80.5,
                                "unit": "W",
                                "tags": { "room": "Kitchen" }
                            },
                            {
                                "ts": t3,
                                "provider_key": "weather",
                                "metric": "outdoor_temp_f",
                                "value": 54.2,
                                "unit": "F"
                            }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ingest_resp.status(), StatusCode::OK);
    let ingest_json = read_json(ingest_resp).await;
    assert_eq!(ingest_json["accepted"], 3);
    let sample_ids = ingest_json["sample_ids"].as_array().unwrap();
    assert_eq!(sample_ids.len(), 3);
    assert!(sample_ids.iter().all(|id| !id.as_str().unwrap().is_empty()));

    // 4. GET /api/v1/telemetry/series returns time-bucketed points cleanly (and canonicalizes metric query)
    let bucket_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/telemetry/series?metric=watts&resolution=raw&bucket_minutes=60")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bucket_resp.status(), StatusCode::OK);
    let bucket_json = read_json(bucket_resp).await;
    assert_eq!(bucket_json["metric"], "power_w");
    assert_eq!(bucket_json["resolution"], "raw");
    assert_eq!(bucket_json["unit"], "W");
    let points = bucket_json["points"].as_array().unwrap();
    assert!(!points.is_empty());
    let total_samples: i64 = points
        .iter()
        .map(|p| p["sample_count"].as_i64().unwrap())
        .sum();
    assert_eq!(total_samples, 2);
    let min_val = points
        .iter()
        .filter_map(|p| p["min_num"].as_f64())
        .fold(f64::INFINITY, f64::min);
    let max_val = points
        .iter()
        .filter_map(|p| p["max_num"].as_f64())
        .fold(f64::NEG_INFINITY, f64::max);
    assert!((min_val - 80.5).abs() < 0.01);
    assert!((max_val - 120.5).abs() < 0.01);

    // Outdoor temp raw query
    let temp_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/telemetry/series?metric=outdoor_temp_f&resolution=raw")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(temp_resp.status(), StatusCode::OK);
    let temp_json = read_json(temp_resp).await;
    assert_eq!(temp_json["metric"], "outdoor_temp_f");
    let temp_points = temp_json["points"].as_array().unwrap();
    assert_eq!(temp_points.len(), 1);
    assert!((temp_points[0]["value_num"].as_f64().unwrap() - 54.2).abs() < 0.01);

    // 5. Invalid metric (empty / whitespace) or non-finite numeric / invalid JSON returns 4xx
    let empty_metric = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "samples": [{ "metric": "   ", "value": 10.0 }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        empty_metric.status().is_client_error(),
        "empty metric must return 4xx, got {}",
        empty_metric.status()
    );

    for bad_json in [
        r#"{"samples":[{"metric":"power_w","value":NaN}]}"#,
        r#"{"samples":[{"metric":"power_w","value":Infinity}]}"#,
        r#"{"samples":[{"metric":"power_w","value":null}]}"#,
    ] {
        let bad_resp = h
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/telemetry/ingest")
                    .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_json))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            bad_resp.status().is_client_error(),
            "non-finite/invalid payload {bad_json} must return 4xx, got {}",
            bad_resp.status()
        );
    }

    // Series query validation errors -> 4xx
    let missing_metric_query = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/telemetry/series")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_metric_query.status(), StatusCode::BAD_REQUEST);

    let bad_bucket_query = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/telemetry/series?metric=power_w&bucket_minutes=0")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_bucket_query.status(), StatusCode::BAD_REQUEST);

    // 6. Demo mode blocks POST /api/v1/telemetry/ingest (403 demo_mode_restricted), allows GET /series
    let (_demo_dir, demo_router) = build_demo_harness().await;
    let demo_blocked = demo_router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "samples": [{ "metric": "power_w", "value": 55.0 }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(demo_blocked.status(), StatusCode::FORBIDDEN);
    let blocked_body = read_json(demo_blocked).await;
    assert_eq!(blocked_body["code"], json!("demo_mode_restricted"));

    let demo_series = demo_router
        .oneshot(
            Request::builder()
                .uri("/api/v1/telemetry/series?metric=power_w")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(demo_series.status(), StatusCode::OK);
}

#[tokio::test]
async fn system_architecture_introspection_live_telemetry_and_no_secret_leaks() {
    let h = build_test_harness(true).await;

    // Seed an integration with sensitive credentials to verify secrets are never exposed
    let secret_password = "SUPER_SECRET_PASSWORD_999";
    let secret_api_key = "SECRET_API_KEY_XYZ_123";
    let secret_token = "BEARER_PRIVATE_TOKEN_ABC";
    let sys = ActorContext::system("test-arch");
    let _created = h
        .app
        .create_integration(
            &sys,
            "mqtt_bridge".to_string(),
            "Lab MQTT Broker".to_string(),
            true,
            json!({
                "host": "127.0.0.1",
                "port": 1883,
                "username": "sentinel",
                "password": secret_password,
                "api_key": secret_api_key,
                "token": secret_token
            }),
        )
        .await
        .unwrap();

    // 1. Query architecture before ingesting telemetry
    let pre_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/system/architecture")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pre_resp.status(), StatusCode::OK);
    let pre_arch = read_json(pre_resp).await;

    // Verify auto-introspected providers include core registered providers
    let providers = pre_arch["providers"].as_array().unwrap();
    let provider_keys: Vec<&str> = providers
        .iter()
        .filter_map(|p| p["provider_key"].as_str())
        .collect();
    for expected in ["weather", "mqtt_bridge", "unifi_network", "rtsp_cameras"] {
        assert!(
            provider_keys.contains(&expected),
            "missing registered provider '{expected}' in {provider_keys:?}"
        );
    }

    // Verify all 4 bus lanes exist
    let lanes = pre_arch["lanes"].as_array().unwrap();
    let lane_ids: Vec<&str> = lanes.iter().filter_map(|l| l["lane_id"].as_str()).collect();
    assert_eq!(lane_ids, vec!["state", "command", "telemetry", "media"]);

    let cmd_lane = lanes.iter().find(|l| l["lane_id"] == "command").unwrap();
    assert!(cmd_lane["schema_validated_commands"].as_u64().unwrap() > 0);

    let media_lane = lanes.iter().find(|l| l["lane_id"] == "media").unwrap();
    let media_providers: Vec<&str> = media_lane["media_providers"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(media_providers.contains(&"rtsp_cameras"));

    // Verify all 8 consumers exist
    let consumers = pre_arch["consumers"].as_array().unwrap();
    let consumer_ids: Vec<&str> = consumers
        .iter()
        .filter_map(|c| c["consumer_id"].as_str())
        .collect();
    for expected_consumer in [
        "http_api",
        "websocket",
        "homekit",
        "automation",
        "mcp",
        "ai_agent",
        "stats_rollups",
        "dashboard",
    ] {
        assert!(
            consumer_ids.contains(&expected_consumer),
            "missing consumer '{expected_consumer}'"
        );
    }

    // 2. Ingest telemetry and verify architecture introspection updates live
    let ingest_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/telemetry/ingest")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "samples": [
                            {
                                "provider_key": "mqtt_bridge",
                                "metric": "watts",
                                "value": 215.0,
                                "unit": "W"
                            },
                            {
                                "provider_key": "weather",
                                "metric": "outdoor_temp_f",
                                "value": 61.5,
                                "unit": "F"
                            }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ingest_resp.status(), StatusCode::OK);

    let post_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/system/architecture")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(post_resp.status(), StatusCode::OK);
    let post_arch = read_json(post_resp).await;

    let post_lanes = post_arch["lanes"].as_array().unwrap();
    let telemetry_lane = post_lanes
        .iter()
        .find(|l| l["lane_id"] == "telemetry")
        .unwrap();
    assert_eq!(telemetry_lane["status"], "flowing");
    assert!(telemetry_lane["throughput_per_min"].as_u64().unwrap() >= 2);
    assert!(telemetry_lane["total_count"].as_u64().unwrap() >= 2);

    let active_metrics = telemetry_lane["active_metrics"].as_array().unwrap();
    let power_metric = active_metrics
        .iter()
        .find(|m| m["metric"] == "power_w")
        .expect("power_w active metric present");
    assert!(power_metric["sample_count"].as_u64().unwrap() >= 1);
    assert!(power_metric["rate_per_min"].as_u64().unwrap() >= 1);
    assert_eq!(power_metric["latest_value"]["kind"], "number");
    assert!((power_metric["latest_value"]["value"].as_f64().unwrap() - 215.0).abs() < 0.01);

    let outdoor_metric = active_metrics
        .iter()
        .find(|m| m["metric"] == "outdoor_temp_f")
        .expect("outdoor_temp_f active metric present");
    assert!(outdoor_metric["sample_count"].as_u64().unwrap() >= 1);

    let post_providers = post_arch["providers"].as_array().unwrap();
    let weather_node = post_providers
        .iter()
        .find(|p| p["provider_key"] == "weather")
        .unwrap();
    assert!(weather_node["telemetry_samples_last_min"].as_u64().unwrap() >= 1);

    // 3. Verify zero secrets or encrypted config strings leak in the architecture response
    let raw_arch_text = serde_json::to_string(&post_arch).unwrap();
    assert!(!raw_arch_text.contains(secret_password));
    assert!(!raw_arch_text.contains(secret_api_key));
    assert!(!raw_arch_text.contains(secret_token));
    assert!(!raw_arch_text.contains("config_encrypted"));

    // 4. Verify providers list is truly auto-introspected from the registry (not hardcoded)
    let min_dir = tempdir().unwrap();
    let min_db = Database::open(&DatabaseConfig::file(min_dir.path().join("min.sqlite"))).unwrap();
    let min_store = Store::new(min_db, SecretBox::new(MasterKey::generate()));
    let mut min_reg = IntegrationRegistry::new();
    min_reg.register(Arc::new(WeatherProvider::new()));
    min_reg.register(Arc::new(MqttBridgeProvider::new()));
    let min_hk = HomeKitBridge::new(min_store.clone(), false, "ffmpeg");
    let min_app = AppService::new(min_store, Arc::new(min_reg), min_hk, 24);
    let min_obs = min_app
        .create_access_token(
            &ActorContext::system("min"),
            "Min Reader".into(),
            "api".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let min_router = build_router(
        ApiState {
            app: min_app,
            backup_dir: min_dir.path().join("backups"),
            demo_mode: false,
        },
        32,
        false,
    );
    let min_resp = min_router
        .oneshot(
            Request::builder()
                .uri("/api/v1/system/architecture")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", min_obs.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(min_resp.status(), StatusCode::OK);
    let min_arch = read_json(min_resp).await;
    let min_keys: Vec<&str> = min_arch["providers"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["provider_key"].as_str())
        .collect();
    assert_eq!(min_keys.len(), 2);
    assert!(min_keys.contains(&"weather"));
    assert!(min_keys.contains(&"mqtt_bridge"));
}

#[tokio::test]
async fn network_clients_endpoint_returns_normalized_lan_clients() {
    let h = build_test_harness(false).await;

    // Unauthenticated rejected
    let unauth = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/network/clients")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let now = Utc::now();
    let instance_id = Uuid::new_v4();
    h.app.runtime().update_lan_clients(
        instance_id,
        vec![
            NormalizedLanClient {
                mac: "AA:BB:CC:DD:EE:01".to_string(),
                ip: Some("192.168.10.25".to_string()),
                hostname: Some("office-workstation".to_string()),
                vendor: Some("Apple".to_string()),
                ssid: None,
                vlan_id: Some(10),
                vlan_name: Some("Trusted".to_string()),
                rssi_dbm: None,
                wired: true,
                ap_or_switch_id: Some("switch-rack-1".to_string()),
                last_seen: now,
                source_provider: "unifi_network".to_string(),
            },
            NormalizedLanClient {
                mac: "aa:bb:cc:dd:ee:02".to_string(),
                ip: Some("192.168.30.44".to_string()),
                hostname: Some("kitchen-bulb".to_string()),
                vendor: Some("LIFX".to_string()),
                ssid: Some("IoT-WiFi".to_string()),
                vlan_id: Some(30),
                vlan_name: Some("IoT".to_string()),
                rssi_dbm: Some(-58),
                wired: false,
                ap_or_switch_id: Some("ap-kitchen".to_string()),
                last_seen: now,
                source_provider: "unifi_network".to_string(),
            },
        ],
    );

    let resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/network/clients")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = read_json(resp).await;
    assert!(body["updated_at"].as_str().is_some());

    let clients = body["clients"].as_array().unwrap();
    assert_eq!(clients.len(), 2);

    let wired_client = clients
        .iter()
        .find(|c| c["hostname"] == "office-workstation")
        .unwrap();
    assert_eq!(wired_client["mac"], "AA:BB:CC:DD:EE:01");
    assert_eq!(wired_client["ip"], "192.168.10.25");
    assert_eq!(wired_client["vlan_id"], 10);
    assert_eq!(wired_client["wired"], true);
    assert_eq!(wired_client["source_provider"], "unifi_network");

    let wifi_client = clients
        .iter()
        .find(|c| c["hostname"] == "kitchen-bulb")
        .unwrap();
    assert_eq!(wifi_client["ssid"], "IoT-WiFi");
    assert_eq!(wifi_client["rssi_dbm"], -58);
    assert_eq!(wifi_client["wired"], false);
}

#[tokio::test]
async fn route_compatibility_and_removed_provision_wifi_route() {
    let h = build_test_harness(true).await;

    // 1. Removed unused route POST /api/v1/integrations/lifx/provision-wifi returns 404/405
    let removed = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/integrations/lifx/provision-wifi")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        matches!(
            removed.status(),
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
        ),
        "removed /integrations/lifx/provision-wifi must return 404/405, got {}",
        removed.status()
    );

    // 2. Integration descriptors return ui_schema & setup_flows, and /integrations stays secret-free
    let desc_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/integrations/descriptors")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(desc_resp.status(), StatusCode::OK);
    let descriptors = read_json(desc_resp).await;
    let desc_list = descriptors.as_array().unwrap();
    assert!(!desc_list.is_empty());
    for d in desc_list {
        assert!(
            d.get("ui_schema").is_some_and(Value::is_object),
            "descriptor {} missing ui_schema object",
            d["provider_key"]
        );
        assert!(
            d.get("setup_flows").is_some_and(Value::is_array),
            "descriptor {} missing setup_flows array",
            d["provider_key"]
        );
    }
    let lifx_desc = desc_list
        .iter()
        .find(|d| d["provider_key"] == "lifx")
        .unwrap();
    assert!(
        !lifx_desc["setup_flows"].as_array().unwrap().is_empty(),
        "lifx descriptor should declare setup_flows"
    );

    let secret_val = "HUE_SECRET_KEY_TEST_999";
    let sys = ActorContext::system("test-compat");
    h.app
        .create_integration(
            &sys,
            "philips_hue".into(),
            "Hue Bridge".into(),
            true,
            json!({ "host": "192.168.1.50", "api_key": secret_val }),
        )
        .await
        .unwrap();
    let list_int_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/integrations")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_int_resp.status(), StatusCode::OK);
    let list_int_raw = serde_json::to_string(&read_json(list_int_resp).await).unwrap();
    assert!(!list_int_raw.contains(secret_val));

    // 3. Active /api/v1/stats/telemetry-series route remains wired and preserves response DTO shape
    let stats_resp = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/stats/telemetry-series?hours=24")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stats_resp.status(), StatusCode::OK);
    let stats_json = read_json(stats_resp).await;
    assert_eq!(stats_json["hours"], 24);
    assert!(stats_json["thermostats"].is_array());
    assert!(stats_json["active_bands"].is_array());
    assert!(stats_json["wan"].is_object());

    // 4. Active /api/v1/weather/* routes remain wired & backward-compatible
    let station_ingest = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/weather/station/ingest")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "station_name": "Test Backyard PWS",
                        "temp_f": 57.3,
                        "humidity_pct": 62.0,
                        "pressure_hpa": 1015.2,
                        "wind_speed_mph": 4.8
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(station_ingest.status(), StatusCode::OK);
    let ingest_body = read_json(station_ingest).await;
    assert_eq!(ingest_body["ok"], true);
    assert_eq!(ingest_body["station_name"], "Test Backyard PWS");

    let station_clear = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/weather/station")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(station_clear.status(), StatusCode::OK);
    assert_eq!(read_json(station_clear).await["cleared"], true);

    // Forecast route is wired (validates out-of-range coordinates with 400 instead of 404)
    let forecast_validation = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/weather/forecast?lat=999&lon=0")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.observe_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forecast_validation.status(), StatusCode::BAD_REQUEST);

    // 5. Active /api/v1/guest/unifi-authorize route remains wired
    let guest_disabled = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/unifi-authorize")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "mac": "aa:bb:cc:dd:ee:ff" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(guest_disabled.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        read_json(guest_disabled).await["code"],
        json!("guest_portal_disabled")
    );

    // Enable Guest Portal in PIN mode and confirm unifi-authorize reaches gateway lookup cleanly
    let enable_portal = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/admin/guest-portal")
                .header(header::AUTHORIZATION, format!("Bearer {}", h.admin_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "enabled": true,
                        "access_mode": "pin",
                        "pin_code": "4321"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(enable_portal.status(), StatusCode::OK);

    let guest_auth_no_gw = h
        .router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/unifi-authorize")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "mac": "aa:bb:cc:dd:ee:ff",
                        "pin": "4321"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(guest_auth_no_gw.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        read_json(guest_auth_no_gw).await["code"],
        json!("unifi_gateway_not_found")
    );
}
