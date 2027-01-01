#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tempfile::tempdir;
use tokio::net::TcpListener;
use tower::ServiceExt;

use sentinel_api::{ApiState, build_router};
use sentinel_application::{AppService, default_house_storage_from_data_dir};
use sentinel_core::{
    ActorContext, AppContextEntity, AppContextEntityKind, AppContextPayload, PermissionScope,
};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, MockHouseholdProvider};
use sentinel_memory_bank::{
    EdgeRelation, IngestCandidate, IngestRequest, MemoryBankConfig, MemoryBankEngine, MemoryKind,
    NoteLink, TrustTier,
};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = to_bytes(resp.into_body(), 8 * 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn memory_bank_api_endpoints_auth_scope_isolation_and_lifecycle() {
    let dir = tempdir().unwrap();
    let runbook_root = dir.path().join("runbook");
    std::fs::create_dir_all(&runbook_root).unwrap();
    std::fs::write(
        runbook_root.join("01-network-vlans.md"),
        "---\ntitle: Network & VLANs\nslug: network-vlans\ncategory: Networking\nsummary: Core switch and VLAN 40 camera isolation\n---\n\n# Network & VLANs\n\nVLAN 40 isolates cameras.\n",
    )
    .unwrap();

    let mb_dir = dir.path().join("memory-bank");
    let db = Database::open(&DatabaseConfig::file(dir.path().join("api.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24)
        .with_house_storage(default_house_storage_from_data_dir(dir.path()))
        .with_runbook_dir(runbook_root)
        .with_memory_bank_dir(mb_dir.clone());
    app.seed_dev_environment().await.unwrap();

    let sys = ActorContext::system("test");
    let admin_tok = app
        .create_access_token(
            &sys,
            "Admin".into(),
            "dashboard".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();
    let ctrl_tok = app
        .create_access_token(
            &sys,
            "Operator".into(),
            "dashboard".into(),
            vec![PermissionScope::Observe, PermissionScope::Control],
            None,
        )
        .await
        .unwrap();
    let obs_a_tok = app
        .create_access_token(
            &sys,
            "Member A".into(),
            "dashboard".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let obs_b_tok = app
        .create_access_token(
            &sys,
            "Member B".into(),
            "dashboard".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();

    let obs_a_actor = app
        .authenticate_bearer(
            &obs_a_tok.plaintext_token,
            sentinel_core::TransportKind::HttpApi,
        )
        .await
        .unwrap();

    // Seed notes directly into the shared vault before starting router queries,
    // including a smart pointer to the Runbook page, a household fact, and actor-scoped notes.
    {
        let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(&mb_dir))
            .await
            .unwrap();
        engine
            .ingest(&IngestRequest {
                user_text: String::new(),
                assistant_text: None,
                app_context: None,
                scope: Some("household".to_string()),
                explicit_items: vec![
                    IngestCandidate {
                        id: Some("pointer:runbook-network".to_string()),
                        title: "Network Runbook Pointer".to_string(),
                        content: "Points to live Network & VLANs runbook documentation."
                            .to_string(),
                        kind: MemoryKind::Pointer,
                        trust_tier: Some(TrustTier::Verified),
                        salience: Some(0.85),
                        confidence: Some(0.95),
                        pinned: Some(false),
                        authoritative: Some(false),
                        scope: Some("household".to_string()),
                        tags: vec!["network".to_string(), "vlan".to_string()],
                        entities: vec!["unifi-switch".to_string()],
                        routes: vec!["/runbook".to_string()],
                        pointer_uri: Some("pointer://runbook/network-vlans".to_string()),
                        links: vec![],
                    },
                    IngestCandidate {
                        id: Some("fact:furnace-filter".to_string()),
                        title: "Main Furnace Air Filter".to_string(),
                        content: "Main furnace uses a 20x25x4 MERV-13 pleated filter.".to_string(),
                        kind: MemoryKind::Fact,
                        trust_tier: Some(TrustTier::Verified),
                        salience: Some(0.80),
                        confidence: Some(0.92),
                        pinned: Some(false),
                        authoritative: Some(false),
                        scope: Some("household".to_string()),
                        tags: vec!["hvac".to_string()],
                        entities: vec!["furnace".to_string()],
                        routes: vec!["/house".to_string()],
                        pointer_uri: None,
                        links: vec![NoteLink {
                            target: "pointer:runbook-network".to_string(),
                            rel: EdgeRelation::PointsTo,
                            weight: 1.0,
                        }],
                    },
                    IngestCandidate {
                        id: Some("fact:member-a-private".to_string()),
                        title: "Member A Private Preference".to_string(),
                        content: "Member A prefers warm 2400K desk lamp after 9pm.".to_string(),
                        kind: MemoryKind::Fact,
                        trust_tier: Some(TrustTier::Observed),
                        salience: Some(0.75),
                        confidence: Some(0.85),
                        pinned: Some(false),
                        authoritative: Some(false),
                        scope: Some(format!("actor:{}", obs_a_actor.actor_id)),
                        tags: vec!["lighting".to_string()],
                        entities: vec!["desk-lamp".to_string()],
                        routes: vec!["/lights".to_string()],
                        pointer_uri: None,
                        links: vec![],
                    },
                    IngestCandidate {
                        id: Some("episode:low-salience-noise".to_string()),
                        title: "Old Ephemeral Note".to_string(),
                        content: "Temporary hallway motion observation.".to_string(),
                        kind: MemoryKind::Episode,
                        trust_tier: Some(TrustTier::Observed),
                        salience: Some(0.10),
                        confidence: Some(0.60),
                        pinned: Some(false),
                        authoritative: Some(false),
                        scope: Some("household".to_string()),
                        tags: vec!["hallway".to_string()],
                        entities: vec![],
                        routes: vec![],
                        pointer_uri: None,
                        links: vec![],
                    },
                ],
                source: Some("test".to_string()),
            })
            .await
            .unwrap();
    }

    let router = build_router(
        ApiState {
            app: app.clone(),
            backup_dir: dir.path().join("backups"),
            demo_mode: false,
        },
        64,
        false,
    );

    // 1. Unauthenticated request is rejected
    let unauth = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ai/memory-bank/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Health endpoint returns embedded mode and counts
    let health_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ai/memory-bank/health")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_a_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health_resp.status(), StatusCode::OK);
    let health_json = read_json(health_resp).await;
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["mode"], "embedded");
    assert_eq!(health_json["active_count"], 4);

    // 3. Scope isolation: Member A sees household + own private note (4 total);
    //    Member B sees only household notes (3 total) and gets 403 on Member A's note.
    let list_a = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/memories")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", obs_a_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(list_a["total"], 4);

    let list_b = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/memories")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", obs_b_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(list_b["total"], 3);

    let forbidden_get = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ai/memory-bank/memories/fact:member-a-private")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_b_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden_get.status(), StatusCode::FORBIDDEN);

    // 4. Smart pointer note detail resolves live Runbook page via SentinelPointerResolver
    let ptr_detail = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/memories/pointer:runbook-network")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", obs_b_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(ptr_detail["resolved_pointer"]["title"], "Network & VLANs");
    assert_eq!(
        ptr_detail["resolved_pointer"]["resolved_route"],
        "/runbook?page=network-vlans"
    );

    // 5. Authorization checks: Observe-only cannot run sleep-cycle, reindex, or pin household note,
    //    but CAN pin their own private actor note; Control CAN run sleep-cycle and pin household notes.
    let obs_sleep = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/sleep-cycle")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_a_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(obs_sleep.status(), StatusCode::FORBIDDEN);

    let obs_reindex = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/reindex")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_a_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(obs_reindex.status(), StatusCode::FORBIDDEN);

    let obs_pin_household = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/memories/fact:furnace-filter/pin")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_a_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "pinned": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(obs_pin_household.status(), StatusCode::FORBIDDEN);

    let obs_pin_own = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/memories/fact:member-a-private/pin")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_a_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "pinned": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(obs_pin_own.status(), StatusCode::OK);
    assert_eq!(read_json(obs_pin_own).await["pinned"], true);

    // 6. Control runs sleep cycle -> archives low-salience episode; Admin inspects archive & restores it
    let sleep_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/sleep-cycle")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", ctrl_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "dry_run": false }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sleep_resp.status(), StatusCode::OK);
    let sleep_json = read_json(sleep_resp).await;
    assert_eq!(sleep_json["archived_count"], 1);
    assert_eq!(
        sleep_json["archived_items"][0]["id"],
        "episode:low-salience-noise"
    );

    let archive_json = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/archive")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(archive_json["total"], 1);
    assert_eq!(
        archive_json["items"][0]["archive_reason"],
        "low_salience_decay"
    );

    let restore_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/memories/episode:low-salience-noise/restore")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "pin": false }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(restore_resp.status(), StatusCode::OK);
    assert_eq!(read_json(restore_resp).await["status"], "active");

    // 7. Graph, neighborhood, sleep-cycles, and reindex endpoints work cleanly
    let graph_json = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/graph")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert!(!graph_json["nodes"].as_array().unwrap().is_empty());
    assert!(!graph_json["edges"].as_array().unwrap().is_empty());

    let nbr_json = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/graph/neighborhood/fact:furnace-filter?hops=1")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(nbr_json["center_id"], "fact:furnace-filter");

    let runs_json = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/ai/memory-bank/sleep-cycles")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(runs_json["runs"].as_array().unwrap().len(), 1);

    let reindex_resp = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ai/memory-bank/reindex")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", ctrl_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "force": false }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reindex_resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn memory_bank_chat_turn_stream_emits_librarian_citations_and_resolves_deictics() {
    let dir = tempdir().unwrap();
    let mb_dir = dir.path().join("memory-bank");
    let db = Database::open(&DatabaseConfig::file(dir.path().join("chat.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24)
        .with_house_storage(default_house_storage_from_data_dir(dir.path()))
        .with_memory_bank_dir(mb_dir.clone());
    app.seed_dev_environment().await.unwrap();

    // Seed a note matching Nursery + /lights so Librarian assembles >= 1 memory
    {
        let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(&mb_dir))
            .await
            .unwrap();
        engine
            .ingest(&IngestRequest {
                user_text: String::new(),
                assistant_text: None,
                app_context: None,
                scope: Some("household".to_string()),
                explicit_items: vec![IngestCandidate {
                    id: Some("fact:nursery-lighting".to_string()),
                    title: "Nursery Lighting Setup".to_string(),
                    content: "Nursery overhead light stays dimmed to 25% warm white for bedtime."
                        .to_string(),
                    kind: MemoryKind::Fact,
                    trust_tier: Some(TrustTier::Verified),
                    salience: Some(0.90),
                    confidence: Some(0.95),
                    pinned: Some(true),
                    authoritative: Some(false),
                    scope: Some("household".to_string()),
                    tags: vec!["nursery".to_string(), "lights".to_string()],
                    entities: vec!["nursery".to_string()],
                    routes: vec!["/lights".to_string()],
                    pointer_uri: None,
                    links: vec![],
                }],
                source: Some("test".to_string()),
            })
            .await
            .unwrap();
    }

    let sys = ActorContext::system("test");
    let admin_tok = app
        .create_access_token(
            &sys,
            "Admin".into(),
            "dashboard".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();

    let router = build_router(
        ApiState {
            app,
            backup_dir: dir.path().join("backups"),
            demo_mode: false,
        },
        64,
        false,
    );

    let session_json = read_json(
        router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ai/chat/sessions")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "title": "Spatial Test" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let session_id = session_json["id"].as_str().unwrap().to_string();

    let app_context = AppContextPayload {
        route: "/lights".to_string(),
        page_label: "Lights".to_string(),
        entity: Some(AppContextEntity {
            kind: AppContextEntityKind::Room,
            id: "room-nursery".to_string(),
            label: "Nursery".to_string(),
            subtitle: Some("2nd Floor".to_string()),
            metadata: BTreeMap::new(),
        }),
    };

    let stream_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/ai/chat/sessions/{session_id}/stream"))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "message": "list lights in this room",
                        "app_context": app_context,
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stream_resp.status(), StatusCode::OK);
    let sse_bytes = to_bytes(stream_resp.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let sse_text = String::from_utf8_lossy(&sse_bytes);
    assert!(
        sse_text.contains("\"type\":\"memory_bank_assembled\""),
        "expected memory_bank_assembled SSE event in stream: {sse_text}"
    );
    assert!(
        sse_text.contains("fact:nursery-lighting"),
        "expected citation id in SSE stream: {sse_text}"
    );

    // Also verify persisted assistant message includes the `memory_bank` meta trace.
    let msgs = read_json(
        router
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/ai/chat/sessions/{session_id}/messages"))
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", admin_tok.plaintext_token),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let assistant_msg = msgs
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "assistant")
        .expect("assistant reply stored");
    let mb_trace = assistant_msg["tool_calls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["tool"] == "memory_bank")
        .expect("memory_bank meta trace stored");
    assert!(
        mb_trace["summary"]
            .as_str()
            .unwrap()
            .starts_with("Librarian assembled ")
    );
}

#[tokio::test]
async fn memory_bank_sidecar_mode_and_transparent_offline_fallback() {
    let dir = tempdir().unwrap();
    let sidecar_dir = dir.path().join("sidecar-vault");
    let embedded_dir = dir.path().join("embedded-vault");

    // Start a real in-process sentinel-memory-bank HTTP server with bearer auth
    let mut cfg = MemoryBankConfig::for_vault(&sidecar_dir);
    cfg.auth_token = Some("sidecar-secret".to_string());
    let engine = MemoryBankEngine::open(cfg).await.unwrap();
    engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:sidecar-only".to_string()),
                title: "Sidecar Note".to_string(),
                content: "Sidecar vault stores UPS battery replacement date.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: Some(0.9),
                confidence: Some(0.9),
                pinned: Some(false),
                authoritative: Some(false),
                scope: Some("household".to_string()),
                tags: vec!["ups".to_string()],
                entities: vec!["ups".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("test".to_string()),
        })
        .await
        .unwrap();

    let sidecar_router = sentinel_memory_bank::http::build_router(engine);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, sidecar_router)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
    });

    let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(reg), hk, 24)
        .with_memory_bank_dir(embedded_dir)
        .with_memory_bank_sidecar(
            Some(format!("http://{addr}")),
            Some("sidecar-secret".to_string()),
        );

    let (health, mode) = app.memory_bank().health().await.unwrap();
    assert_eq!(mode, "sidecar");
    assert_eq!(health.active_count, 1);

    let (assembled, source) = app
        .memory_bank()
        .assemble("ups battery", None, None, 1000)
        .await
        .unwrap();
    assert_eq!(source, "sidecar");
    assert!(assembled.items.iter().any(|c| c.id == "fact:sidecar-only"));

    // Shut down the sidecar and verify transparent fallback to embedded engine
    let _ = shutdown_tx.send(());
    let _ = server_handle.await;

    let (fb_health, fb_mode) = app.memory_bank().health().await.unwrap();
    assert_eq!(fb_mode, "embedded");
    assert!(fb_health.ok);

    let (_fb_assembled, fb_source) = app
        .memory_bank()
        .assemble("ups battery", None, None, 1000)
        .await
        .unwrap();
    assert_eq!(fb_source, "embedded");
}

#[tokio::test]
async fn memory_bank_in_memory_db_vaults_are_isolated() {
    let mk_app = || {
        let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
        let store = Store::new(db, SecretBox::new(MasterKey::generate()));
        let mut reg = IntegrationRegistry::new();
        reg.register(Arc::new(MockHouseholdProvider::new()));
        let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
        AppService::new(store, Arc::new(reg), hk, 24)
    };

    let app1 = mk_app();
    let app2 = mk_app();
    assert_ne!(
        app1.memory_bank().vault_dir(),
        app2.memory_bank().vault_dir(),
        "each :memory: AppService must have an isolated ephemeral vault dir"
    );

    let (h1, _) = app1.memory_bank().health().await.unwrap();
    let (h2, _) = app2.memory_bank().health().await.unwrap();
    assert!(h1.ok && h2.ok);
}

#[tokio::test]
async fn memory_bank_demo_mode_blocks_post_mutations() {
    let dir = tempdir().unwrap();
    let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app =
        AppService::new(store, Arc::new(reg), hk, 24).with_memory_bank_dir(dir.path().join("mb"));
    app.seed_dev_environment().await.unwrap();

    let router = build_router(
        ApiState {
            app,
            backup_dir: dir.path().join("backups"),
            demo_mode: true,
        },
        32,
        false,
    );

    let get_health = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ai/memory-bank/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_health.status(), StatusCode::OK);

    for uri in [
        "/api/v1/ai/memory-bank/sleep-cycle",
        "/api/v1/ai/memory-bank/reindex",
        "/api/v1/ai/memory-bank/memories/fact:test/pin",
        "/api/v1/ai/memory-bank/memories/fact:test/restore",
    ] {
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "expected 403 for {uri}"
        );
        let body = read_json(resp).await;
        assert_eq!(body["code"], "demo_mode_restricted");
    }
}

#[tokio::test]
async fn memory_bank_chat_turn_falls_back_quickly_on_dead_and_hanging_sidecar_with_deictics() {
    let dir = tempdir().unwrap();
    let mb_dir = dir.path().join("memory-bank");

    // Seed embedded vault so fallback returns real citations.
    {
        let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(&mb_dir))
            .await
            .unwrap();
        engine
            .ingest(&IngestRequest {
                user_text: String::new(),
                assistant_text: None,
                app_context: None,
                scope: Some("household".to_string()),
                explicit_items: vec![IngestCandidate {
                    id: Some("fact:nursery-fallback".to_string()),
                    title: "Nursery Lamp Spec".to_string(),
                    content: "Nursery room light uses a smart Hue dimmable bulb.".to_string(),
                    kind: MemoryKind::Fact,
                    trust_tier: Some(TrustTier::Verified),
                    salience: Some(0.9),
                    confidence: Some(0.95),
                    pinned: Some(true),
                    authoritative: Some(false),
                    scope: Some("household".to_string()),
                    tags: vec!["nursery".to_string()],
                    entities: vec!["nursery".to_string(), "room-nursery".to_string()],
                    routes: vec!["/lights".to_string()],
                    pointer_uri: None,
                    links: vec![],
                }],
                source: Some("test".to_string()),
            })
            .await
            .unwrap();
    }

    // Bind and drop a listener to guarantee a dead (connection-refused) port.
    let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app_dead = AppService::new(store, Arc::new(reg), hk, 24)
        .with_memory_bank_dir(mb_dir.clone())
        .with_memory_bank_sidecar(Some(format!("http://{dead_addr}")), None);
    app_dead.seed_dev_environment().await.unwrap();

    let sys = ActorContext::system("test");
    let tok = app_dead
        .create_access_token(
            &sys,
            "Admin".into(),
            "dashboard".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();
    let actor = app_dead
        .authenticate_bearer(&tok.plaintext_token, sentinel_core::TransportKind::HttpApi)
        .await
        .unwrap();
    let session = app_dead
        .store()
        .create_ai_chat_session(actor.actor_id, "Fallback Test".into())
        .await
        .unwrap();

    let ctx = AppContextPayload {
        route: "/lights".to_string(),
        page_label: "Lights".to_string(),
        entity: Some(AppContextEntity {
            kind: AppContextEntityKind::Room,
            id: "room-nursery".to_string(),
            label: "Nursery".to_string(),
            subtitle: None,
            metadata: BTreeMap::new(),
        }),
    };

    let t0 = std::time::Instant::now();
    let turn_dead = app_dead
        .run_agent_chat_turn(
            &actor,
            &session.id,
            "list lights in this room",
            None,
            &[],
            false,
            &[],
            Some(&ctx),
        )
        .await
        .unwrap();
    assert!(
        t0.elapsed() < std::time::Duration::from_secs(2),
        "dead port fallback should not hang: {:?}",
        t0.elapsed()
    );
    assert!(
        turn_dead
            .assistant_message
            .tool_calls
            .iter()
            .any(|t| t["tool"] == "memory_bank"
                && t["result"]["source"] == "embedded"
                && t["result"]["memories_count"].as_u64().unwrap_or(0) >= 1),
        "expected embedded memory_bank fallback trace, got {:?}",
        turn_dead.assistant_message.tool_calls
    );

    // Now test a hanging TCP blackhole sidecar that accepts sockets and never replies.
    let blackhole_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let blackhole_addr = blackhole_listener.local_addr().unwrap();
    let bh_task = tokio::spawn(async move {
        let mut sockets = Vec::new();
        while let Ok((sock, _)) = blackhole_listener.accept().await {
            sockets.push(sock);
        }
    });

    let db2 = Database::open(&DatabaseConfig::in_memory()).unwrap();
    let store2 = Store::new(db2, SecretBox::new(MasterKey::generate()));
    let mut reg2 = IntegrationRegistry::new();
    reg2.register(Arc::new(MockHouseholdProvider::new()));
    let hk2 = HomeKitBridge::new(store2.clone(), false, "ffmpeg");
    let app_hang = AppService::new(store2, Arc::new(reg2), hk2, 24)
        .with_memory_bank_dir(mb_dir)
        .with_memory_bank_sidecar(Some(format!("http://{blackhole_addr}")), None);
    app_hang.seed_dev_environment().await.unwrap();

    let tok2 = app_hang
        .create_access_token(
            &sys,
            "Admin".into(),
            "dashboard".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();
    let actor2 = app_hang
        .authenticate_bearer(&tok2.plaintext_token, sentinel_core::TransportKind::HttpApi)
        .await
        .unwrap();
    let session2 = app_hang
        .store()
        .create_ai_chat_session(actor2.actor_id, "Hang Fallback Test".into())
        .await
        .unwrap();

    let t1 = std::time::Instant::now();
    let turn_hang = app_hang
        .run_agent_chat_turn(
            &actor2,
            &session2.id,
            "list lights in this room",
            None,
            &[],
            false,
            &[],
            Some(&ctx),
        )
        .await
        .unwrap();
    let elapsed_hang = t1.elapsed();
    assert!(
        elapsed_hang < std::time::Duration::from_secs(4),
        "hanging sidecar must time out at ~1.5s and fall back, took {:?}",
        elapsed_hang
    );
    assert!(
        turn_hang
            .assistant_message
            .tool_calls
            .iter()
            .any(|t| t["tool"] == "memory_bank" && t["result"]["source"] == "embedded"),
        "expected embedded fallback trace after sidecar timeout"
    );

    bh_task.abort();
}
