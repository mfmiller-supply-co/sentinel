//! Diesel persistence for LRU-bounded `tv_ad_fingerprints` and 14-day bounded `tv_events`.

use chrono::{Duration, Utc};
use diesel::prelude::*;

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{tv_ad_fingerprints, tv_events};

use super::{
    MAX_TV_AD_FINGERPRINTS, TvAdFingerprintRecord, TvEventRecord, fmt_dt, pack_hashes_blob,
    parse_dt, unpack_hashes_blob,
};

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = tv_ad_fingerprints)]
struct TvAdFingerprintRow {
    id: String,
    hash_blob: Vec<u8>,
    label: String,
    source_room: String,
    hit_count: i64,
    last_matched_at: Option<String>,
    created_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = tv_events)]
struct TvEventRow {
    id: String,
    node_id: String,
    room_slug: String,
    event_type: String,
    from_state: Option<String>,
    to_state: Option<String>,
    reason: String,
    confidence: f64,
    payload_json: String,
    created_at: String,
}

impl From<TvAdFingerprintRow> for TvAdFingerprintRecord {
    fn from(r: TvAdFingerprintRow) -> Self {
        Self {
            id: r.id,
            hashes: unpack_hashes_blob(&r.hash_blob),
            label: r.label,
            source_room: r.source_room,
            hit_count: r.hit_count,
            last_matched_at: r.last_matched_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
        }
    }
}

impl From<TvEventRow> for TvEventRecord {
    fn from(r: TvEventRow) -> Self {
        Self {
            id: r.id,
            node_id: r.node_id,
            room_slug: r.room_slug,
            event_type: r.event_type,
            from_state: r.from_state,
            to_state: r.to_state,
            reason: r.reason,
            confidence: r.confidence,
            payload_json: r.payload_json,
            created_at: parse_dt(&r.created_at),
        }
    }
}

impl Store {
    pub async fn list_tv_ad_fingerprints(&self) -> StorageResult<Vec<TvAdFingerprintRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<TvAdFingerprintRow> = tv_ad_fingerprints::table
                    .order(tv_ad_fingerprints::created_at.desc())
                    .load(conn)?;
                Ok(rows.into_iter().map(TvAdFingerprintRecord::from).collect())
            })
            .await
    }

    pub async fn save_tv_ad_fingerprint(
        &self,
        rec: TvAdFingerprintRecord,
    ) -> StorageResult<(TvAdFingerprintRecord, Vec<String>)> {
        let row = TvAdFingerprintRow {
            id: rec.id,
            hash_blob: pack_hashes_blob(&rec.hashes),
            label: rec.label,
            source_room: rec.source_room,
            hit_count: rec.hit_count,
            last_matched_at: rec.last_matched_at.map(fmt_dt),
            created_at: fmt_dt(rec.created_at),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_ad_fingerprints::table)
                    .values(&row)
                    .on_conflict(tv_ad_fingerprints::id)
                    .do_update()
                    .set((
                        tv_ad_fingerprints::hash_blob.eq(&row.hash_blob),
                        tv_ad_fingerprints::label.eq(&row.label),
                        tv_ad_fingerprints::hit_count.eq(row.hit_count),
                        tv_ad_fingerprints::last_matched_at.eq(&row.last_matched_at),
                    ))
                    .execute(conn)?;

                let all_rows: Vec<(String, Option<String>, String)> = tv_ad_fingerprints::table
                    .select((
                        tv_ad_fingerprints::id,
                        tv_ad_fingerprints::last_matched_at,
                        tv_ad_fingerprints::created_at,
                    ))
                    .load(conn)?;
                let mut evicted = Vec::new();
                if all_rows.len() > MAX_TV_AD_FINGERPRINTS {
                    let mut sorted = all_rows;
                    sorted.sort_by(|a, b| {
                        let ka = a.1.as_deref().unwrap_or(a.2.as_str());
                        let kb = b.1.as_deref().unwrap_or(b.2.as_str());
                        kb.cmp(ka)
                    });
                    for (drop_id, _, _) in sorted.into_iter().skip(MAX_TV_AD_FINGERPRINTS) {
                        let _ =
                            diesel::delete(tv_ad_fingerprints::table.find(&drop_id)).execute(conn);
                        evicted.push(drop_id);
                    }
                }
                let saved: TvAdFingerprintRow =
                    tv_ad_fingerprints::table.find(&row.id).first(conn)?;
                Ok((TvAdFingerprintRecord::from(saved), evicted))
            })
            .await
    }

    pub async fn record_tv_fingerprint_hit(&self, id: &str) -> StorageResult<()> {
        let id = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                let _ = diesel::update(tv_ad_fingerprints::table.find(&id))
                    .set((
                        tv_ad_fingerprints::hit_count.eq(tv_ad_fingerprints::hit_count + 1),
                        tv_ad_fingerprints::last_matched_at.eq(Some(now_str)),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_tv_ad_fingerprint(&self, id: &str) -> StorageResult<bool> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(tv_ad_fingerprints::table.find(&id)).execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn insert_tv_event(&self, ev: TvEventRecord) -> StorageResult<()> {
        let row = TvEventRow {
            id: ev.id,
            node_id: ev.node_id,
            room_slug: ev.room_slug,
            event_type: ev.event_type,
            from_state: ev.from_state,
            to_state: ev.to_state,
            reason: ev.reason,
            confidence: ev.confidence,
            payload_json: ev.payload_json,
            created_at: fmt_dt(ev.created_at),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_events::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_tv_events(
        &self,
        room_slug: Option<&str>,
        limit: i64,
    ) -> StorageResult<Vec<TvEventRecord>> {
        let room = room_slug.map(|s| s.trim().to_ascii_lowercase());
        let lim = limit.clamp(1, 200);
        self.db
            .run(move |conn| {
                let rows: Vec<TvEventRow> = if let Some(ref slug) = room {
                    tv_events::table
                        .filter(tv_events::room_slug.eq(slug))
                        .order(tv_events::created_at.desc())
                        .limit(lim)
                        .load(conn)?
                } else {
                    tv_events::table
                        .order(tv_events::created_at.desc())
                        .limit(lim)
                        .load(conn)?
                };
                Ok(rows.into_iter().map(TvEventRecord::from).collect())
            })
            .await
    }

    pub async fn prune_tv_events(&self, keep_days: i64) -> StorageResult<usize> {
        let cutoff = fmt_dt(Utc::now() - Duration::days(keep_days.max(1)));
        self.db
            .run(move |conn| {
                let deleted =
                    diesel::delete(tv_events::table.filter(tv_events::created_at.lt(&cutoff)))
                        .execute(conn)?;
                Ok(deleted)
            })
            .await
    }
}
