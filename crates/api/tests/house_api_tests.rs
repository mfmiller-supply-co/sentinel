#![allow(clippy::unwrap_used)]

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use sentinel_api::{ApiState, build_router};
use sentinel_application::{
    AppService, CreateMaintenanceEntryInput, HouseStorageConfig, ResolveAttachmentInput,
    ResolveQuestionInput, UpdateHouseAssetInput,
};
use sentinel_core::{ActorContext, PermissionScope};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{IntegrationRegistry, MockHouseholdProvider};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::{Value, json};
use tempfile::tempdir;
use tower::ServiceExt;

fn build_test_app(
    dir: &tempfile::TempDir,
    nas_photo_root: Option<PathBuf>,
) -> (AppService, axum::Router) {
    let db = Database::open(&DatabaseConfig::file(dir.path().join("house.sqlite"))).unwrap();
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(MockHouseholdProvider::new()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let storage_cfg = HouseStorageConfig {
        nas_photo_root,
        managed_files_dir: dir.path().join("house-files"),
        cache_dir: dir.path().join("house-cache"),
        max_upload_bytes: 160 * 1024 * 1024,
        max_zip_entries: 256,
        max_zip_uncompressed_bytes: 256 * 1024 * 1024,
    };
    let app = AppService::new(store, Arc::new(reg), hk, 24).with_house_storage(storage_cfg);
    let router = build_router(
        ApiState {
            app: app.clone(),
            backup_dir: dir.path().join("backups"),
            demo_mode: false,
        },
        64,
        true,
    );
    (app, router)
}

fn minimal_baseline_inventory_json() -> Value {
    json!({
        "schema_version": "0.1.0",
        "record_id": "sample-home-baseline",
        "revision": 2,
        "reviewed_on": "2026-11-29",
        "timezone": "America/New_York",
        "title": "Sample Residence Baseline Inventory",
        "scope": "Test fixture mirroring real baseline epistemic structure",
        "property_context": {
            "residence_type": "single_family"
        },
        "evidence_rules": {
            "no_inferred_install_dates": true
        },
        "assets": [
            {
                "id": "elec-main",
                "name": "Main Electrical Panel (HOMC42UC Cover)",
                "category": "electrical",
                "location": "Basement Utility Room",
                "manufacturer": "Square D / Schneider Electric",
                "model": null,
                "candidate_model": null,
                "purpose": "Primary residential distribution panel",
                "specifications": [
                    {
                        "name": "cover_model",
                        "value": "HOMC42UC",
                        "unit": null,
                        "status": "observed",
                        "source": "photo-panel-main"
                    },
                    {
                        "name": "main_breaker_rating",
                        "value": null,
                        "unit": "A",
                        "status": "unknown",
                        "source": null
                    }
                ],
                "unknowns": ["Actual panel interior model and bus rating behind HOMC42UC cover"],
                "photo_evidence": ["photo-panel-main"],
                "manual_refs": ["doc-hom-cover"]
            },
            {
                "id": "water-heater-left",
                "name": "Left Rheem Electric Water Heater",
                "category": "domestic_hot_water",
                "location": "Basement Utility Room",
                "manufacturer": "Rheem",
                "model": "XE50M06ST45U1",
                "purpose": "Left domestic hot water tank",
                "specifications": [
                    {
                        "name": "manufacture_date",
                        "value": "2022-03-14",
                        "unit": null,
                        "status": "observed",
                        "source": "photo-wh-left"
                    },
                    {
                        "name": "nameplate_power",
                        "value": 4.5,
                        "unit": "kW",
                        "status": "observed",
                        "source": "photo-wh-left"
                    }
                ],
                "unknowns": ["Which breaker (left vs right) feeds this tank"],
                "photo_evidence": ["photo-wh-left"],
                "manual_refs": []
            },
            {
                "id": "water-heater-right",
                "name": "Right Rheem Electric Water Heater",
                "category": "domestic_hot_water",
                "location": "Basement Utility Room",
                "manufacturer": "Rheem",
                "model": "XE50M06ST45U1",
                "purpose": "Right domestic hot water tank",
                "specifications": [
                    {
                        "name": "nameplate_power",
                        "value": 4.5,
                        "unit": "kW",
                        "status": "observed",
                        "source": "photo-wh-left"
                    }
                ],
                "unknowns": ["Which breaker (left vs right) feeds this tank"],
                "photo_evidence": [],
                "manual_refs": []
            },
            {
                "id": "hvac-zone-panel",
                "name": "Honeywell Home HZ432 TrueZONE Panel",
                "category": "hvac",
                "location": "Basement Utility Room",
                "manufacturer": "Resideo / Honeywell Home",
                "model": "HZ432",
                "purpose": "Multi-zone HVAC damper controller",
                "specifications": [],
                "unknowns": ["Zone 1-4 thermostat-to-damper mapping"],
                "photo_evidence": [],
                "manual_refs": ["doc-hz432"]
            },
            {
                "id": "hvac-air-handler",
                "name": "Trane Air Handler (5TEM6 Family)",
                "category": "hvac",
                "location": "Basement Utility Room",
                "manufacturer": "Trane",
                "model": null,
                "candidate_model": "5TEM6 family",
                "purpose": "Indoor air handler",
                "configuration_notes": [
                    {
                        "id": "air-handler-handwritten-switch-note",
                        "raw_note": "1-ON 2-OFF 3-ON 4-OFF",
                        "status": "historical_note_unverified",
                        "caution": "Handwritten note; bank, date, and current applicability unknown"
                    }
                ],
                "specifications": [],
                "unknowns": ["Installed tonnage and auxiliary heat kit kW"],
                "photo_evidence": [],
                "manual_refs": ["doc-trane-5tem6"]
            }
        ],
        "circuits": [
            {
                "panel_id": "elec-main",
                "positions": [1, 3],
                "pole_count": 2,
                "label_verbatim": "Water Heater 1",
                "amperes": 30,
                "verification_status": "label_reported_untraced"
            },
            {
                "panel_id": "elec-main",
                "positions": [2, 4],
                "pole_count": 2,
                "label_verbatim": "Water Heater 2",
                "amperes": 30,
                "verification_status": "label_reported_untraced"
            },
            {
                "panel_id": "elec-main",
                "positions": [5],
                "pole_count": 1,
                "label_verbatim": "Network Rack",
                "amperes": 20,
                "verification_status": "label_reported_untraced"
            }
        ],
        "calculations": [
            {
                "id": "water-heaters-coincident-nameplate",
                "name": "Combined water heaters nameplate demand",
                "value": 9.0,
                "unit": "kW",
                "note": "Calculated nameplate sum (2 x 4.5 kW at 240V), not measured telemetry"
            }
        ],
        "open_questions": [
            "Confirm actual panel interior model and main breaker amperage behind HOMC42UC cover.",
            "Trace which 30A 2-pole breaker serves water-heater-left vs water-heater-right."
        ],
        "photos": [
            {
                "id": "photo-panel-main",
                "filename": "IMG_6647.jpeg",
                "sha256": "1111111111111111111111111111111111111111111111111111111111111111",
                "description": "Main panel cover photo"
            },
            {
                "id": "photo-wh-left",
                "filename": "IMG_6650.jpeg",
                "sha256": "2222222222222222222222222222222222222222222222222222222222222222",
                "description": "Left water heater nameplate"
            }
        ],
        "documents": [
            {
                "id": "doc-hz432",
                "title": "Honeywell Home HZ432 TrueZONE Professional Installation Guide",
                "archive_status": "downloaded_original_pdf",
                "local_path": "manuals/hz432.pdf",
                "document_number": "69-2198-09",
                "owner_paperwork_revision": "69-2198-10",
                "revision_match_to_owner_paperwork": false,
                "applicability": "Exact model match for HZ432"
            },
            {
                "id": "doc-trane-5tem6",
                "title": "Trane 5TEM6 Family Installation Operation Maintenance",
                "archive_status": "downloaded_original_pdf",
                "local_path": "manuals/trane-5tem6.pdf",
                "applicability": "5TEM6 family manual; installed full model remains unknown"
            },
            {
                "id": "doc-hom-cover",
                "title": "Schneider Electric Homeline Cover Reference",
                "archive_status": "reference_link_only",
                "url": "https://www.se.com/us/en/product/HOMC42UC",
                "applicability": "Cover reference only; not an exact installed-panel manual"
            }
        ]
    })
}

#[tokio::test]
async fn house_import_idempotency_edits_conflicts_and_epistemic_invariants() {
    let dir = tempdir().unwrap();
    let (app, router) = build_test_app(&dir, None);
    let admin = ActorContext::system("test-admin");

    // Mint observe-only and admin tokens to test scope separation
    let obs_tok = app
        .create_access_token(
            &admin,
            "House Reader".into(),
            "mcp".into(),
            vec![PermissionScope::Observe],
            None,
        )
        .await
        .unwrap();
    let admin_tok = app
        .create_access_token(
            &admin,
            "House Admin".into(),
            "cli".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();

    // Unauthenticated request must return 401
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/house/overview")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // Stage & commit baseline JSON
    let raw = serde_json::to_string(&minimal_baseline_inventory_json()).unwrap();
    let preview = app
        .stage_house_inventory_json(&admin, &raw, Some("baseline.json".into()), None)
        .await
        .unwrap();
    assert_eq!(preview.assets_total, 5);
    assert_eq!(preview.circuits_total, 3);

    let commit1 = app
        .commit_house_import(&admin, &preview.import_run_id, None)
        .await
        .unwrap();
    assert_eq!(commit1.status, "committed");

    // Verify epistemic invariants
    let main_panel = app
        .get_house_asset_detail(&admin, "elec-main")
        .await
        .unwrap();
    assert!(
        main_panel.asset.model.is_none(),
        "HOMC42UC is a cover number and must not populate panel model"
    );
    assert!(
        main_panel
            .specifications
            .iter()
            .any(|s| s.spec_key == "cover_model" && s.value == json!("HOMC42UC"))
    );

    let wh_left = app
        .get_house_asset_detail(&admin, "water-heater-left")
        .await
        .unwrap();
    assert!(
        wh_left.asset.install_date.is_none(),
        "manufacture_date must never populate install_date"
    );

    // Two-pole circuit identity
    let circuits = app
        .list_house_circuits(&admin, Some("elec-main".into()))
        .await
        .unwrap();
    assert_eq!(circuits.len(), 3);
    assert!(
        circuits
            .iter()
            .any(|c| c.stable_key == "sample-home-baseline:elec-main:1-3" && c.pole_count == 2)
    );
    assert!(
        circuits
            .iter()
            .any(|c| c.stable_key == "sample-home-baseline:elec-main:2-4" && c.pole_count == 2)
    );

    // HZ432 revision mismatch & Trane family manual scope
    let docs = app.list_house_documents(&admin).await.unwrap();
    let hz = docs
        .iter()
        .find(|d| d.source_id.as_deref() == Some("doc-hz432"))
        .unwrap();
    assert_eq!(hz.archived_revision.as_deref(), Some("69-2198-09"));
    assert_eq!(hz.owner_paperwork_revision.as_deref(), Some("69-2198-10"));
    assert_eq!(hz.revision_match_to_owner_paperwork, Some(false));
    let trane = docs
        .iter()
        .find(|d| d.source_id.as_deref() == Some("doc-trane-5tem6"))
        .unwrap();
    assert_eq!(trane.match_scope, "family_manual");
    let hom_link = docs
        .iter()
        .find(|d| d.source_id.as_deref() == Some("doc-hom-cover"))
        .unwrap();
    assert_eq!(hom_link.archive_status, "reference_link_only");

    // Repeat import of identical data must not duplicate records
    let preview2 = app
        .stage_house_inventory_json(&admin, &raw, Some("baseline.json".into()), None)
        .await
        .unwrap();
    app.commit_house_import(&admin, &preview2.import_run_id, None)
        .await
        .unwrap();
    assert_eq!(
        app.list_house_assets(&admin, None, None)
            .await
            .unwrap()
            .len(),
        5
    );
    assert_eq!(
        app.list_house_circuits(&admin, None).await.unwrap().len(),
        3
    );
    assert_eq!(app.list_house_documents(&admin).await.unwrap().len(), 3);

    // User edits asset model, then a modified revision 3 import arrives -> preserve user edit & surface conflict!
    let _updated = app
        .update_house_asset(
            &admin,
            "elec-main",
            UpdateHouseAssetInput {
                name: None,
                purpose: None,
                location_text: None,
                manufacturer: None,
                model: Some("HOM4284M200PC".into()),
                candidate_model: None,
                serial: None,
                identification_status: None,
                equipment_status: None,
                connectivity_status: None,
                linked_resource_id: None,
                install_date: None,
                sentinel_notes: Some(vec!["Verified interior label on 2026-11-30".into()]),
                clear_conflicts: false,
            },
        )
        .await
        .unwrap();

    let mut rev3 = minimal_baseline_inventory_json();
    rev3["revision"] = json!(3);
    rev3["assets"][0]["model"] = json!("HOM4284M200PRB");
    let raw_rev3 = serde_json::to_string(&rev3).unwrap();
    let preview3 = app
        .stage_house_inventory_json(&admin, &raw_rev3, Some("baseline-r3.json".into()), None)
        .await
        .unwrap();
    assert!(
        !preview3.conflicts.is_empty(),
        "expected staged conflict when rev3 tries to overwrite user-edited model"
    );
    let commit3 = app
        .commit_house_import(&admin, &preview3.import_run_id, None)
        .await
        .unwrap();
    assert!(!commit3.conflicts.is_empty());

    let panel_after = app
        .get_house_asset_detail(&admin, "elec-main")
        .await
        .unwrap();
    assert_eq!(
        panel_after.asset.model.as_deref(),
        Some("HOM4284M200PC"),
        "user edit must be preserved on reimport"
    );
    assert!(
        panel_after
            .asset
            .import_conflicts
            .iter()
            .any(|c| c.field == "model" && c.incoming_value == json!("HOM4284M200PRB")),
        "conflict must surface incoming value"
    );

    // Observe-only token can read overview via HTTP, but cannot record maintenance (403 Forbidden)
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/house/overview")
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

    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/house/maintenance/entries")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", obs_tok.plaintext_token),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "asset_id": "elec-main",
                        "work_performed": "Inspected panel"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // Admin token CAN record maintenance and resolve a verification question
    let entry = app
        .create_house_maintenance_entry(
            &admin,
            CreateMaintenanceEntryInput {
                asset_id: "elec-main".into(),
                service_date: Some("2026-11-29".into()),
                work_performed: "Thermal scan of breaker lugs".into(),
                provider: Some("DIY".into()),
                notes: Some("All lugs normal temperature".into()),
                cost_cents: Some(0),
                attachment_ids: Vec::new(),
            },
        )
        .await
        .unwrap();
    assert_eq!(entry.asset_id, "elec-main");

    let questions = app
        .list_house_questions(&admin, None, None, None)
        .await
        .unwrap();
    assert!(!questions.is_empty());
    let resolved = app
        .resolve_house_question(
            &admin,
            &questions[0].id,
            ResolveQuestionInput {
                status: "resolved".into(),
                resolution_answer: Some("Confirmed 200A main breaker".into()),
                resolution_evidence_ref: Some("photo-panel-main".into()),
            },
        )
        .await
        .unwrap();
    assert_eq!(resolved.status, "resolved");

    // Verify admin HTTP endpoint responds with updated overview
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/house/overview")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn house_nas_ambiguity_hash_mismatch_unavailability_and_range_streaming() {
    let dir = tempdir().unwrap();
    let nas_dir = dir.path().join("nas_photos");
    fs::create_dir_all(nas_dir.join("sub_a")).unwrap();
    fs::create_dir_all(nas_dir.join("sub_b")).unwrap();

    // Unique photo with different bytes from inventory source_sha256 (full-res original vs resized chat copy)
    let unique_bytes = b"FULL_RES_ORIGINAL_PHOTO_BYTES_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    fs::write(nas_dir.join("IMG_6647.jpeg"), unique_bytes).unwrap();

    // Ambiguous duplicate filename in two subfolders — must NOT silently choose one!
    fs::write(nas_dir.join("sub_a/IMG_6650.jpeg"), b"CANDIDATE_A_BYTES").unwrap();
    fs::write(nas_dir.join("sub_b/IMG_6650.jpeg"), b"CANDIDATE_B_BYTES").unwrap();

    let (app, router) = build_test_app(&dir, Some(nas_dir.clone()));
    let admin = ActorContext::system("test-admin");
    let admin_tok = app
        .create_access_token(
            &admin,
            "Admin".into(),
            "cli".into(),
            vec![PermissionScope::Admin],
            None,
        )
        .await
        .unwrap();

    let raw = serde_json::to_string(&minimal_baseline_inventory_json()).unwrap();
    let preview = app
        .stage_house_inventory_json(&admin, &raw, Some("baseline.json".into()), None)
        .await
        .unwrap();
    app.commit_house_import(&admin, &preview.import_run_id, None)
        .await
        .unwrap();

    let attachments = app.list_house_attachments(&admin, None).await.unwrap();
    let p_unique = attachments
        .iter()
        .find(|a| a.source_id.as_deref() == Some("photo-panel-main"))
        .unwrap();
    assert_eq!(p_unique.resolution_status, "candidate_hash_differs");
    assert!(p_unique.source_sha256.is_some());
    assert!(p_unique.discovered_sha256.is_some());
    assert_ne!(p_unique.source_sha256, p_unique.discovered_sha256);

    let p_ambig = attachments
        .iter()
        .find(|a| a.source_id.as_deref() == Some("photo-wh-left"))
        .unwrap();
    assert_eq!(p_ambig.resolution_status, "ambiguous");
    assert_eq!(p_ambig.candidate_matches.len(), 2);
    assert!(p_ambig.root_relative_path.is_none());

    // Explicitly resolve ambiguous photo to sub_a/IMG_6650.jpeg
    let resolved = app
        .resolve_house_attachment_choice(
            &admin,
            &p_ambig.id,
            ResolveAttachmentInput {
                storage_root_id: "nas_photos".into(),
                root_relative_path: "sub_a/IMG_6650.jpeg".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        resolved.root_relative_path.as_deref(),
        Some("sub_a/IMG_6650.jpeg")
    );
    assert_eq!(resolved.availability, "available");

    // HTTP Range streaming (`206 Partial Content`) on authenticated content endpoint using opaque attachment ID
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/house/attachments/{}/content", p_unique.id))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", admin_tok.plaintext_token),
                )
                .header(header::RANGE, "bytes=0-15")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        resp.headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok()),
        Some(format!("bytes 0-15/{}", unique_bytes.len()).as_str())
    );
    let body_bytes = axum::body::to_bytes(resp.into_body(), 1024).await.unwrap();
    assert_eq!(&body_bytes[..], &unique_bytes[..16]);

    // Simulate NAS becoming unavailable (folder removed/unmounted) -> assets stay intact!
    fs::remove_dir_all(&nas_dir).unwrap();
    let overview = app.get_house_overview(&admin).await.unwrap();
    let nas_root = overview
        .storage_roots
        .iter()
        .find(|r| r.id == "nas_photos")
        .unwrap();
    assert_eq!(nas_root.availability, "unavailable");
    assert_eq!(
        app.list_house_assets(&admin, None, None)
            .await
            .unwrap()
            .len(),
        5
    );
    let atts_offline = app.list_house_attachments(&admin, None).await.unwrap();
    let p_offline = atts_offline.iter().find(|a| a.id == p_unique.id).unwrap();
    assert_eq!(p_offline.availability, "root_unavailable");
}

#[tokio::test]
async fn house_zip_bundle_rejects_path_traversal() {
    let dir = tempdir().unwrap();
    let (app, _router) = build_test_app(&dir, None);
    let admin = ActorContext::system("test-admin");

    // Build malicious ZIP containing ../escape.txt
    let mut bad_buf = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut bad_buf);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("../escape.txt", opts).unwrap();
        zw.write_all(b"escaped").unwrap();
        zw.finish().unwrap();
    }
    let err = app
        .import_house_zip_bundle(&admin, "malicious.zip".into(), bad_buf.into_inner(), true)
        .await
        .unwrap_err();
    assert!(
        err.to_string().to_lowercase().contains("path")
            || err.to_string().to_lowercase().contains("parent")
            || err.to_string().to_lowercase().contains("invalid"),
        "unexpected error for zip traversal: {err}"
    );
}

#[tokio::test]
async fn house_real_baseline_bundle_import_if_present() {
    let Some(real_zip) = std::env::var_os("SENTINEL_TEST_BASELINE_ZIP").map(PathBuf::from) else {
        return;
    };
    if !real_zip.exists() {
        return;
    }
    let dir = tempdir().unwrap();
    let (app, _router) = build_test_app(&dir, None);
    let admin = ActorContext::system("test-real-bundle");

    let bytes = fs::read(&real_zip).unwrap();
    let summary = app
        .import_house_zip_bundle(
            &admin,
            "sentinel-home-baseline-2026-11-29.zip".into(),
            bytes,
            true,
        )
        .await
        .unwrap();
    assert_eq!(summary["committed"]["status"], json!("committed"));

    let assets = app.list_house_assets(&admin, None, None).await.unwrap();
    assert_eq!(assets.len(), 27, "expected all 27 baseline assets");

    let circuits = app.list_house_circuits(&admin, None).await.unwrap();
    assert_eq!(circuits.len(), 35, "expected all 35 baseline circuits");

    let docs = app.list_house_documents(&admin).await.unwrap();
    assert_eq!(docs.len(), 19, "expected all 19 baseline documents");

    // Verify PDF page text extraction actually indexed searchable pages from all 8 archived manuals
    let indexed_pdfs = docs
        .iter()
        .filter(|d| {
            d.archive_status == "downloaded_original_pdf" && d.extracted_text_status == "indexed"
        })
        .count();
    assert_eq!(
        indexed_pdfs, 8,
        "expected all 8 archived manufacturer PDFs to be text-indexed"
    );
    let hits = app
        .search_house_manual_pages(&admin, "HZ432", None)
        .await
        .unwrap();
    assert!(
        !hits.is_empty(),
        "expected extracted PDF text hits for 'HZ432' across archived manuals"
    );
    assert!(hits.iter().all(|h| h.page_number >= 1));

    // Verify HZ432 revision mismatch preserved from real baseline
    let hz = docs
        .iter()
        .find(|d| d.title.contains("HZ432") && d.archive_status == "downloaded_original_pdf")
        .unwrap();
    assert_eq!(hz.archived_revision.as_deref(), Some("69-2198-09"));
    assert_eq!(hz.owner_paperwork_revision.as_deref(), Some("69-2198-10"));
    assert_eq!(hz.revision_match_to_owner_paperwork, Some(false));
}
