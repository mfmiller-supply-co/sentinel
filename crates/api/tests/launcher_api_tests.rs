#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use sentinel_api::{ApiState, build_router};
use sentinel_application::AppService;
use sentinel_core::{ActorContext, PermissionScope};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, MockHouseholdProvider};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::{Value, json};
use tempfile::tempdir;
use tower::ServiceExt;

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(resp.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn launcher_workspaces_apps_themes_assets_bookmarks_and_portability_work() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::file(dir.path().join("launcher.sqlite"))).unwrap();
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
            "Launcher Admin".into(),
            "test".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();
    let auth = format!("Bearer {}", admin_tok.plaintext_token);

    let router = build_router(
        ApiState {
            app: app.clone(),
            backup_dir: dir.path().join("backups"),
            demo_mode: false,
        },
        64,
        true,
    );

    // 1. Default appearance returns Gruvbox Dark Medium
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/preferences/appearance")
                .header(header::AUTHORIZATION, &auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let appearance = read_json(resp).await;
    assert_eq!(appearance["theme_id"], "gruvbox-dark-medium");

    // 2. Default workspace is auto-seeded and enforces optimistic concurrency revisions
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/workspaces")
                .header(header::AUTHORIZATION, &auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let workspaces = read_json(resp).await;
    let first = workspaces.as_array().unwrap().first().unwrap().clone();
    assert_eq!(first["is_default"], true);
    let orig_rev = first["revision"].as_i64().unwrap();

    // Update with matching expected_revision succeeds and bumps revision
    let mut updated_ws = first.clone();
    updated_ws["name"] = json!("Personal Home");
    updated_ws["expected_revision"] = json!(orig_rev);
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/workspaces")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(updated_ws.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let saved_ws = read_json(resp).await;
    assert_eq!(saved_ws["revision"].as_i64().unwrap(), orig_rev + 1);

    // Stale expected_revision triggers 409 Conflict
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/workspaces")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(updated_ws.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);

    // 3. SVG upload sanitizes malicious scripts & caches locally with sandbox CSP
    let dirty_svg = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="10" onclick="evil()"/></svg>"#;
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/assets/upload")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "mime_type": "image/svg+xml",
                        "data_base64": STANDARD.encode(dirty_svg),
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let asset_rec = read_json(resp).await;
    let hash = asset_rec["hash"].as_str().unwrap();

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/assets/{hash}"))
                .header(header::AUTHORIZATION, &auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap(),
        "default-src 'none'; sandbox"
    );
    let clean_svg = String::from_utf8(
        axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(!clean_svg.contains("<script"));
    assert!(!clean_svg.contains("onclick"));
    assert!(clean_svg.contains("<circle"));

    // 4. Custom theme CSS injection is rejected; valid theme persists
    let now = chrono::Utc::now().to_rfc3339();
    let bad_theme = json!({
        "id": "bad-theme",
        "name": "Evil Theme",
        "base_mode": "dark",
        "palette": { "bg": "red; background-image: url(https://evil.example/x)" },
        "tokens": {},
        "created_at": now,
        "updated_at": now,
    });
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/themes")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_theme.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let good_theme = json!({
        "id": "custom-gruv",
        "name": "Gruvbox Studio",
        "base_mode": "dark",
        "palette": { "bg0": "#1d2021", "accent": "#fe8019" },
        "tokens": { "accent": "#fe8019" },
        "created_at": now,
        "updated_at": now,
    });
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/themes")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(good_theme.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 4b. Exact frontend LauncherApp payload with IconRef::Favicon round-trips cleanly
    let frontend_app = json!({
        "id": "app-frontend-roundtrip",
        "name": "Example App",
        "description": null,
        "url": "example.local:8080",
        "local_url": null,
        "external_url": null,
        "icon": { "kind": "favicon", "site_url": "https://example.local:8080", "cached_hash": null },
        "categories": [],
        "tags": ["homelab"],
        "group_name": "Homelab",
        "favorite": true,
        "open_mode": "new_tab",
        "shortcut": null,
        "resource_id": null,
        "health_check": null,
        "health_status": { "state": "unknown" },
        "launch_count": 0,
        "last_launched_at": null,
        "archived": false,
        "display_order": 0,
        "display_prefs": {},
        "created_at": now,
        "updated_at": now,
    });
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/launcher/apps")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(frontend_app.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let saved_app = read_json(resp).await;
    assert_eq!(saved_app["url"], "https://example.local:8080");
    assert_eq!(saved_app["icon"]["kind"], "favicon");

    // 5. Browser bookmark HTML import creates apps & config export includes everything cleanly
    let bookmarks_html = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://github.com">GitHub</A><DT><A HREF="https://news.ycombinator.com">Hacker News</A></DL>"#;
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/config/import-bookmarks")
                .header(header::AUTHORIZATION, &auth)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "html": bookmarks_html, "group_name": "Dev" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let imported = read_json(resp).await;
    assert_eq!(imported["imported_bookmarks"], 2);

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/config/export")
                .header(header::AUTHORIZATION, &auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bundle = read_json(resp).await;
    assert!(bundle["apps"].as_array().unwrap().len() >= 2);
    assert_eq!(bundle["custom_themes"].as_array().unwrap().len(), 1);
    assert!(!bundle.to_string().contains("snt_tok_"));
}
