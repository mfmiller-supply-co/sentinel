//! SQLite storage repository for Sentinel's native Uptime Monitor & Household Status Board.

use chrono::{DateTime, Duration, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{uptime_checks, uptime_monitors};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UptimeMonitorRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub group_name: String,
    pub kind: String,
    pub target: String,
    pub sni_host: Option<String>,
    pub interval_secs: i32,
    pub retries: i32,
    pub timeout_ms: i32,
    pub ignore_tls: bool,
    pub check_tls_expiry_days: Option<i32>,
    pub push_token_hash: Option<String>,
    pub heartbeat_ttl_secs: Option<i32>,
    pub enabled: bool,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UptimeCheckRecord {
    pub id: i32,
    pub monitor_id: String,
    pub status: String,
    pub latency_ms: Option<i32>,
    pub status_code: Option<i32>,
    pub tls_days_remaining: Option<i32>,
    pub message: Option<String>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewUptimeCheck {
    pub monitor_id: String,
    pub status: String,
    pub latency_ms: Option<i32>,
    pub status_code: Option<i32>,
    pub tls_days_remaining: Option<i32>,
    pub message: Option<String>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UptimeWindowStats {
    pub uptime_24h_pct: Option<f64>,
    pub uptime_7d_pct: Option<f64>,
    pub uptime_30d_pct: Option<f64>,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = uptime_monitors)]
struct UptimeMonitorRow {
    id: String,
    slug: String,
    name: String,
    group_name: String,
    kind: String,
    target: String,
    sni_host: Option<String>,
    interval_secs: i32,
    retries: i32,
    timeout_ms: i32,
    ignore_tls: i32,
    check_tls_expiry_days: Option<i32>,
    push_token_hash: Option<String>,
    heartbeat_ttl_secs: Option<i32>,
    enabled: i32,
    sort_order: i32,
    created_at: String,
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = uptime_checks)]
struct UptimeCheckRow {
    id: i32,
    monitor_id: String,
    status: String,
    latency_ms: Option<i32>,
    status_code: Option<i32>,
    tls_days_remaining: Option<i32>,
    message: Option<String>,
    checked_at: String,
}

#[derive(Insertable)]
#[diesel(table_name = uptime_checks)]
struct InsertUptimeCheckRow {
    monitor_id: String,
    status: String,
    latency_ms: Option<i32>,
    status_code: Option<i32>,
    tls_days_remaining: Option<i32>,
    message: Option<String>,
    checked_at: String,
}

fn parse_dt(raw: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(raw)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

impl From<UptimeMonitorRow> for UptimeMonitorRecord {
    fn from(r: UptimeMonitorRow) -> Self {
        Self {
            id: r.id,
            slug: r.slug,
            name: r.name,
            group_name: r.group_name,
            kind: r.kind,
            target: r.target,
            sni_host: r.sni_host,
            interval_secs: r.interval_secs,
            retries: r.retries,
            timeout_ms: r.timeout_ms,
            ignore_tls: r.ignore_tls != 0,
            check_tls_expiry_days: r.check_tls_expiry_days,
            push_token_hash: r.push_token_hash,
            heartbeat_ttl_secs: r.heartbeat_ttl_secs,
            enabled: r.enabled != 0,
            sort_order: r.sort_order,
            created_at: parse_dt(&r.created_at),
        }
    }
}

impl From<UptimeCheckRow> for UptimeCheckRecord {
    fn from(r: UptimeCheckRow) -> Self {
        Self {
            id: r.id,
            monitor_id: r.monitor_id,
            status: r.status,
            latency_ms: r.latency_ms,
            status_code: r.status_code,
            tls_days_remaining: r.tls_days_remaining,
            message: r.message,
            checked_at: parse_dt(&r.checked_at),
        }
    }
}

impl Store {
    pub async fn list_uptime_monitors(&self) -> StorageResult<Vec<UptimeMonitorRecord>> {
        self.db
            .run(|conn| {
                let rows = uptime_monitors::table
                    .order((
                        uptime_monitors::sort_order.asc(),
                        uptime_monitors::group_name.asc(),
                        uptime_monitors::name.asc(),
                    ))
                    .select(UptimeMonitorRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(UptimeMonitorRecord::from).collect())
            })
            .await
    }

    pub async fn get_uptime_monitor(
        &self,
        id: String,
    ) -> StorageResult<Option<UptimeMonitorRecord>> {
        self.db
            .run(move |conn| {
                let row = uptime_monitors::table
                    .filter(uptime_monitors::id.eq(id))
                    .select(UptimeMonitorRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(UptimeMonitorRecord::from))
            })
            .await
    }

    pub async fn get_uptime_monitor_by_slug(
        &self,
        slug: String,
    ) -> StorageResult<Option<UptimeMonitorRecord>> {
        self.db
            .run(move |conn| {
                let row = uptime_monitors::table
                    .filter(uptime_monitors::slug.eq(slug))
                    .select(UptimeMonitorRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(UptimeMonitorRecord::from))
            })
            .await
    }

    pub async fn get_uptime_monitor_by_token_hash(
        &self,
        hash: String,
    ) -> StorageResult<Option<UptimeMonitorRecord>> {
        self.db
            .run(move |conn| {
                let row = uptime_monitors::table
                    .filter(uptime_monitors::push_token_hash.eq(hash))
                    .select(UptimeMonitorRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(UptimeMonitorRecord::from))
            })
            .await
    }

    pub async fn upsert_uptime_monitor(
        &self,
        rec: UptimeMonitorRecord,
    ) -> StorageResult<UptimeMonitorRecord> {
        let out = rec.clone();
        self.db
            .run(move |conn| {
                let row = UptimeMonitorRow {
                    id: rec.id,
                    slug: rec.slug,
                    name: rec.name,
                    group_name: rec.group_name,
                    kind: rec.kind,
                    target: rec.target,
                    sni_host: rec.sni_host,
                    interval_secs: rec.interval_secs,
                    retries: rec.retries,
                    timeout_ms: rec.timeout_ms,
                    ignore_tls: i32::from(rec.ignore_tls),
                    check_tls_expiry_days: rec.check_tls_expiry_days,
                    push_token_hash: rec.push_token_hash,
                    heartbeat_ttl_secs: rec.heartbeat_ttl_secs,
                    enabled: i32::from(rec.enabled),
                    sort_order: rec.sort_order,
                    created_at: rec.created_at.to_rfc3339(),
                };
                diesel::replace_into(uptime_monitors::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn delete_uptime_monitor(&self, id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n = diesel::delete(uptime_monitors::table.filter(uptime_monitors::id.eq(id)))
                    .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn insert_uptime_check(
        &self,
        check: NewUptimeCheck,
    ) -> StorageResult<UptimeCheckRecord> {
        self.db
            .run(move |conn| {
                let row = InsertUptimeCheckRow {
                    monitor_id: check.monitor_id.clone(),
                    status: check.status,
                    latency_ms: check.latency_ms,
                    status_code: check.status_code,
                    tls_days_remaining: check.tls_days_remaining,
                    message: check.message,
                    checked_at: check.checked_at.to_rfc3339(),
                };
                diesel::insert_into(uptime_checks::table)
                    .values(&row)
                    .execute(conn)?;
                let inserted = uptime_checks::table
                    .filter(uptime_checks::monitor_id.eq(check.monitor_id))
                    .order(uptime_checks::id.desc())
                    .select(UptimeCheckRow::as_select())
                    .first(conn)?;
                Ok(UptimeCheckRecord::from(inserted))
            })
            .await
    }

    pub async fn list_recent_uptime_checks(
        &self,
        monitor_id: String,
        limit: i64,
    ) -> StorageResult<Vec<UptimeCheckRecord>> {
        self.db
            .run(move |conn| {
                let rows = uptime_checks::table
                    .filter(uptime_checks::monitor_id.eq(monitor_id))
                    .order(uptime_checks::checked_at.desc())
                    .limit(limit.clamp(1, 500))
                    .select(UptimeCheckRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(UptimeCheckRecord::from).collect())
            })
            .await
    }

    pub async fn compute_uptime_window_stats(
        &self,
        monitor_id: String,
    ) -> StorageResult<UptimeWindowStats> {
        self.db
            .run(move |conn| {
                let now = Utc::now();
                let cutoff_30d = (now - Duration::days(30)).to_rfc3339();
                let cutoff_7d = (now - Duration::days(7)).to_rfc3339();
                let cutoff_24h = (now - Duration::hours(24)).to_rfc3339();

                let rows: Vec<(String, String)> = uptime_checks::table
                    .filter(uptime_checks::monitor_id.eq(monitor_id))
                    .filter(uptime_checks::checked_at.ge(&cutoff_30d))
                    .select((uptime_checks::status, uptime_checks::checked_at))
                    .load(conn)?;

                let mut tot_24 = 0u64;
                let mut ok_24 = 0u64;
                let mut tot_7 = 0u64;
                let mut ok_7 = 0u64;
                let mut tot_30 = 0u64;
                let mut ok_30 = 0u64;

                for (status, ts) in rows {
                    let is_ok = status != "down";
                    tot_30 += 1;
                    if is_ok {
                        ok_30 += 1;
                    }
                    if ts >= cutoff_7d {
                        tot_7 += 1;
                        if is_ok {
                            ok_7 += 1;
                        }
                    }
                    if ts >= cutoff_24h {
                        tot_24 += 1;
                        if is_ok {
                            ok_24 += 1;
                        }
                    }
                }

                let pct = |ok: u64, tot: u64| -> Option<f64> {
                    if tot == 0 {
                        None
                    } else {
                        Some(((ok as f64 / tot as f64) * 10_000.0).round() / 100.0)
                    }
                };

                Ok(UptimeWindowStats {
                    uptime_24h_pct: pct(ok_24, tot_24),
                    uptime_7d_pct: pct(ok_7, tot_7),
                    uptime_30d_pct: pct(ok_30, tot_30),
                })
            })
            .await
    }

    pub async fn prune_old_uptime_checks(&self, keep_days: i64) -> StorageResult<usize> {
        let cutoff = (Utc::now() - Duration::days(keep_days.clamp(1, 365))).to_rfc3339();
        self.db
            .run(move |conn| {
                let n = diesel::delete(
                    uptime_checks::table.filter(uptime_checks::checked_at.lt(cutoff)),
                )
                .execute(conn)?;
                Ok(n)
            })
            .await
    }
}
