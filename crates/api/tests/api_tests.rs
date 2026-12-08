#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use sentinel_api::{ApiState, build_guest_only_router, build_router, openapi_spec};
use sentinel_application::AppService;
use sentinel_core::{ActorContext, PermissionScope};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, MockHouseholdProvider};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::{Value, json};
use tempfile::tempdir;
use tower::ServiceExt;

#[tokio::test]
async fn api_auth_scoped_tokens_commands_confirmation_and_openapi_work() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("api.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);
    app.seed_dev_environment().await.unwrap();

    // Issue observe-only token and admin token
    let sys = ActorContext::system("test");
    let obs_tok = app
        .create_access_token(
            &sys,
            "Reader Agent".into(),
            "mcp".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let admin_tok = app
        .create_access_token(
            &sys,
            "Admin CLI".into(),
            "cli".into(),
            vec![PermissionScope::Admin],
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
        true,
    );

    // 1. OpenAPI schema is non-empty and valid
    let spec = openapi_spec();
    assert!(spec.paths.paths.contains_key("/api/v1/resources"));
    assert!(spec.paths.paths.contains_key("/api/v1/commands/execute"));

    // 2. Unauthenticated request is rejected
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
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 3. Observe token can list resources
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/resources")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let resources: Vec<Value> = serde_json::from_slice(&body).unwrap();
    assert_eq!(resources.len(), 6);

    let floodlight = resources
        .iter()
        .find(|r| r["external_id"] == "driveway-floodlight")
        .unwrap();
    let floodlight_id = floodlight["id"].as_str().unwrap();

    let doorbell = resources
        .iter()
        .find(|r| r["external_id"] == "front-door-cam")
        .unwrap();
    let doorbell_id = doorbell["id"].as_str().unwrap();

    // 4. Observe token cannot execute control command
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "command_name": "switch.set_state",
                        "resource_id": floodlight_id,
                        "input": {"on": true}
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 5. Privileged command (camera.set_privacy) triggers confirmation challenge, then succeeds with token
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "command_name": "camera.set_privacy",
                        "resource_id": doorbell_id,
                        "input": {"enabled": true}
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let challenge: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let confirm_tok = challenge["confirmation_token"].as_str().unwrap();

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "command_name": "camera.set_privacy",
                        "resource_id": doorbell_id,
                        "input": {"enabled": true},
                        "confirmation_token": confirm_tok
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 6. Quarantine a resource and verify PolicyEngine blocks control commands + records violation
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/resources/{floodlight_id}/trust"))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"trust_state": "quarantined"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/commands/execute")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "command_name": "switch.set_state",
                        "resource_id": floodlight_id,
                        "input": {"on": true}
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 7. Security posture reflects quarantined resource and recent policy violation
    let resp = router
        .oneshot(
            Request::builder()
                .uri("/api/v1/security/posture")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let posture: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(posture["quarantined_resources"], 1);
    assert!(posture["policy_violations_recent"].as_u64().unwrap() >= 1);
}

#[tokio::test]
async fn roles_non_breaking_impersonation_and_user_profile_work() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("roles.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let reg = IntegrationRegistry::new();
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);
    app.bootstrap_admin("admin", "supersecret123")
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

    // 1. Login as admin and capture session cookie + CSRF token
    let login_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"username": "admin", "password": "supersecret123"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(login_resp.status(), StatusCode::OK);
    let cookie = login_resp
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let login_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(login_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let csrf = login_body["csrf_token"].as_str().unwrap().to_string();
    assert_eq!(login_body["role_id"], "admin");
    assert_eq!(login_body["can_impersonate"], true);

    // 2. Create a custom "Babysitter" role
    let role_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/roles")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "Babysitter",
                        "description": "Lights, climate, and cameras only",
                        "color": "warn",
                        "scopes": ["observe", "control", "security"],
                        "allowed_sections": ["home", "lights", "climate", "cameras"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(role_resp.status(), StatusCode::OK);
    let created_role: Value = serde_json::from_slice(
        &axum::body::to_bytes(role_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let custom_role_id = created_role["id"].as_str().unwrap().to_string();

    // 3. Admin inspects as "viewer" (Observe-only)
    let imp_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/impersonate")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"role_id": "viewer"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(imp_resp.status(), StatusCode::OK);
    let imp_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(imp_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(imp_body["role_id"], "viewer");
    assert_eq!(imp_body["real_role_id"], "admin");
    assert_eq!(imp_body["can_impersonate"], true);
    assert_eq!(imp_body["impersonating_role_id"], "viewer");

    // 4. While inspecting as Viewer, admin-only endpoints REALLY return 403 Forbidden
    let forbidden_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/users")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"username": "blocked", "password": "password123", "role_id": "guest"})
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden_resp.status(), StatusCode::FORBIDDEN);

    // 5. Exit inspection cleanly — admin is NEVER locked out!
    let exit_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/impersonate")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"role_id": null}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(exit_resp.status(), StatusCode::OK);
    let exit_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(exit_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(exit_body["role_id"], "admin");
    assert!(exit_body["impersonating_role_id"].is_null());

    // 6. Change own username, display name, and profile avatar without breaking the session
    let tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let prof_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/auth/profile")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "username": "sandy",
                        "display_name": "Alex",
                        "avatar_data_url": tiny_png
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(prof_resp.status(), StatusCode::OK);
    let prof_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(prof_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(prof_body["username"], "sandy");
    assert_eq!(prof_body["display_name"], "Alex");
    assert_eq!(prof_body["avatar_data_url"], tiny_png);

    // 7. Create a new member assigned to our custom role, then verify deleting assigned role fails
    let create_member = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/users")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "username": "sitter",
                        "password": "password123",
                        "role_id": custom_role_id
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_member.status(), StatusCode::OK);

    let del_in_use = router
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/roles/{custom_role_id}"))
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_in_use.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn guest_portal_sandbox_and_isolated_listener_work() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("guest.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);
    app.seed_dev_environment().await.unwrap();

    let sys = ActorContext::system("test");
    let admin_tok = app
        .create_access_token(
            &sys,
            "Guest Admin".into(),
            "api".into(),
            vec![
                PermissionScope::Observe,
                PermissionScope::Control,
                PermissionScope::Admin,
            ],
            None,
        )
        .await
        .unwrap();

    let resources = app.list_resources(&sys).await.unwrap();
    let floodlight = resources
        .iter()
        .find(|r| r.name == "Driveway Floodlight")
        .unwrap();
    let thermostat = resources
        .iter()
        .find(|r| r.name == "Hallway Thermostat")
        .unwrap();
    let doorbell = resources
        .iter()
        .find(|r| r.name == "Front Entry Doorbell")
        .unwrap();

    let state = ApiState {
        app: app.clone(),
        backup_dir: dir.path().join("backups"),
        demo_mode: false,
    };
    let main_router = build_router(state.clone(), 64, false);
    let guest_router = build_guest_only_router(state, 64);

    // 1. Isolated guest router redirects / -> /guest and returns 404 on admin/auth/mcp/skill routes
    let root_resp = guest_router
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(root_resp.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(
        root_resp
            .headers()
            .get(header::LOCATION)
            .and_then(|v| v.to_str().ok()),
        Some("/guest")
    );

    for blocked_path in [
        "/api/v1/auth/status",
        "/api/v1/resources",
        "/api/v1/admin/guest-portal",
        "/mcp",
        "/skill.md",
    ] {
        let resp = guest_router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(blocked_path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::NOT_FOUND,
            "expected 404 on isolated guest listener for {blocked_path}"
        );
    }

    // 2. Guest Portal is disabled by default
    let resp = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/guest/portal")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body["enabled"], false);
    assert!(body.get("devices").is_none());

    // 3. Admin enables Guest Portal in PIN mode with 2 allowlisted devices
    let put_resp = main_router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/admin/guest-portal")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "enabled": true,
                        "access_mode": "pin",
                        "pin_code": "4321",
                        "title": "Welcome Guests",
                        "subtitle": "Enjoy your stay",
                        "search_enabled": true,
                        "default_search_engine": "searx",
                        "search_engines": [
                            { "id": "searx", "name": "Home Search", "url_template": "http://searxng.local/search?q=%s" }
                        ],
                        "allowed_devices": [
                            {
                                "resource_id": floodlight.id.to_string(),
                                "label": "Guest Patio Light",
                                "room": "Patio",
                                "allow_power": true,
                                "allow_brightness": true,
                                "allow_climate": false
                            },
                            {
                                "resource_id": thermostat.id.to_string(),
                                "label": "Guest Suite Climate",
                                "room": "Guest Suite",
                                "allow_power": false,
                                "allow_brightness": false,
                                "allow_climate": true,
                                "min_temp_f": 66.0,
                                "max_temp_f": 72.0
                            }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_resp.status(), StatusCode::OK);

    // 4. Without PIN: locked, no devices/links/secrets leaked
    let locked_resp = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/guest/portal")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let locked: Value = serde_json::from_slice(
        &axum::body::to_bytes(locked_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(locked["enabled"], true);
    assert_eq!(locked["unlocked"], false);
    assert!(locked.get("devices").is_none());
    assert!(locked.get("pin_code").is_none());
    assert!(locked.get("pass_token").is_none());

    // 5. Wrong PIN returns invalid_credential
    let bad_pin_resp = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/guest/portal")
                .header("X-Guest-Pin", "9999")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let bad_pin: Value = serde_json::from_slice(
        &axum::body::to_bytes(bad_pin_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bad_pin["unlocked"], false);
    assert_eq!(bad_pin["invalid_credential"], true);

    // 6. Correct PIN unlocks and returns ONLY the 2 allowlisted devices (no doorbell/cameras/secrets)
    let ok_resp = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/guest/portal")
                .header("X-Guest-Pin", "4321")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), StatusCode::OK);
    let portal: Value = serde_json::from_slice(
        &axum::body::to_bytes(ok_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(portal["unlocked"], true);
    let devices = portal["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0]["name"], "Guest Patio Light");
    assert_eq!(devices[1]["name"], "Guest Suite Climate");
    assert!(portal.get("pin_code").is_none());
    assert!(portal.get("pass_token").is_none());

    // 7. Allowed command on allowlisted light succeeds
    let cmd_ok = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/command")
                .header("X-Guest-Pin", "4321")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "resource_id": floodlight.id.to_string(),
                        "command_name": "light.set_brightness",
                        "input": { "brightness": 65 }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_ok.status(), StatusCode::OK);

    // 8. Non-allowlisted device (doorbell) is rejected with 403
    let cmd_non_allowlisted = guest_router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/command")
                .header("X-Guest-Pin", "4321")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "resource_id": doorbell.id.to_string(),
                        "command_name": "switch.set_state",
                        "input": { "on": false }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_non_allowlisted.status(), StatusCode::FORBIDDEN);

    // 9. Forbidden command on an allowlisted device is rejected with 403
    let cmd_forbidden = guest_router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/command")
                .header("X-Guest-Pin", "4321")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "resource_id": floodlight.id.to_string(),
                        "command_name": "device.reboot",
                        "input": {}
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_forbidden.status(), StatusCode::FORBIDDEN);

    // 10. Rotate pass endpoint issues a fresh pass token
    let rot_resp = main_router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/guest-portal/rotate-pass")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rot_resp.status(), StatusCode::OK);
    let rot: Value = serde_json::from_slice(
        &axum::body::to_bytes(rot_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(rot["pass_token"].as_str().unwrap().len() >= 16);
}

#[tokio::test]
async fn linked_devices_presence_rename_handoff_and_revoke() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("devices.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let reg = IntegrationRegistry::new();
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);

    app.bootstrap_admin("owner", "StrongPass123!")
        .await
        .unwrap();
    let (raw_session, info) = app.login_admin("owner", "StrongPass123!").await.unwrap();
    let (actor, _) = app.authenticate_session(&raw_session).await.unwrap();

    let (ipad_session, _) = app.login_admin("owner", "StrongPass123!").await.unwrap();
    let ipad_hash = sentinel_application::hash_session_token(&ipad_session);

    // Record live presence for iPhone and iPad on the same account
    app.record_device_presence(
        &actor,
        sentinel_application::DevicePresenceInput {
            connection_id: "conn-iphone".into(),
            device_id: "dev-iphone-001".into(),
            device_name: "iPhone".into(),
            device_kind: "iphone".into(),
            platform: Some("iOS".into()),
            browser: Some("Safari".into()),
            is_pwa: true,
            current_route: "/".into(),
            visibility: "visible".into(),
            kiosk_mode: false,
            user_agent: Some("iPhone".into()),
            client_ip: Some("192.168.1.50".into()),
            session_token_hash: Some(sentinel_application::hash_session_token(&raw_session)),
        },
    )
    .await
    .unwrap();

    app.record_device_presence(
        &actor,
        sentinel_application::DevicePresenceInput {
            connection_id: "conn-ipad".into(),
            device_id: "dev-ipad-002".into(),
            device_name: "iPad".into(),
            device_kind: "ipad".into(),
            platform: Some("iPadOS".into()),
            browser: Some("Safari".into()),
            is_pwa: true,
            current_route: "/security".into(),
            visibility: "visible".into(),
            kiosk_mode: true,
            user_agent: Some("iPad".into()),
            client_ip: Some("192.168.1.51".into()),
            session_token_hash: Some(ipad_hash),
        },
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

    let cookie = format!("sentinel_session={raw_session}");

    // 1. GET /api/v1/auth/devices returns both online devices with live routes
    let list_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/devices")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let devices: Vec<Value> = serde_json::from_slice(
        &axum::body::to_bytes(list_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(devices.len(), 2);
    let ipad = devices.iter().find(|d| d["id"] == "dev-ipad-002").unwrap();
    assert_eq!(ipad["online"], true);
    assert_eq!(ipad["is_pwa"], true);
    assert_eq!(ipad["current_route"], "/security");
    assert_eq!(ipad["kiosk_mode"], true);

    // 2. PATCH /api/v1/auth/devices/{id} renames and mutes alerts
    let patch_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/v1/auth/devices/dev-ipad-002")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "device_name": "Kitchen Wall iPad",
                        "push_muted": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(patch_resp.status(), StatusCode::OK);
    let patched: Value = serde_json::from_slice(
        &axum::body::to_bytes(patch_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(patched["device_name"], "Kitchen Wall iPad");
    assert_eq!(patched["push_muted"], true);

    // Subsequent heartbeat preserves custom nickname
    let again = app
        .record_device_presence(
            &actor,
            sentinel_application::DevicePresenceInput {
                connection_id: "conn-ipad".into(),
                device_id: "dev-ipad-002".into(),
                device_name: "iPad".into(),
                device_kind: "ipad".into(),
                platform: Some("iPadOS".into()),
                browser: Some("Safari".into()),
                is_pwa: true,
                current_route: "/lights".into(),
                visibility: "visible".into(),
                kiosk_mode: false,
                user_agent: None,
                client_ip: None,
                session_token_hash: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(again.device_name, "Kitchen Wall iPad");
    assert!(again.push_muted);

    // 3. POST /api/v1/auth/devices/{id}/command delivers remote handoff live
    let mut cmd_rx = app.runtime().subscribe_device_commands();
    let cmd_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/devices/dev-ipad-002/command")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "action": "navigate",
                        "path": "/climate",
                        "from_device_name": "iPhone"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_resp.status(), StatusCode::OK);
    let cmd_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(cmd_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(cmd_json["delivered_live"], true);
    let dispatched = cmd_rx.try_recv().unwrap();
    assert_eq!(dispatched.target_device_id, "dev-ipad-002");
    assert_eq!(dispatched.action, "navigate");
    assert_eq!(dispatched.payload["path"], "/climate");

    // 4. POST /api/v1/auth/devices/{id}/revoke invalidates iPad session & dispatches revoke
    let revoke_resp = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/devices/dev-ipad-002/revoke")
                .header(header::COOKIE, &cookie)
                .header("X-CSRF-Token", &info.csrf_token)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoke_resp.status(), StatusCode::OK);
    let revoke_cmd = cmd_rx.try_recv().unwrap();
    assert_eq!(revoke_cmd.action, "revoke");
    assert!(app.authenticate_session(&ipad_session).await.is_err());
    // Owner's iPhone session remains completely untouched
    assert!(app.authenticate_session(&raw_session).await.is_ok());
}

#[tokio::test]
async fn access_firewall_enrollment_policies_requests_and_forward_auth() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("firewall.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let reg = IntegrationRegistry::new();
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24);

    app.bootstrap_admin("owner", "StrongPass123!")
        .await
        .unwrap();
    let (admin_session, admin_info) = app.login_admin("owner", "StrongPass123!").await.unwrap();
    let (admin_actor, _) = app.authenticate_session(&admin_session).await.unwrap();

    // Create a family member user
    let family_user = app
        .create_user(
            &admin_actor,
            "guest_family",
            "FamilyPass123!",
            Some("viewer"),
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
    let admin_cookie = format!("sentinel_session={admin_session}");

    // 1. Unauthenticated Nginx forward-auth returns 401
    let unauth_fa = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth_fa.status(), StatusCode::UNAUTHORIZED);

    // 2. Admin creates a 1-tap enrollment invite requiring admin approval
    let enroll_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/enrollments")
                .header(header::COOKIE, &admin_cookie)
                .header("X-CSRF-Token", &admin_info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "label": "Family Phone",
                        "target_user_id": family_user.id.to_string(),
                        "auto_approve": false,
                        "lan_only": true,
                        "invite_hours": 24,
                        "max_uses": 1
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(enroll_resp.status(), StatusCode::CREATED);
    let enrollment: Value = serde_json::from_slice(
        &axum::body::to_bytes(enroll_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let code = enrollment["code"].as_str().unwrap().to_string();

    // 3. Phone redeems enrollment code -> receives session cookie + pending status
    let redeem_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/enroll/redeem")
                .header("X-Forwarded-For", "192.168.1.77")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "code": code,
                        "device_name": "Partner iPhone",
                        "device_kind": "iphone",
                        "platform": "iOS",
                        "browser": "Safari"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(redeem_resp.status(), StatusCode::OK);
    let phone_cookie = redeem_resp
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let redeemed: Value = serde_json::from_slice(
        &axum::body::to_bytes(redeem_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let device_id = redeemed["device_id"].as_str().unwrap().to_string();
    let phone_csrf = redeemed["session"]["csrf_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(redeemed["trust_status"], "pending");

    // 4. While pending approval, Nginx forward-auth denies with 403
    let pending_fa = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .header(header::COOKIE, &phone_cookie)
                .header("X-Forwarded-For", "192.168.1.77")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pending_fa.status(), StatusCode::FORBIDDEN);
    assert!(pending_fa.headers().contains_key("x-sentinel-reason"));

    // 5. Admin approves the device
    let approve_dev = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/auth/devices/{device_id}/trust"))
                .header(header::COOKIE, &admin_cookie)
                .header("X-CSRF-Token", &admin_info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "trust_status": "approved", "lan_only": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(approve_dev.status(), StatusCode::OK);

    // 6. Adding an Allow policy for another device activates allowlist default-deny on jellyfin
    let allowlist_seed = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/policies")
                .header(header::COOKIE, &admin_cookie)
                .header("X-CSRF-Token", &admin_info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "Jellyfin Allowlist (Living Room TV)",
                        "priority": 100,
                        "effect": "allow",
                        "subject_type": "device",
                        "subject_id": "living-room-tv",
                        "target_type": "service",
                        "target_id": "jellyfin",
                        "actions": ["access"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(allowlist_seed.status(), StatusCode::CREATED);

    let no_rule_fa = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .header(header::COOKIE, &phone_cookie)
                .header("X-Forwarded-For", "192.168.1.77")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_rule_fa.status(), StatusCode::FORBIDDEN);

    // 7. Phone submits 1-tap access request for jellyfin
    let req_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/access-requests")
                .header(header::COOKIE, &phone_cookie)
                .header("X-CSRF-Token", &phone_csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "request_type": "service_access",
                        "target_type": "service",
                        "target_id": "jellyfin",
                        "target_label": "Jellyfin",
                        "reason": "Movie night"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(req_resp.status(), StatusCode::CREATED);
    let access_req: Value = serde_json::from_slice(
        &axum::body::to_bytes(req_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let req_id = access_req["id"].as_str().unwrap().to_string();

    // 8. Admin approves the access request & auto-creates a device-scoped Allow rule
    let decide_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/access-requests/{req_id}/decide"))
                .header(header::COOKIE, &admin_cookie)
                .header("X-CSRF-Token", &admin_info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "approve": true,
                        "create_policy": true,
                        "policy_scope": "device"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(decide_resp.status(), StatusCode::OK);

    // 9. From LAN IP: Nginx forward-auth now returns 200 OK with identity headers!
    let ok_fa = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .header(header::COOKIE, &phone_cookie)
                .header("X-Forwarded-For", "192.168.1.77")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_fa.status(), StatusCode::OK);
    assert_eq!(
        ok_fa.headers().get("x-sentinel-user").unwrap(),
        "guest_family"
    );
    assert_eq!(
        ok_fa.headers().get("x-sentinel-device-id").unwrap(),
        device_id.as_str()
    );

    // 10. From public WAN IP: lan_only device flag blocks with 403!
    let wan_fa = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .header(header::COOKIE, &phone_cookie)
                .header("X-Forwarded-For", "198.51.100.42")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wan_fa.status(), StatusCode::FORBIDDEN);

    // 11. Higher-priority Deny rule overrides the Allow rule immediately
    let deny_rule = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/policies")
                .header(header::COOKIE, &admin_cookie)
                .header("X-CSRF-Token", &admin_info.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "Block Jellyfin on Partner iPhone",
                        "priority": 10,
                        "effect": "deny",
                        "subject_type": "device",
                        "subject_id": device_id,
                        "target_type": "service",
                        "target_id": "jellyfin",
                        "actions": ["*"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(deny_rule.status(), StatusCode::CREATED);

    let denied_fa = router
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/forward-auth?service=jellyfin")
                .header(header::COOKIE, &phone_cookie)
                .header("X-Forwarded-For", "192.168.1.77")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied_fa.status(), StatusCode::FORBIDDEN);
}
