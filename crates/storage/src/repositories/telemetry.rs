use std::collections::BTreeMap;

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use diesel::prelude::*;
use diesel::sql_types::{BigInt, Double, Integer, Nullable, Text};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use sentinel_core::{MetricValue, TelemetrySample, canonicalize_metric_name};

use crate::pool::StorageResult;
use crate::schema::telemetry_points;

use super::{Store, parse_dt};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TelemetrySeriesQuery {
    pub metric: Option<String>,
    #[serde(default)]
    pub metrics: Vec<String>,
    pub resource_id: Option<Uuid>,
    pub asset_id: Option<String>,
    pub provider_key: Option<String>,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub resolution: Option<String>,
    pub bucket_minutes: Option<i64>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TelemetryPointRow {
    pub ts: DateTime<Utc>,
    pub metric: String,
    pub resolution: String,
    pub value_num: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
    pub min_num: Option<f64>,
    pub max_num: Option<f64>,
    pub sample_count: i64,
    pub resource_id: Option<Uuid>,
    pub asset_id: Option<String>,
    pub unit: Option<String>,
    pub tags: BTreeMap<String, String>,
}

#[derive(QueryableByName)]
struct RawTelemetryDbRow {
    #[diesel(sql_type = Text)]
    ts: String,
    #[diesel(sql_type = Text)]
    metric: String,
    #[diesel(sql_type = Text)]
    resolution: String,
    #[diesel(sql_type = Nullable<Double>)]
    value_num: Option<f64>,
    #[diesel(sql_type = Nullable<Text>)]
    value_text: Option<String>,
    #[diesel(sql_type = Nullable<Integer>)]
    value_bool: Option<i32>,
    #[diesel(sql_type = Nullable<Text>)]
    resource_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    asset_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    unit: Option<String>,
    #[diesel(sql_type = Text)]
    tags_json: String,
}

#[derive(QueryableByName)]
struct BucketedTelemetryDbRow {
    #[diesel(sql_type = Text)]
    bucket_ts: String,
    #[diesel(sql_type = Text)]
    metric: String,
    #[diesel(sql_type = Nullable<Double>)]
    value_num: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    min_num: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    max_num: Option<f64>,
    #[diesel(sql_type = BigInt)]
    sample_count: i64,
    #[diesel(sql_type = Nullable<Text>)]
    resource_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    asset_id: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    unit: Option<String>,
}

#[derive(Insertable)]
#[diesel(table_name = telemetry_points)]
struct NewTelemetryPoint<'a> {
    id: &'a str,
    ts: &'a str,
    resource_id: Option<&'a str>,
    asset_id: Option<&'a str>,
    integration_instance_id: Option<&'a str>,
    provider_key: &'a str,
    metric: &'a str,
    value_num: Option<f64>,
    value_text: Option<&'a str>,
    value_bool: Option<i32>,
    unit: Option<&'a str>,
    tags_json: &'a str,
    resolution: &'a str,
}

pub(crate) fn fmt_telemetry_ts(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Micros, true)
}

fn unix_epoch_subsec(dt: DateTime<Utc>) -> f64 {
    dt.timestamp() as f64 + f64::from(dt.timestamp_subsec_nanos()) / 1_000_000_000.0
}

pub fn insert_telemetry_batch_sync(
    conn: &mut SqliteConnection,
    samples: &[TelemetrySample],
) -> StorageResult<usize> {
    if samples.is_empty() {
        return Ok(0);
    }

    struct PreparedRow {
        id: String,
        ts: String,
        resource_id: Option<String>,
        asset_id: Option<String>,
        integration_instance_id: Option<String>,
        provider_key: String,
        metric: String,
        value_num: Option<f64>,
        value_text: Option<String>,
        value_bool: Option<i32>,
        unit: Option<String>,
        tags_json: String,
        resolution: String,
    }

    let mut prepared = Vec::with_capacity(samples.len());
    for s in samples {
        let metric = canonicalize_metric_name(&s.metric).into_owned();
        if metric.is_empty() {
            continue;
        }
        let (value_num, value_text, value_bool) = match &s.value {
            MetricValue::Number(v) => (v.is_finite().then_some(*v), None, None),
            MetricValue::Text(t) => (None, Some(t.clone()), None),
            MetricValue::Bool(b) => (None, None, Some(i32::from(*b))),
        };
        let tags_json = if s.tags.is_empty() {
            "{}".to_string()
        } else {
            serde_json::to_string(&s.tags)?
        };
        let resolution = if s.resolution.trim().is_empty() {
            "raw".to_string()
        } else {
            s.resolution.trim().to_string()
        };
        prepared.push(PreparedRow {
            id: if s.id.trim().is_empty() {
                Uuid::now_v7().to_string()
            } else {
                s.id.clone()
            },
            ts: fmt_telemetry_ts(s.ts),
            resource_id: s.resource_id.map(|id| id.to_string()),
            asset_id: s.asset_id.clone(),
            integration_instance_id: s.integration_instance_id.map(|id| id.to_string()),
            provider_key: s.provider_key.clone(),
            metric,
            value_num,
            value_text,
            value_bool,
            unit: s.unit.clone(),
            tags_json,
            resolution,
        });
    }

    if prepared.is_empty() {
        return Ok(0);
    }

    conn.transaction(|tx| {
        let mut inserted = 0usize;
        for chunk in prepared.chunks(100) {
            let batch: Vec<NewTelemetryPoint<'_>> = chunk
                .iter()
                .map(|r| NewTelemetryPoint {
                    id: &r.id,
                    ts: &r.ts,
                    resource_id: r.resource_id.as_deref(),
                    asset_id: r.asset_id.as_deref(),
                    integration_instance_id: r.integration_instance_id.as_deref(),
                    provider_key: &r.provider_key,
                    metric: &r.metric,
                    value_num: r.value_num,
                    value_text: r.value_text.as_deref(),
                    value_bool: r.value_bool,
                    unit: r.unit.as_deref(),
                    tags_json: &r.tags_json,
                    resolution: &r.resolution,
                })
                .collect();
            inserted += diesel::insert_or_ignore_into(telemetry_points::table)
                .values(&batch)
                .execute(tx)?;
        }
        Ok(inserted)
    })
}

pub fn query_telemetry_series_sync(
    conn: &mut SqliteConnection,
    query: &TelemetrySeriesQuery,
) -> StorageResult<Vec<TelemetryPointRow>> {
    let mut metrics = Vec::new();
    if let Some(m) = query.metric.as_deref() {
        let canon = canonicalize_metric_name(m).into_owned();
        if !canon.is_empty() {
            metrics.push(canon);
        }
    }
    for m in &query.metrics {
        let canon = canonicalize_metric_name(m).into_owned();
        if !canon.is_empty() && !metrics.contains(&canon) {
            metrics.push(canon);
        }
    }

    let span = query.to - query.from;
    let req_res = query
        .resolution
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let explicit_bucket = query.bucket_minutes.filter(|&b| b > 0);

    let (allowed_resolutions, bucket_minutes, output_resolution): (&[&str], Option<i64>, &str) =
        match req_res.as_str() {
            "raw" => (&["raw"], explicit_bucket, "raw"),
            "5m" => (&["5m"], explicit_bucket, "5m"),
            "1h" => (&["1h"], explicit_bucket, "1h"),
            _ => {
                if span <= Duration::hours(24) {
                    (&["raw"], explicit_bucket, "raw")
                } else if span <= Duration::days(14) {
                    (&["raw", "5m"], Some(explicit_bucket.unwrap_or(5)), "5m")
                } else {
                    (
                        &["raw", "5m", "1h"],
                        Some(explicit_bucket.unwrap_or(60)),
                        "1h",
                    )
                }
            }
        };

    let limit = query.limit.unwrap_or(1000).clamp(1, 5000) as i64;
    let from_idx = (query.from - Duration::seconds(1))
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    let to_idx = format!(
        "{}Z",
        (query.to + Duration::seconds(1)).format("%Y-%m-%dT%H:%M:%S")
    );
    let from_epoch = unix_epoch_subsec(query.from);
    let to_epoch = unix_epoch_subsec(query.to);

    if let Some(bucket_mins) = bucket_minutes {
        let bucket_secs = bucket_mins.max(1) * 60;
        let mut q = diesel::sql_query(
            "SELECT \
                strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(unixepoch(ts) AS INTEGER) / ?) * ?, 'unixepoch') AS bucket_ts, \
                metric, \
                AVG(value_num) AS value_num, \
                MIN(value_num) AS min_num, \
                MAX(value_num) AS max_num, \
                COUNT(*) AS sample_count, \
                resource_id, \
                MAX(asset_id) AS asset_id, \
                MAX(unit) AS unit \
             FROM telemetry_points \
             WHERE ts >= ? AND ts <= ? \
               AND unixepoch(ts, 'subsec') >= ? AND unixepoch(ts, 'subsec') <= ?",
        )
        .into_boxed::<diesel::sqlite::Sqlite>()
        .bind::<BigInt, _>(bucket_secs)
        .bind::<BigInt, _>(bucket_secs)
        .bind::<Text, _>(&from_idx)
        .bind::<Text, _>(&to_idx)
        .bind::<Double, _>(from_epoch)
        .bind::<Double, _>(to_epoch);

        q = apply_common_filters(
            q,
            &metrics,
            allowed_resolutions,
            query.resource_id,
            query.asset_id.as_deref(),
            query.provider_key.as_deref(),
        );
        q = q
            .sql(" GROUP BY bucket_ts, metric, resource_id ORDER BY bucket_ts ASC LIMIT ?")
            .bind::<BigInt, _>(limit);

        let rows: Vec<BucketedTelemetryDbRow> = q.load(conn)?;
        return Ok(rows
            .into_iter()
            .map(|r| TelemetryPointRow {
                ts: parse_dt(&r.bucket_ts),
                metric: r.metric,
                resolution: output_resolution.to_string(),
                value_num: r.value_num,
                value_text: None,
                value_bool: None,
                min_num: r.min_num,
                max_num: r.max_num,
                sample_count: r.sample_count,
                resource_id: r
                    .resource_id
                    .as_deref()
                    .and_then(|s| Uuid::parse_str(s).ok()),
                asset_id: r.asset_id,
                unit: r.unit,
                tags: BTreeMap::new(),
            })
            .collect());
    }

    let mut q = diesel::sql_query(
        "SELECT \
            ts, metric, resolution, value_num, value_text, value_bool, \
            resource_id, asset_id, unit, tags_json \
         FROM telemetry_points \
         WHERE ts >= ? AND ts <= ? \
           AND unixepoch(ts, 'subsec') >= ? AND unixepoch(ts, 'subsec') <= ?",
    )
    .into_boxed::<diesel::sqlite::Sqlite>()
    .bind::<Text, _>(&from_idx)
    .bind::<Text, _>(&to_idx)
    .bind::<Double, _>(from_epoch)
    .bind::<Double, _>(to_epoch);

    q = apply_common_filters(
        q,
        &metrics,
        allowed_resolutions,
        query.resource_id,
        query.asset_id.as_deref(),
        query.provider_key.as_deref(),
    );
    q = q
        .sql(" ORDER BY unixepoch(ts, 'subsec') ASC LIMIT ?")
        .bind::<BigInt, _>(limit);

    let rows: Vec<RawTelemetryDbRow> = q.load(conn)?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let tags: BTreeMap<String, String> =
                serde_json::from_str(&r.tags_json).unwrap_or_default();
            TelemetryPointRow {
                ts: parse_dt(&r.ts),
                metric: r.metric,
                resolution: r.resolution,
                value_num: r.value_num,
                value_text: r.value_text,
                value_bool: r.value_bool.map(|v| v != 0),
                min_num: r.value_num,
                max_num: r.value_num,
                sample_count: 1,
                resource_id: r
                    .resource_id
                    .as_deref()
                    .and_then(|s| Uuid::parse_str(s).ok()),
                asset_id: r.asset_id,
                unit: r.unit,
                tags,
            }
        })
        .collect())
}

fn apply_common_filters<'a>(
    mut q: diesel::query_builder::BoxedSqlQuery<
        'a,
        diesel::sqlite::Sqlite,
        diesel::query_builder::SqlQuery,
    >,
    metrics: &[String],
    allowed_resolutions: &[&'a str],
    resource_id: Option<Uuid>,
    asset_id: Option<&'a str>,
    provider_key: Option<&'a str>,
) -> diesel::query_builder::BoxedSqlQuery<'a, diesel::sqlite::Sqlite, diesel::query_builder::SqlQuery>
{
    if !allowed_resolutions.is_empty() {
        q = q.sql(" AND resolution IN (");
        for (idx, res) in allowed_resolutions.iter().enumerate() {
            if idx > 0 {
                q = q.sql(", ");
            }
            q = q.sql("?").bind::<Text, _>(*res);
        }
        q = q.sql(")");
    }

    if !metrics.is_empty() {
        q = q.sql(" AND metric IN (");
        for (idx, m) in metrics.iter().enumerate() {
            if idx > 0 {
                q = q.sql(", ");
            }
            q = q.sql("?").bind::<Text, _>(m.clone());
        }
        q = q.sql(")");
    }

    if let Some(rid) = resource_id {
        q = q
            .sql(" AND resource_id = ?")
            .bind::<Text, _>(rid.to_string());
    }
    if let Some(aid) = asset_id {
        q = q.sql(" AND asset_id = ?").bind::<Text, _>(aid);
    }
    if let Some(pk) = provider_key {
        q = q.sql(" AND provider_key = ?").bind::<Text, _>(pk);
    }

    q
}

/// Downsamples `raw` -> `5m` (older than `raw_retention_days`), `5m` -> `1h` (older than
/// `five_min_retention_days`), and prunes `1h` rows older than 365 days.
/// Returns `(upserted_buckets, deleted_rows)`.
pub fn downsample_and_prune_telemetry_sync(
    conn: &mut SqliteConnection,
    raw_retention_days: i64,
    five_min_retention_days: i64,
    now: DateTime<Utc>,
) -> StorageResult<(usize, usize)> {
    let raw_cutoff_dt = now - Duration::days(raw_retention_days.max(1));
    let five_min_cutoff_dt = now - Duration::days(five_min_retention_days.max(1));
    let one_hour_cutoff_dt = now - Duration::days(365.max(five_min_retention_days));

    let raw_cutoff_epoch = unix_epoch_subsec(raw_cutoff_dt);
    let five_min_cutoff_epoch = unix_epoch_subsec(five_min_cutoff_dt);
    let one_hour_cutoff_epoch = unix_epoch_subsec(one_hour_cutoff_dt);

    conn.transaction(|tx| {
        let upserted_5m = diesel::sql_query(
            "INSERT INTO telemetry_points ( \
                id, ts, resource_id, asset_id, integration_instance_id, \
                provider_key, metric, value_num, value_text, value_bool, \
                unit, tags_json, resolution \
             ) \
             SELECT \
                '5m:' || (strftime('%Y-%m-%dT%H:', ts) || printf('%02d:00.000000Z', (CAST(strftime('%M', ts) AS INTEGER) / 5) * 5)) \
                    || ':' || COALESCE(resource_id, '') || ':' || COALESCE(asset_id, '') || ':' || provider_key || ':' || metric, \
                strftime('%Y-%m-%dT%H:', ts) || printf('%02d:00.000000Z', (CAST(strftime('%M', ts) AS INTEGER) / 5) * 5), \
                resource_id, \
                asset_id, \
                MAX(integration_instance_id), \
                provider_key, \
                metric, \
                AVG(value_num), \
                NULL, \
                NULL, \
                MAX(unit), \
                '{}', \
                '5m' \
             FROM telemetry_points \
             WHERE resolution = 'raw' \
               AND value_num IS NOT NULL \
               AND unixepoch(ts, 'subsec') < ? \
             GROUP BY \
                strftime('%Y-%m-%dT%H:', ts) || printf('%02d:00.000000Z', (CAST(strftime('%M', ts) AS INTEGER) / 5) * 5), \
                resource_id, \
                asset_id, \
                provider_key, \
                metric \
             ON CONFLICT(id) DO UPDATE SET \
                value_num = (COALESCE(telemetry_points.value_num, excluded.value_num) + excluded.value_num) / 2.0",
        )
        .bind::<Double, _>(raw_cutoff_epoch)
        .execute(tx)?;

        let deleted_raw = diesel::sql_query(
            "DELETE FROM telemetry_points WHERE resolution = 'raw' AND unixepoch(ts, 'subsec') < ?",
        )
        .bind::<Double, _>(raw_cutoff_epoch)
        .execute(tx)?;

        let upserted_1h = diesel::sql_query(
            "INSERT INTO telemetry_points ( \
                id, ts, resource_id, asset_id, integration_instance_id, \
                provider_key, metric, value_num, value_text, value_bool, \
                unit, tags_json, resolution \
             ) \
             SELECT \
                '1h:' || strftime('%Y-%m-%dT%H:00:00.000000Z', ts) \
                    || ':' || COALESCE(resource_id, '') || ':' || COALESCE(asset_id, '') || ':' || provider_key || ':' || metric, \
                strftime('%Y-%m-%dT%H:00:00.000000Z', ts), \
                resource_id, \
                asset_id, \
                MAX(integration_instance_id), \
                provider_key, \
                metric, \
                AVG(value_num), \
                NULL, \
                NULL, \
                MAX(unit), \
                '{}', \
                '1h' \
             FROM telemetry_points \
             WHERE resolution = '5m' \
               AND value_num IS NOT NULL \
               AND unixepoch(ts, 'subsec') < ? \
             GROUP BY \
                strftime('%Y-%m-%dT%H:00:00.000000Z', ts), \
                resource_id, \
                asset_id, \
                provider_key, \
                metric \
             ON CONFLICT(id) DO UPDATE SET \
                value_num = (COALESCE(telemetry_points.value_num, excluded.value_num) + excluded.value_num) / 2.0",
        )
        .bind::<Double, _>(five_min_cutoff_epoch)
        .execute(tx)?;

        let deleted_5m = diesel::sql_query(
            "DELETE FROM telemetry_points WHERE resolution = '5m' AND unixepoch(ts, 'subsec') < ?",
        )
        .bind::<Double, _>(five_min_cutoff_epoch)
        .execute(tx)?;

        let deleted_1h = diesel::sql_query(
            "DELETE FROM telemetry_points WHERE resolution = '1h' AND unixepoch(ts, 'subsec') < ?",
        )
        .bind::<Double, _>(one_hour_cutoff_epoch)
        .execute(tx)?;

        Ok((upserted_5m + upserted_1h, deleted_raw + deleted_5m + deleted_1h))
    })
}

impl Store {
    pub async fn insert_telemetry_batch(
        &self,
        samples: Vec<TelemetrySample>,
    ) -> StorageResult<usize> {
        if samples.is_empty() {
            return Ok(0);
        }
        self.db
            .run(move |conn| insert_telemetry_batch_sync(conn, &samples))
            .await
    }

    pub async fn query_telemetry_series(
        &self,
        query: TelemetrySeriesQuery,
    ) -> StorageResult<Vec<TelemetryPointRow>> {
        self.db
            .run(move |conn| query_telemetry_series_sync(conn, &query))
            .await
    }

    pub async fn downsample_and_prune_telemetry(
        &self,
        raw_retention_days: i64,
        five_min_retention_days: i64,
    ) -> StorageResult<(usize, usize)> {
        let now = Utc::now();
        self.db
            .run(move |conn| {
                downsample_and_prune_telemetry_sync(
                    conn,
                    raw_retention_days,
                    five_min_retention_days,
                    now,
                )
            })
            .await
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::crypto::{MasterKey, SecretBox};
    use crate::pool::{Database, DatabaseConfig};
    use chrono::Datelike;
    use diesel::connection::SimpleConnection;
    use sentinel_core::{
        AppleHomeMode, Capability, CapabilityKind, DomainEvent, HouseAsset, HouseObservation,
        IntegrationInstanceId, ResourceHealth, ResourceKind, TrustState,
    };
    use serde_json::json;

    fn test_store() -> Store {
        let db = Database::open(&DatabaseConfig::in_memory()).unwrap();
        let secrets = SecretBox::new(MasterKey::generate());
        Store::new(db, secrets)
    }

    #[tokio::test]
    async fn telemetry_batch_query_bucketing_and_downsampling() {
        let store = test_store();
        let inst_id = IntegrationInstanceId::new();
        store
            .create_integration(
                inst_id,
                "smart_outlets".into(),
                "Lab Plug".into(),
                true,
                json!({}),
            )
            .await
            .unwrap();

        let res = store
            .upsert_resource_by_external_id(
                inst_id,
                "plug-1".into(),
                "Desk Wattmeter".into(),
                ResourceKind::Outlet,
                None,
                None,
                None,
                ResourceHealth::Healthy,
                TrustState::Authorized,
                AppleHomeMode::NotApplicable,
                vec![Capability::new(CapabilityKind::EnergyMonitoring)],
                json!({"power_w": 120.0}),
                BTreeMap::new(),
            )
            .await
            .unwrap();

        let now = Utc::now();
        let day10_base = (now - Duration::days(10))
            .date_naive()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc();
        let t_recent_1 = now - Duration::minutes(10);
        let t_recent_2 = now - Duration::minutes(5);
        let t_old_raw_1 = day10_base + Duration::minutes(1);
        let t_old_raw_2 = day10_base + Duration::minutes(2);
        let t_ancient_5m = now - Duration::days(120);
        let t_expired_1h = now - Duration::days(400);

        let samples = vec![
            TelemetrySample::new("smart_outlets", "poe_watts", MetricValue::Number(100.0))
                .with_ts(t_recent_1)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W"),
            TelemetrySample::new("smart_outlets", "power_w", MetricValue::Number(200.0))
                .with_ts(t_recent_2)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W"),
            TelemetrySample::new("smart_outlets", "power_w", MetricValue::Number(50.0))
                .with_ts(t_old_raw_1)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W"),
            TelemetrySample::new("smart_outlets", "power_w", MetricValue::Number(70.0))
                .with_ts(t_old_raw_2)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W"),
            TelemetrySample::new("smart_outlets", "power_w", MetricValue::Number(40.0))
                .with_ts(t_ancient_5m)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W")
                .with_resolution("5m"),
            TelemetrySample::new("smart_outlets", "power_w", MetricValue::Number(10.0))
                .with_ts(t_expired_1h)
                .with_resource_id(res.id.as_uuid())
                .with_integration_instance_id(inst_id.as_uuid())
                .with_unit("W")
                .with_resolution("1h"),
        ];

        let inserted = store.insert_telemetry_batch(samples).await.unwrap();
        assert_eq!(inserted, 6);

        // Query 24h raw (auto -> raw)
        let recent = store
            .query_telemetry_series(TelemetrySeriesQuery {
                metric: Some("poe_watts".into()), // canonicalized to power_w
                resource_id: Some(res.id.as_uuid()),
                from: now - Duration::hours(24),
                to: now + Duration::minutes(1),
                resolution: Some("auto".into()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].value_num, Some(100.0));
        assert_eq!(recent[1].value_num, Some(200.0));

        // Explicit bucket_minutes on raw
        let bucketed = store
            .query_telemetry_series(TelemetrySeriesQuery {
                metric: Some("power_w".into()),
                resource_id: Some(res.id.as_uuid()),
                from: now - Duration::hours(24),
                to: now + Duration::minutes(1),
                resolution: Some("raw".into()),
                bucket_minutes: Some(60),
                ..Default::default()
            })
            .await
            .unwrap();
        assert!(!bucketed.is_empty());
        assert!(bucketed.iter().any(|p| p.sample_count >= 1));

        // Downsample & prune
        let (upserted, deleted) = store
            .db()
            .run(move |conn| downsample_and_prune_telemetry_sync(conn, 7, 90, now))
            .await
            .unwrap();
        assert!(upserted >= 2); // 5m bucket + 1h bucket
        assert!(deleted >= 4); // 2 old raw + 1 ancient 5m + 1 expired 1h

        // Verify 5m row exists from old raw samples with average (50+70)/2 = 60
        let five_m = store
            .query_telemetry_series(TelemetrySeriesQuery {
                metric: Some("power_w".into()),
                from: now - Duration::days(11),
                to: now - Duration::days(9),
                resolution: Some("5m".into()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(five_m.len(), 1);
        assert_eq!(five_m[0].value_num, Some(60.0));

        // Verify 1h row exists from ancient 5m sample, and expired 1h was pruned
        let one_h = store
            .query_telemetry_series(TelemetrySeriesQuery {
                metric: Some("power_w".into()),
                from: now - Duration::days(500),
                to: now - Duration::days(100),
                resolution: Some("1h".into()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(one_h.len(), 1);
        assert_eq!(one_h[0].value_num, Some(40.0));
    }

    #[tokio::test]
    async fn observation_mirror_and_migration_backfill_and_stats_rollup() {
        let store = test_store();
        let now = Utc::now();

        store.ensure_default_house_systems().await.unwrap();

        let asset = HouseAsset {
            id: "asset-thermostat".into(),
            source_record_id: None,
            source_id: None,
            system_id: "sys-hvac".into(),
            category: "thermostat".into(),
            location_id: None,
            location_text: Some("Hallway".into()),
            name: "Main Thermostat".into(),
            purpose: None,
            manufacturer: None,
            model: None,
            candidate_model: None,
            serial: None,
            identification_status: "verified".into(),
            equipment_status: "active".into(),
            connectivity_status: "connected".into(),
            linked_resource_id: None,
            install_date: None,
            sentinel_notes: vec![],
            configuration_notes: vec![],
            extra_fields: json!({}),
            field_provenance: BTreeMap::new(),
            import_conflicts: vec![],
            created_at: now,
            updated_at: now,
        };
        store.upsert_house_asset(&asset).await.unwrap();

        // Insert an observation with a dangling resource_id in metadata (should still mirror cleanly!)
        let obs = HouseObservation {
            id: "obs-test-1".into(),
            asset_id: "asset-thermostat".into(),
            metric: "current_temp_f".into(),
            value: json!(71.5),
            unit: Some("°F".into()),
            source: "ecobee".into(),
            quality: "live".into(),
            observed_at: now,
            stale: false,
            metadata: json!({"resource_id": Uuid::new_v4().to_string()}),
        };
        store.insert_house_observation(&obs).await.unwrap();

        let obs_target = HouseObservation {
            id: "obs-test-2".into(),
            asset_id: "asset-thermostat".into(),
            metric: "target_temp_f".into(),
            value: json!(70.0),
            unit: Some("°F".into()),
            source: "ecobee".into(),
            quality: "live".into(),
            observed_at: now,
            stale: false,
            metadata: json!({}),
        };
        store.insert_house_observation(&obs_target).await.unwrap();

        let points = store
            .query_telemetry_series(TelemetrySeriesQuery {
                metric: Some("temp_f".into()),
                asset_id: Some("asset-thermostat".into()),
                from: now - Duration::hours(1),
                to: now + Duration::minutes(1),
                resolution: Some("raw".into()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].value_num, Some(71.5));

        // Insert a structured detection event and verify stats_repo aggregates it cleanly
        let det_event = DomainEvent::new(
            "smart.detected",
            "camera_nvr",
            None,
            json!({"detection_kind": "package", "note": "box at porch"}),
        );
        store.insert_event(&det_event).await.unwrap();

        // Delete house_observations to prove stats_repo reads from telemetry_points!
        store
            .db()
            .run(|conn| {
                conn.batch_execute("DELETE FROM house_observations;")?;
                Ok(())
            })
            .await
            .unwrap();

        let days = store.refresh_stats_rollups(true).await.unwrap();
        assert!(days >= 1);

        let today = now.format("%Y-%m-%d").to_string();
        let report = store
            .query_household_stats("7d".into(), today.clone(), today, now.year())
            .await
            .unwrap();
        assert_eq!(report.climate.avg_temp_f, Some(71.5));
        assert_eq!(report.climate.avg_target_temp_f, Some(70.0));
        assert_eq!(report.security.package, 1);
    }

    #[tokio::test]
    async fn update_resource_state_does_not_mutate_lifx_metadata() {
        let store = test_store();
        let inst_id = IntegrationInstanceId::new();
        store
            .create_integration(inst_id, "lifx".into(), "Lights".into(), true, json!({}))
            .await
            .unwrap();

        let mut meta = BTreeMap::new();
        meta.insert("lifx_ip".into(), json!("192.168.1.50"));
        meta.insert("lifx_serial".into(), json!("d073d5112233"));
        let res = store
            .upsert_resource_by_external_id(
                inst_id,
                "d073d5112233".into(),
                "Desk Bulb".into(),
                ResourceKind::Light,
                Some("LIFX".into()),
                None,
                None,
                ResourceHealth::Healthy,
                TrustState::Authorized,
                AppleHomeMode::NativeDirect,
                vec![Capability::new(CapabilityKind::Switchable)],
                json!({"on": true, "ip": "192.168.1.50"}),
                meta,
            )
            .await
            .unwrap();

        let updated = store
            .update_resource_state(res.id, json!({"ip": "192.168.1.99"}), None)
            .await
            .unwrap();
        assert_eq!(updated.state["ip"], "192.168.1.99");
        // Storage layer is provider-agnostic and leaves metadata untouched
        assert_eq!(
            updated.metadata.get("lifx_ip").and_then(|v| v.as_str()),
            Some("192.168.1.50")
        );
    }
}
