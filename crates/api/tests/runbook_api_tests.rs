#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use sentinel_api::{ApiState, build_guest_only_router, build_router};
use sentinel_application::AppService;
use sentinel_core::{ActorContext, PermissionScope};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, MockHouseholdProvider};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::{Value, json};
use tempfile::tempdir;
use tower::ServiceExt;

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(resp.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn runbook_api_crud_uploads_auth_confinement_and_guest_isolation() {
    let dir = tempdir().unwrap();
    let runbook_root = dir.path().join("runbook");
    std::fs::create_dir_all(runbook_root.join("#recycle")).unwrap();
    std::fs::create_dir_all(runbook_root.join("@eaDir")).unwrap();
    std::fs::write(
        runbook_root.join("README.md"),
        "---\ntitle: Home Runbook\nslug: home\ncategory: Overview\norder: 0\nupdated: 2026-12-20\ntags: [overview]\n---\n\n# Home Runbook\n\nWelcome to the infrastructure wiki.\n",
    )
    .unwrap();
    std::fs::write(
        runbook_root.join("01-network.md"),
        "---\ntitle: Network & VLANs\nslug: network-vlans\ncategory: Networking\norder: 1\nupdated: 2026-12-21\ntags: [unifi, vlan]\n---\n\n# Network & VLANs\n\n## Core Switch\n\nSee [Home](./README.md).\n",
    )
    .unwrap();

    let db = Database::open(&DatabaseConfig::file(dir.path().join("api.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24).with_runbook_dir(runbook_root.clone());
    app.seed_dev_environment().await.unwrap();

    let sys = ActorContext::system("test");
    let obs_tok = app
        .create_access_token(
            &sys,
            "Runbook Reader".into(),
            "mcp".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let admin_tok = app
        .create_access_token(
            &sys,
            "Runbook Admin".into(),
            "mcp".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();

    let state = ApiState {
        app: app.clone(),
        backup_dir: dir.path().join("backups"),
        demo_mode: false,
    };
    let router = build_router(state.clone(), 64, false);
    let guest_router = build_guest_only_router(state, 64);

    // 1. Unauthenticated request is rejected
    let unauth = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/runbook/pages")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Guest Portal router must NOT expose /api/runbook/*
    let guest_req = guest_router
        .oneshot(
            Request::builder()
                .uri("/api/runbook/pages")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_ne!(guest_req.status(), StatusCode::OK);

    // 3. List pages with observe token -> home pinned first, system folders ignored
    let list_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/runbook/pages")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_json = read_json(list_resp).await;
    assert_eq!(list_json["available"], true);
    assert_eq!(list_json["total"], 2);
    assert_eq!(list_json["pages"][0]["slug"], "home");
    assert_eq!(list_json["pages"][1]["slug"], "network-vlans");

    // 4. Observe token cannot create/edit pages
    let forbidden_create = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/runbook/pages")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "title": "Blocked",
                        "body": "# Blocked"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden_create.status(), StatusCode::FORBIDDEN);

    // 5. Admin creates a new page and updates it cleanly
    let created_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/runbook/pages")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "slug": "backups-test",
                        "title": "Backups Test",
                        "category": "Storage",
                        "order": 3,
                        "tags": ["nas", "backup"],
                        "body": "# Backups\n\n## Nightly Schedule\n\nRuns at 03:00."
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created_resp.status(), StatusCode::OK);
    let created = read_json(created_resp).await;
    assert_eq!(created["slug"], "backups-test");
    assert_eq!(created["filename"], "03-backups-test.md");
    assert_eq!(created["headings"][1]["id"], "nightly-schedule");

    // 6. Multipart asset upload + authenticated download with nosniff
    let boundary = "----SentinelTestBoundary7MA4YWxkTrZu0gW";
    let png_stub: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"rack-diagram.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(png_stub);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let up_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/runbook/upload")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(up_resp.status(), StatusCode::OK);
    let up_json = read_json(up_resp).await;
    let asset_url = up_json["uploaded"][0]["url"].as_str().unwrap().to_string();
    assert!(asset_url.starts_with("/api/runbook/assets/rack-diagram"));

    let asset_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(&asset_url)
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(asset_resp.status(), StatusCode::OK);
    assert_eq!(
        asset_resp.headers().get(header::CONTENT_TYPE).unwrap(),
        "image/png"
    );
    assert_eq!(
        asset_resp
            .headers()
            .get(header::X_CONTENT_TYPE_OPTIONS)
            .unwrap(),
        "nosniff"
    );

    // 7. Refuse deleting home/README.md without force=true
    let del_home = router
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/runbook/pages/home")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_home.status(), StatusCode::BAD_REQUEST);

    // 8. Delete created test page cleanly
    let del_test = router
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/runbook/pages/backups-test")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_test.status(), StatusCode::OK);
}
