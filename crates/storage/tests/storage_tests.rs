#![allow(clippy::unwrap_used)]

use std::collections::BTreeMap;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, IntegrationInstanceId, ResourceHealth, ResourceKind,
    TrustState,
};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
use serde_json::json;
use tempfile::tempdir;

#[tokio::test]
async fn migrations_up_down_and_resource_identity_stability() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("sentinel.sqlite");
    let db = Database::open(&DatabaseConfig::file(&db_path)).unwrap();

    // Verify migrations can revert cleanly and re-apply cleanly
    let reverted = db.revert_all_migrations_sync().unwrap();
    assert!(reverted >= 9);
    let reapplied = db.run_migrations_sync().unwrap();
    assert_eq!(reapplied, reverted);

    let key = MasterKey::load_or_create(&dir.path().join("master.key")).unwrap();
    let secrets = SecretBox::new(key);
    let store = Store::new(db.clone(), secrets);

    // Create integration with secret API key and ensure redaction
    let inst_id = IntegrationInstanceId::new();
    let inst = store
        .create_integration(
            inst_id,
            "unifi_protect".into(),
            "Main NVR".into(),
            true,
            json!({"host": "192.168.1.1", "api_key": "super-secret-value"}),
        )
        .await
        .unwrap();
    assert_eq!(inst.config_redacted["api_key"], "[REDACTED]");
    assert_eq!(inst.config_redacted["host"], "192.168.1.1");

    let (_, plain) = store
        .get_integration_decrypted_config(inst_id)
        .await
        .unwrap();
    assert_eq!(plain["api_key"], "super-secret-value");

    // Upsert resource twice and confirm stable internal ResourceId
    let r1 = store
        .upsert_resource_by_external_id(
            inst_id,
            "cam-front-door".into(),
            "Front Doorbell".into(),
            ResourceKind::Doorbell,
            Some("Ubiquiti".into()),
            Some("G4 Doorbell Pro".into()),
            Some("4.72.36".into()),
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::EligibleNotPublished,
            vec![Capability::new(CapabilityKind::Streamable)],
            json!({"online": true, "motion": false}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    let r2 = store
        .upsert_resource_by_external_id(
            inst_id,
            "cam-front-door".into(),
            "Front Doorbell Renamed".into(),
            ResourceKind::Doorbell,
            Some("Ubiquiti".into()),
            Some("G4 Doorbell Pro".into()),
            Some("4.73.0".into()),
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::EligibleNotPublished,
            vec![Capability::new(CapabilityKind::Streamable)],
            json!({"online": true, "motion": true}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    assert_eq!(r1.id, r2.id);
    assert_eq!(r2.name, "Front Doorbell Renamed");

    // Online WAL backup via VACUUM INTO
    let backup_path = dir.path().join("backup.sqlite");
    let size = db.backup_to(backup_path.clone()).await.unwrap();
    assert!(size > 0);
    let backup_db = Database::open(&DatabaseConfig::file(&backup_path)).unwrap();
    let backup_store = Store::new(backup_db, SecretBox::new(MasterKey::generate()));
    let restored_resources = backup_store.list_resources().await.unwrap();
    assert_eq!(restored_resources.len(), 1);
    assert_eq!(restored_resources[0].id, r1.id);

    // Verify stats rollup & Wrapped aggregation works cleanly on empty and populated stores
    let days_updated = store.refresh_stats_rollups(true).await.unwrap();
    assert_eq!(days_updated, 0);
    let report = store
        .query_household_stats(
            "30d".to_string(),
            "2026-11-01".to_string(),
            "2026-12-03".to_string(),
            2026,
        )
        .await
        .unwrap();
    assert_eq!(report.hourly_rhythm.len(), 24);
    assert_eq!(report.tracked_resources, 1);
    assert!(!report.wrapped.persona_title.is_empty());
}
