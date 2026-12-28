#![allow(clippy::unwrap_used)]

use std::collections::BTreeMap;

use chrono::{Datelike, Duration, Utc};
use diesel::RunQueryDsl;
use diesel::connection::SimpleConnection;
use diesel::sql_types::{BigInt, Nullable, Text};
use diesel_migrations::MigrationHarness;
use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, DomainEvent, HouseAsset, HouseObservation,
    IntegrationInstanceId, MetricValue, ResourceHealth, ResourceKind, TelemetrySample, TrustState,
    metrics,
};
use sentinel_storage::pool::MIGRATIONS;
use sentinel_storage::{
    Database, DatabaseConfig, MasterKey, SecretBox, Store, TelemetrySeriesQuery,
    downsample_and_prune_telemetry_sync,
};
use serde_json::json;
use tempfile::tempdir;
use uuid::Uuid;

#[derive(diesel::QueryableByName)]
struct CountRow {
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(diesel::QueryableByName)]
struct BackfilledRow {
    #[diesel(sql_type = Text)]
    id: String,
    #[diesel(sql_type = Text)]
    ts: String,
    #[diesel(sql_type = Nullable<Text>)]
    resource_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    asset_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    integration_instance_id: Option<String>,
    #[diesel(sql_type = Text)]
    provider_key: String,
    #[diesel(sql_type = Text)]
    metric: String,
    #[diesel(sql_type = Nullable<diesel::sql_types::Double>)]
    value_num: Option<f64>,
    #[diesel(sql_type = Nullable<Text>)]
    value_text: Option<String>,
    #[diesel(sql_type = Nullable<diesel::sql_types::Integer>)]
    value_bool: Option<i32>,
    #[diesel(sql_type = Nullable<Text>)]
    unit: Option<String>,
    #[diesel(sql_type = Text)]
    resolution: String,
}

fn memory_store() -> Store {
    let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
    let secrets = SecretBox::new(MasterKey::generate());
    Store::new(db, secrets)
}

fn make_asset(
    id: &str,
    system_id: &str,
    category: &str,
    linked_resource_id: Option<String>,
) -> HouseAsset {
    let now = Utc::now();
    HouseAsset {
        id: id.to_string(),
        source_record_id: None,
        source_id: None,
        system_id: system_id.to_string(),
        category: category.to_string(),
        location_id: None,
        location_text: Some("Main Floor".into()),
        name: format!("Asset {id}"),
        purpose: None,
        manufacturer: None,
        model: None,
        candidate_model: None,
        serial: None,
        identification_status: "verified".into(),
        equipment_status: "in_service".into(),
        connectivity_status: "connected".into(),
        linked_resource_id,
        install_date: None,
        sentinel_notes: vec![],
        configuration_notes: vec![],
        extra_fields: json!({}),
        field_provenance: BTreeMap::new(),
        import_conflicts: vec![],
        created_at: now,
        updated_at: now,
    }
}

#[tokio::test]
async fn additive_migration_and_backfill_preserves_observations_and_normalizes_metrics() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("telemetry-migration.sqlite");
    let db = Database::open(&DatabaseConfig::file(&db_path)).unwrap();

    // Full revert & re-apply validates down.sql + up.sql across all migrations.
    let reverted_all = db.revert_all_migrations_sync().unwrap();
    assert!(reverted_all >= 13);
    let reapplied_all = db.run_migrations_sync().unwrap();
    assert_eq!(reapplied_all, reverted_all);

    let secrets =
        SecretBox::new(MasterKey::load_or_create(&dir.path().join("master.key")).unwrap());
    let store = Store::new(db.clone(), secrets);

    store.ensure_default_house_systems().await.unwrap();

    let inst_id = IntegrationInstanceId::new();
    store
        .create_integration(
            inst_id,
            "ecobee".into(),
            "Main Thermostat".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();

    let resource = store
        .upsert_resource_by_external_id(
            inst_id,
            "thermostat-hallway".into(),
            "Hallway Thermostat".into(),
            ResourceKind::Thermostat,
            Some("Ecobee".into()),
            Some("Smart Thermostat Premium".into()),
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NativeDirect,
            vec![Capability::new(CapabilityKind::TemperatureSensing)],
            json!({"temp_f": 72.0}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    // Create HouseAsset rows with String asset_ids (one linked to a real Resource, others unlinked).
    store
        .upsert_house_asset(&make_asset(
            "asset-hvac-linked",
            "sys-hvac",
            "thermostat",
            Some(resource.id.to_string()),
        ))
        .await
        .unwrap();
    store
        .upsert_house_asset(&make_asset(
            "asset-switch-dangling",
            "sys-network",
            "network_switch",
            None,
        ))
        .await
        .unwrap();
    store
        .upsert_house_asset(&make_asset(
            "asset-plug-unlinked",
            "sys-electrical",
            "smart_outlet",
            None,
        ))
        .await
        .unwrap();

    // Revert back through the telemetry_points migration (migration 13) so we can seed pre-migration legacy house_observations.
    let reverted_count: usize = db
        .run(|conn| {
            let mut count = 0usize;
            loop {
                let ver = conn
                    .revert_last_migration(MIGRATIONS)
                    .map_err(|e| sentinel_storage::StorageError::Migration(e.to_string()))?;
                count += 1;
                if ver.to_string().contains("20261214000013")
                    || ver.to_string().contains("2026-12-14-000013")
                {
                    break;
                }
            }
            Ok(count)
        })
        .await
        .unwrap();

    let dangling_resource_id = Uuid::new_v4().to_string();
    let legacy_ts_plus = "2026-12-01T15:30:00+00:00";
    let legacy_ts_z = "2026-12-01T15:35:00Z";

    db.run(move |conn| {
        // Insert legacy house_observations covering numeric, boolean, text, JSON object,
        // linked resource, dangling metadata.resource_id, missing resource_id, and empty source.
        let sql = format!(
            "INSERT INTO house_observations (id, asset_id, metric, value_json, unit, source, quality, observed_at, metadata_json) VALUES
             ('obs-temp-1', 'asset-hvac-linked', 'current_temp_f', '72.5', '°F', 'ecobee', 'measured', '{legacy_ts_plus}', '{{\"room\":\"Hallway\"}}'),
             ('obs-poe-1', 'asset-switch-dangling', 'poe_watts', '48.2', 'W', 'unifi_network', 'measured', '{legacy_ts_z}', '{{\"resource_id\":\"{dangling_resource_id}\",\"port\":4}}'),
             ('obs-power-1', 'asset-plug-unlinked', 'power_watts', '135.0', 'W', '', 'measured', '{legacy_ts_z}', ''),
             ('obs-bool-t', 'asset-plug-unlinked', 'motion_detected', 'true', NULL, 'protect', 'live', '{legacy_ts_z}', '{{}}'),
             ('obs-bool-f', 'asset-plug-unlinked', 'motion_detected', 'false', NULL, 'protect', 'live', '{legacy_ts_z}', '{{}}'),
             ('obs-text-1', 'asset-hvac-linked', 'hvac_state', '\"heating\"', NULL, 'ecobee', 'live', '{legacy_ts_z}', '{{}}'),
             ('obs-obj-1', 'asset-hvac-linked', 'diagnostic_state', '{{\"stage\":1}}', NULL, 'ecobee', 'live', '{legacy_ts_z}', '{{}}');"
        );
        conn.batch_execute(&sql)?;
        Ok(())
    })
    .await
    .unwrap();

    // Re-running migrations re-applies 2026-12-14-000013_telemetry_points/up.sql (and any newer migrations) under PRAGMA foreign_keys = ON.
    let applied = db.run_migrations_sync().unwrap();
    assert_eq!(applied, reverted_count);

    let (obs_count, rows): (i64, Vec<BackfilledRow>) = db
        .run(|conn| {
            let obs_count = diesel::sql_query("SELECT COUNT(*) AS cnt FROM house_observations")
                .get_result::<CountRow>(conn)?
                .cnt;
            let rows = diesel::sql_query(
                "SELECT id, ts, resource_id, asset_id, integration_instance_id, provider_key, metric,
                        value_num, value_text, value_bool, unit, resolution
                 FROM telemetry_points
                 ORDER BY id ASC",
            )
            .load::<BackfilledRow>(conn)?;
            Ok((obs_count, rows))
        })
        .await
        .unwrap();

    // All legacy house_observations rows remain intact.
    assert_eq!(obs_count, 7);
    assert_eq!(rows.len(), 7);

    let find = |id: &str| rows.iter().find(|r| r.id == id).unwrap();

    let temp = find("obs-temp-1");
    assert_eq!(temp.metric, metrics::TEMP_F);
    assert_eq!(temp.value_num, Some(72.5));
    assert_eq!(temp.value_text, None);
    assert_eq!(temp.value_bool, None);
    assert_eq!(temp.ts, "2026-12-01T15:30:00Z");
    assert_eq!(temp.asset_id.as_deref(), Some("asset-hvac-linked"));
    assert_eq!(
        temp.resource_id.as_deref(),
        Some(resource.id.to_string().as_str())
    );
    assert_eq!(
        temp.integration_instance_id.as_deref(),
        Some(inst_id.to_string().as_str())
    );
    assert_eq!(temp.provider_key, "ecobee");
    assert_eq!(temp.unit.as_deref(), Some("°F"));
    assert_eq!(temp.resolution, "raw");

    let poe = find("obs-poe-1");
    assert_eq!(poe.metric, metrics::POWER_W);
    assert_eq!(poe.value_num, Some(48.2));
    assert_eq!(poe.asset_id.as_deref(), Some("asset-switch-dangling"));
    // Dangling resource_id is sanitized to NULL rather than failing FK constraints.
    assert_eq!(poe.resource_id, None);
    assert_eq!(poe.provider_key, "unifi_network");

    let power = find("obs-power-1");
    assert_eq!(power.metric, metrics::POWER_W);
    assert_eq!(power.value_num, Some(135.0));
    assert_eq!(power.resource_id, None);
    assert_eq!(power.provider_key, "house_observation");

    let bool_t = find("obs-bool-t");
    assert_eq!(bool_t.value_bool, Some(1));
    assert_eq!(bool_t.value_num, None);
    assert_eq!(bool_t.value_text, None);

    let bool_f = find("obs-bool-f");
    assert_eq!(bool_f.value_bool, Some(0));
    assert_eq!(bool_f.value_num, None);

    let text = find("obs-text-1");
    assert_eq!(text.value_text.as_deref(), Some("heating"));
    assert_eq!(text.value_num, None);
    assert_eq!(text.value_bool, None);

    let obj = find("obs-obj-1");
    assert_eq!(obj.value_text.as_deref(), Some("{\"stage\":1}"));

    // Live insert_house_observation with dangling resource_id also mirrors cleanly with zero FK errors.
    let live_obs = HouseObservation {
        id: "obs-live-dangling".into(),
        asset_id: "asset-plug-unlinked".into(),
        metric: "poe_watts".into(),
        value: json!(62.4),
        unit: Some("W".into()),
        source: "smart_outlets".into(),
        quality: "measured".into(),
        observed_at: Utc::now(),
        stale: false,
        metadata: json!({"resource_id": Uuid::new_v4().to_string()}),
    };
    store.insert_house_observation(&live_obs).await.unwrap();

    let mirrored = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::POWER_W.into()),
            asset_id: Some("asset-plug-unlinked".into()),
            from: Utc::now() - Duration::hours(1),
            to: Utc::now() + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(mirrored.len(), 1);
    assert_eq!(mirrored[0].value_num, Some(62.4));

    // Revert back through migration 13 and re-apply again to confirm idempotent clean roundtrip.
    let reverted_again: usize = db
        .run(|conn| {
            let mut count = 0usize;
            loop {
                let ver = conn
                    .revert_last_migration(MIGRATIONS)
                    .map_err(|e| sentinel_storage::StorageError::Migration(e.to_string()))?;
                count += 1;
                if ver.to_string().contains("20261214000013")
                    || ver.to_string().contains("2026-12-14-000013")
                {
                    break;
                }
            }
            Ok(count)
        })
        .await
        .unwrap();
    assert_eq!(db.run_migrations_sync().unwrap(), reverted_again);

    let count_after_reapply = db
        .run(|conn| {
            Ok(
                diesel::sql_query("SELECT COUNT(*) AS cnt FROM telemetry_points")
                    .get_result::<CountRow>(conn)?
                    .cnt,
            )
        })
        .await
        .unwrap();
    assert_eq!(count_after_reapply, 8);
}

#[tokio::test]
async fn telemetry_batch_insert_and_query_series_filters_resolutions_bucketing_and_limit() {
    let store = memory_store();
    store.ensure_default_house_systems().await.unwrap();

    let inst_climate = IntegrationInstanceId::new();
    let inst_power = IntegrationInstanceId::new();
    store
        .create_integration(
            inst_climate,
            "ecobee".into(),
            "Ecobee".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();
    store
        .create_integration(
            inst_power,
            "smart_outlets".into(),
            "Outlets".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();

    let res_a = store
        .upsert_resource_by_external_id(
            inst_climate,
            "tstat-1".into(),
            "Living Room Thermostat".into(),
            ResourceKind::Thermostat,
            None,
            None,
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NotApplicable,
            vec![Capability::new(CapabilityKind::TemperatureSensing)],
            json!({}),
            BTreeMap::new(),
        )
        .await
        .unwrap();
    let res_b = store
        .upsert_resource_by_external_id(
            inst_power,
            "plug-1".into(),
            "Rack Outlet".into(),
            ResourceKind::Outlet,
            None,
            None,
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NotApplicable,
            vec![Capability::new(CapabilityKind::EnergyMonitoring)],
            json!({}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    store
        .upsert_house_asset(&make_asset(
            "asset-a",
            "sys-hvac",
            "thermostat",
            Some(res_a.id.to_string()),
        ))
        .await
        .unwrap();
    store
        .upsert_house_asset(&make_asset(
            "asset-b",
            "sys-electrical",
            "smart_outlet",
            Some(res_b.id.to_string()),
        ))
        .await
        .unwrap();

    assert_eq!(store.insert_telemetry_batch(vec![]).await.unwrap(), 0);

    let now = Utc::now();
    // Anchor raw samples inside the same 15-minute bucket (`10:00`..`10:15`) 2 hours ago.
    let bucket_base = (now - Duration::hours(2))
        .date_naive()
        .and_hms_opt(10, 0, 0)
        .unwrap()
        .and_utc();
    // Adjust if bucket_base is in the future relative to `now` (e.g. test running before 10:00 UTC).
    let bucket_base = if bucket_base > now - Duration::minutes(30) {
        bucket_base - Duration::days(1)
    } else {
        bucket_base
    };

    let t_raw_1 = bucket_base + Duration::minutes(2);
    let t_raw_2 = bucket_base + Duration::minutes(8);
    let t_raw_3 = bucket_base + Duration::minutes(20); // separate 15m bucket
    let t_5m_1 = now - Duration::days(3);
    let t_1h_1 = now - Duration::days(20);

    let samples = vec![
        TelemetrySample::new("ecobee", "current_temp_f", MetricValue::Number(70.0))
            .with_ts(t_raw_1)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a")
            .with_integration_instance_id(inst_climate.as_uuid())
            .with_unit("°F")
            .with_tag("room", "Living Room"),
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(74.0))
            .with_ts(t_raw_2)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a")
            .with_integration_instance_id(inst_climate.as_uuid())
            .with_unit("°F")
            .with_tag("room", "Living Room"),
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(76.0))
            .with_ts(t_raw_3)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a")
            .with_integration_instance_id(inst_climate.as_uuid())
            .with_unit("°F"),
        TelemetrySample::new("smart_outlets", "watts", MetricValue::Number(110.0))
            .with_ts(t_raw_1)
            .with_resource_id(res_b.id.as_uuid())
            .with_asset_id("asset-b")
            .with_integration_instance_id(inst_power.as_uuid())
            .with_unit("W"),
        TelemetrySample::new("smart_outlets", "power_watts", MetricValue::Number(130.0))
            .with_ts(t_raw_2)
            .with_resource_id(res_b.id.as_uuid())
            .with_asset_id("asset-b")
            .with_integration_instance_id(inst_power.as_uuid())
            .with_unit("W"),
        TelemetrySample::new("ecobee", "hvac_state", MetricValue::Text("cooling".into()))
            .with_ts(t_raw_1)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a"),
        TelemetrySample::new("smart_outlets", "outlet_on", MetricValue::Bool(true))
            .with_ts(t_raw_1)
            .with_resource_id(res_b.id.as_uuid())
            .with_asset_id("asset-b"),
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(69.5))
            .with_ts(t_5m_1)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a")
            .with_resolution("5m"),
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(67.0))
            .with_ts(t_1h_1)
            .with_resource_id(res_a.id.as_uuid())
            .with_asset_id("asset-a")
            .with_resolution("1h"),
    ];

    let inserted = store.insert_telemetry_batch(samples.clone()).await.unwrap();
    assert_eq!(inserted, 9);
    // Duplicate IDs are ignored cleanly via INSERT OR IGNORE.
    let dup_inserted = store.insert_telemetry_batch(samples).await.unwrap();
    assert_eq!(dup_inserted, 0);

    // 1. Resolution = "raw" + tags + non-numeric values
    let raw_temps = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(raw_temps.len(), 3);
    assert_eq!(raw_temps[0].value_num, Some(70.0));
    assert_eq!(
        raw_temps[0].tags.get("room").map(String::as_str),
        Some("Living Room")
    );
    assert_eq!(raw_temps[1].value_num, Some(74.0));
    assert_eq!(raw_temps[2].value_num, Some(76.0));

    let text_points = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some("hvac_state".into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(text_points.len(), 1);
    assert_eq!(text_points[0].value_text.as_deref(), Some("cooling"));

    let bool_points = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some("outlet_on".into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(bool_points.len(), 1);
    assert_eq!(bool_points[0].value_bool, Some(true));

    // 2. Explicit resolution = "5m" and "1h"
    let five_m_only = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: now - Duration::days(30),
            to: now + Duration::minutes(1),
            resolution: Some("5m".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(five_m_only.len(), 1);
    assert_eq!(five_m_only[0].resolution, "5m");
    assert_eq!(five_m_only[0].value_num, Some(69.5));

    let one_h_only = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: now - Duration::days(30),
            to: now + Duration::minutes(1),
            resolution: Some("1h".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one_h_only.len(), 1);
    assert_eq!(one_h_only[0].resolution, "1h");
    assert_eq!(one_h_only[0].value_num, Some(67.0));

    // 3. Resolution = "auto": <=24h -> raw, <=14d -> 5m bucketed, >14d -> 1h bucketed
    let auto_24h = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: bucket_base - Duration::hours(1),
            to: bucket_base + Duration::hours(2),
            resolution: Some("auto".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(auto_24h.len(), 3);
    assert!(auto_24h.iter().all(|p| p.resolution == "raw"));

    let auto_5d = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: now - Duration::days(5),
            to: now,
            resolution: Some("auto".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(!auto_5d.is_empty());
    assert!(auto_5d.iter().all(|p| p.resolution == "5m"));

    let auto_30d = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: now - Duration::days(30),
            to: now,
            resolution: Some("auto".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(!auto_30d.is_empty());
    assert!(auto_30d.iter().all(|p| p.resolution == "1h"));

    // 4. Explicit bucket_minutes = 15 aggregates [70.0, 74.0] in first bucket and [76.0] in second.
    let bucketed_15m = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            resource_id: Some(res_a.id.as_uuid()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            bucket_minutes: Some(15),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(bucketed_15m.len(), 2);
    assert_eq!(bucketed_15m[0].value_num, Some(72.0));
    assert_eq!(bucketed_15m[0].min_num, Some(70.0));
    assert_eq!(bucketed_15m[0].max_num, Some(74.0));
    assert_eq!(bucketed_15m[0].sample_count, 2);
    assert_eq!(bucketed_15m[1].value_num, Some(76.0));
    assert_eq!(bucketed_15m[1].sample_count, 1);

    // 5. Multi-metric query (including legacy metric canonicalization)
    let multi = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metrics: vec!["current_temp_f".into(), "watts".into()],
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(multi.len(), 5);
    assert!(multi.iter().any(|p| p.metric == metrics::TEMP_F));
    assert!(multi.iter().any(|p| p.metric == metrics::POWER_W));

    // 6. Filters: resource_id, asset_id, provider_key
    let by_resource = store
        .query_telemetry_series(TelemetrySeriesQuery {
            resource_id: Some(res_b.id.as_uuid()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(by_resource.len(), 3);
    assert!(
        by_resource
            .iter()
            .all(|p| p.resource_id == Some(res_b.id.as_uuid()))
    );

    let by_asset = store
        .query_telemetry_series(TelemetrySeriesQuery {
            asset_id: Some("asset-b".into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(by_asset.len(), 3);
    assert!(
        by_asset
            .iter()
            .all(|p| p.asset_id.as_deref() == Some("asset-b"))
    );

    let by_provider = store
        .query_telemetry_series(TelemetrySeriesQuery {
            provider_key: Some("smart_outlets".into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(by_provider.len(), 3);

    // 7. Limit enforcement
    let limited = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::TEMP_F.into()),
            from: bucket_base - Duration::minutes(1),
            to: t_raw_3 + Duration::minutes(1),
            resolution: Some("raw".into()),
            limit: Some(2),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(limited.len(), 2);
    assert_eq!(limited[0].value_num, Some(70.0));
    assert_eq!(limited[1].value_num, Some(74.0));
}

#[tokio::test]
async fn downsample_and_prune_telemetry_rolls_up_buckets_and_deletes_superseded_rows() {
    let store = memory_store();
    let inst_id = IntegrationInstanceId::new();
    store
        .create_integration(
            inst_id,
            "smart_outlets".into(),
            "Rack".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();

    let res = store
        .upsert_resource_by_external_id(
            inst_id,
            "pdu-1".into(),
            "Rack PDU".into(),
            ResourceKind::Outlet,
            None,
            None,
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NotApplicable,
            vec![Capability::new(CapabilityKind::EnergyMonitoring)],
            json!({}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    let now = Utc::now()
        .date_naive()
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_utc();

    // Recent raw (<7d) -> preserved
    let recent_raw_ts = now - Duration::days(2);

    // Old raw (>7d, 10d ago) in two distinct 5-minute buckets:
    //   12:00 bucket: 50.0, 70.0 -> avg 60.0
    //   12:05 bucket: 80.0, 100.0 -> avg 90.0
    let day10 = (now - Duration::days(10))
        .date_naive()
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_utc();

    // Mid-age 5m (30d ago, <90d) -> preserved as 5m
    let mid_5m_ts = (now - Duration::days(30))
        .date_naive()
        .and_hms_opt(8, 15, 0)
        .unwrap()
        .and_utc();

    // Ancient 5m (>90d, 120d ago) in one 1h bucket (14:00): 30.0, 50.0 -> avg 40.0
    let day120 = (now - Duration::days(120))
        .date_naive()
        .and_hms_opt(14, 0, 0)
        .unwrap()
        .and_utc();

    // Retained 1h (200d ago, <365d) -> preserved
    let retained_1h_ts = (now - Duration::days(200))
        .date_naive()
        .and_hms_opt(9, 0, 0)
        .unwrap()
        .and_utc();

    // Expired 1h (400d ago, >365d) -> pruned
    let expired_1h_ts = (now - Duration::days(400))
        .date_naive()
        .and_hms_opt(9, 0, 0)
        .unwrap()
        .and_utc();

    let samples = vec![
        TelemetrySample::new(
            "smart_outlets",
            metrics::POWER_W,
            MetricValue::Number(100.0),
        )
        .with_ts(recent_raw_ts)
        .with_resource_id(res.id.as_uuid())
        .with_unit("W"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(50.0))
            .with_ts(day10 + Duration::minutes(1))
            .with_resource_id(res.id.as_uuid())
            .with_unit("W"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(70.0))
            .with_ts(day10 + Duration::minutes(3))
            .with_resource_id(res.id.as_uuid())
            .with_unit("W"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(80.0))
            .with_ts(day10 + Duration::minutes(6))
            .with_resource_id(res.id.as_uuid())
            .with_unit("W"),
        TelemetrySample::new(
            "smart_outlets",
            metrics::POWER_W,
            MetricValue::Number(100.0),
        )
        .with_ts(day10 + Duration::minutes(8))
        .with_resource_id(res.id.as_uuid())
        .with_unit("W"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(42.0))
            .with_ts(mid_5m_ts)
            .with_resource_id(res.id.as_uuid())
            .with_unit("W")
            .with_resolution("5m"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(30.0))
            .with_ts(day120 + Duration::minutes(5))
            .with_resource_id(res.id.as_uuid())
            .with_unit("W")
            .with_resolution("5m"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(50.0))
            .with_ts(day120 + Duration::minutes(25))
            .with_resource_id(res.id.as_uuid())
            .with_unit("W")
            .with_resolution("5m"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(25.0))
            .with_ts(retained_1h_ts)
            .with_resource_id(res.id.as_uuid())
            .with_unit("W")
            .with_resolution("1h"),
        TelemetrySample::new("smart_outlets", metrics::POWER_W, MetricValue::Number(10.0))
            .with_ts(expired_1h_ts)
            .with_resource_id(res.id.as_uuid())
            .with_unit("W")
            .with_resolution("1h"),
    ];

    assert_eq!(store.insert_telemetry_batch(samples).await.unwrap(), 10);

    let (upserted, deleted) = store
        .db()
        .run(move |conn| downsample_and_prune_telemetry_sync(conn, 7, 90, now))
        .await
        .unwrap();

    // Upserted: 2 five-minute buckets + 1 one-hour bucket = 3
    assert_eq!(upserted, 3);
    // Deleted: 4 old raw + 2 ancient 5m + 1 expired 1h = 7
    assert_eq!(deleted, 7);

    // Remaining raw rows: only the 1 recent raw sample
    let remaining_raw = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::POWER_W.into()),
            from: now - Duration::days(500),
            to: now + Duration::days(1),
            resolution: Some("raw".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(remaining_raw.len(), 1);
    assert_eq!(remaining_raw[0].value_num, Some(100.0));

    // Remaining 5m rows: 2 rolled-up buckets (60.0, 90.0) + 1 mid-age 5m (42.0); ancient 5m removed
    let remaining_5m = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::POWER_W.into()),
            from: now - Duration::days(500),
            to: now + Duration::days(1),
            resolution: Some("5m".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(remaining_5m.len(), 3);
    assert_eq!(remaining_5m[0].value_num, Some(42.0));
    assert_eq!(remaining_5m[1].value_num, Some(60.0));
    assert_eq!(remaining_5m[2].value_num, Some(90.0));

    // Remaining 1h rows: 1 retained 1h (25.0) + 1 rolled-up 1h (40.0); expired 1h removed
    let remaining_1h = store
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::POWER_W.into()),
            from: now - Duration::days(500),
            to: now + Duration::days(1),
            resolution: Some("1h".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(remaining_1h.len(), 2);
    assert_eq!(remaining_1h[0].value_num, Some(25.0));
    assert_eq!(remaining_1h[1].value_num, Some(40.0));

    // Also verify async wrapper `Store::downsample_and_prune_telemetry` runs cleanly as a no-op now.
    let (up2, del2) = store.downsample_and_prune_telemetry(7, 90).await.unwrap();
    assert_eq!((up2, del2), (0, 0));
}

#[tokio::test]
async fn stats_repo_aggregates_telemetry_points_and_structured_detection_kind() {
    let store = memory_store();
    let inst_cam = IntegrationInstanceId::new();
    let inst_net = IntegrationInstanceId::new();
    store
        .create_integration(
            inst_cam,
            "unifi_protect".into(),
            "NVR".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();
    store
        .create_integration(
            inst_net,
            "unifi_network".into(),
            "Gateway".into(),
            true,
            json!({}),
        )
        .await
        .unwrap();

    let cam = store
        .upsert_resource_by_external_id(
            inst_cam,
            "cam-porch".into(),
            "Porch Camera".into(),
            ResourceKind::Doorbell,
            Some("Ubiquiti".into()),
            Some("G4 Doorbell Pro".into()),
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NotApplicable,
            vec![Capability::new(CapabilityKind::Streamable)],
            json!({}),
            BTreeMap::new(),
        )
        .await
        .unwrap();
    let gateway = store
        .upsert_resource_by_external_id(
            inst_net,
            "gw-main".into(),
            "Main Gateway".into(),
            ResourceKind::NetworkDevice,
            None,
            None,
            None,
            ResourceHealth::Healthy,
            TrustState::Authorized,
            AppleHomeMode::NotApplicable,
            vec![Capability::new(CapabilityKind::NetworkGateway)],
            json!({}),
            BTreeMap::new(),
        )
        .await
        .unwrap();

    let today_mid = Utc::now()
        .date_naive()
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_utc();
    let yesterday_mid = today_mid - Duration::days(1);

    // Populate telemetry_points ONLY (zero house_observations rows) for climate, power, network,
    // and yesterday's telemetry-backed camera_detection_count points.
    let telemetry = vec![
        // Climate
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(68.0))
            .with_ts(today_mid),
        TelemetrySample::new("ecobee", metrics::TEMP_F, MetricValue::Number(72.0))
            .with_ts(today_mid + Duration::minutes(5)),
        TelemetrySample::new("ecobee", metrics::TARGET_TEMP_F, MetricValue::Number(70.0))
            .with_ts(today_mid),
        TelemetrySample::new("ecobee", metrics::TARGET_TEMP_F, MetricValue::Number(71.0))
            .with_ts(today_mid + Duration::minutes(5)),
        TelemetrySample::new("ecobee", metrics::HUMIDITY_PCT, MetricValue::Number(44.0))
            .with_ts(today_mid),
        TelemetrySample::new("ecobee", metrics::HUMIDITY_PCT, MetricValue::Number(46.0))
            .with_ts(today_mid + Duration::minutes(5)),
        TelemetrySample::new("ecobee", "hvac_state", MetricValue::Text("heating".into()))
            .with_ts(today_mid),
        TelemetrySample::new("ecobee", "hvac_state", MetricValue::Text("heating".into()))
            .with_ts(today_mid + Duration::minutes(1)),
        TelemetrySample::new("ecobee", "hvac_state", MetricValue::Text("cooling".into()))
            .with_ts(today_mid + Duration::minutes(2)),
        TelemetrySample::new("ecobee", "hvac_state", MetricValue::Text("idle".into()))
            .with_ts(today_mid + Duration::minutes(3)),
        // Power & Network
        TelemetrySample::new(
            "unifi_network",
            metrics::POWER_W,
            MetricValue::Number(100.0),
        )
        .with_ts(today_mid)
        .with_resource_id(gateway.id.as_uuid()),
        TelemetrySample::new(
            "unifi_network",
            metrics::POWER_W,
            MetricValue::Number(200.0),
        )
        .with_ts(today_mid + Duration::minutes(5))
        .with_resource_id(gateway.id.as_uuid()),
        TelemetrySample::new(
            "unifi_network",
            metrics::CONNECTED_CLIENTS,
            MetricValue::Number(18.0),
        )
        .with_ts(today_mid)
        .with_resource_id(gateway.id.as_uuid()),
        TelemetrySample::new(
            "unifi_network",
            metrics::CONNECTED_CLIENTS,
            MetricValue::Number(24.0),
        )
        .with_ts(today_mid + Duration::minutes(5))
        .with_resource_id(gateway.id.as_uuid()),
        TelemetrySample::new(
            "unifi_network",
            metrics::WAN_DOWN_MBPS,
            MetricValue::Number(450.0),
        )
        .with_ts(today_mid)
        .with_resource_id(gateway.id.as_uuid()),
        TelemetrySample::new(
            "unifi_network",
            metrics::LATENCY_MS,
            MetricValue::Number(12.0),
        )
        .with_ts(today_mid)
        .with_resource_id(gateway.id.as_uuid()),
        // Telemetry-backed camera detections on yesterday (with no domain_events on yesterday)
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(2.0),
        )
        .with_ts(yesterday_mid)
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "person"),
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(1.0),
        )
        .with_ts(yesterday_mid + Duration::minutes(1))
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "vehicle"),
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(3.0),
        )
        .with_ts(yesterday_mid + Duration::minutes(2))
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "package"),
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(1.0),
        )
        .with_ts(yesterday_mid + Duration::minutes(3))
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "animal"),
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(1.0),
        )
        .with_ts(yesterday_mid + Duration::minutes(4))
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "ring"),
        TelemetrySample::new(
            "unifi_protect",
            metrics::CAMERA_DETECTION_COUNT,
            MetricValue::Number(2.0),
        )
        .with_ts(yesterday_mid + Duration::minutes(5))
        .with_resource_id(cam.id.as_uuid())
        .with_tag("detection_kind", "motion"),
    ];
    assert_eq!(store.insert_telemetry_batch(telemetry).await.unwrap(), 22);

    // Structured DomainEvents on today:
    // Notice `ev_vehicle` includes `"person"` in free-text `summary` — structured `detection_kind`
    // MUST classify it as `vehicle` ONLY, not `person`!
    let mut ev_vehicle = DomainEvent::new(
        "smart.detected",
        "unifi_protect",
        Some(cam.id),
        json!({
            "detection_kind": "vehicle",
            "summary": "car arrived, not a person"
        }),
    );
    ev_vehicle.timestamp = today_mid;
    store.insert_event(&ev_vehicle).await.unwrap();

    let mut ev_multi = DomainEvent::new(
        "smart.detected",
        "unifi_protect",
        Some(cam.id),
        json!({
            "detection_kinds": ["person", "package"]
        }),
    );
    ev_multi.timestamp = today_mid + Duration::minutes(1);
    store.insert_event(&ev_multi).await.unwrap();

    let mut ev_animal = DomainEvent::new(
        "smart.detected",
        "unifi_protect",
        Some(cam.id),
        json!({"detection_kind": "animal"}),
    );
    ev_animal.timestamp = today_mid + Duration::minutes(2);
    store.insert_event(&ev_animal).await.unwrap();

    let mut ev_ring = DomainEvent::new(
        "smart.detected",
        "unifi_protect",
        Some(cam.id),
        json!({"detection_kind": "ring"}),
    );
    ev_ring.timestamp = today_mid + Duration::minutes(3);
    store.insert_event(&ev_ring).await.unwrap();

    // Confirm house_observations is completely empty.
    let obs_count = store
        .db()
        .run(|conn| {
            Ok(
                diesel::sql_query("SELECT COUNT(*) AS cnt FROM house_observations")
                    .get_result::<CountRow>(conn)?
                    .cnt,
            )
        })
        .await
        .unwrap();
    assert_eq!(obs_count, 0);

    let days_updated = store.refresh_stats_rollups(true).await.unwrap();
    assert_eq!(days_updated, 2);

    let start_day = yesterday_mid.format("%Y-%m-%d").to_string();
    let end_day = today_mid.format("%Y-%m-%d").to_string();
    let report = store
        .query_household_stats("7d".into(), start_day, end_day, today_mid.year())
        .await
        .unwrap();

    // Climate read from telemetry_points
    assert_eq!(report.climate.avg_temp_f, Some(70.0));
    assert_eq!(report.climate.min_temp_f, Some(68.0));
    assert_eq!(report.climate.max_temp_f, Some(72.0));
    assert_eq!(report.climate.avg_target_temp_f, Some(70.5));
    assert_eq!(report.climate.avg_humidity_pct, Some(45.0));
    assert_eq!(report.climate.hvac_heating_samples, 2);
    assert_eq!(report.climate.hvac_cooling_samples, 1);
    assert_eq!(report.climate.hvac_idle_samples, 1);
    assert_eq!(report.climate.hvac_active_pct, 75.0);

    // Power & Network read from telemetry_points
    assert_eq!(report.network.avg_poe_watts, Some(150.0));
    assert_eq!(report.network.peak_poe_watts, Some(200.0));
    assert!(report.network.estimated_poe_kwh.is_some());
    assert_eq!(report.network.peak_clients, 24);
    assert_eq!(report.network.network_events, 6);

    // Camera detections: yesterday (telemetry_points) + today (structured DomainEvent)
    // `person` = 2 (yesterday tp) + 1 (today ev_multi) = 3 (ev_vehicle's `"not a person"` is NOT counted!)
    assert_eq!(report.security.person, 3);
    assert_eq!(report.security.vehicle, 2);
    assert_eq!(report.security.package, 4);
    assert_eq!(report.security.animal, 2);
    assert_eq!(report.security.doorbell_rings, 2);
    assert_eq!(report.security.total_motion, 2);
}
