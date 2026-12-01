#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use sentinel_api::{ApiState, build_router, openapi_spec};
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
