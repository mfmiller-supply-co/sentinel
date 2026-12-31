//! Diesel persistence for `tv_classifier_models` and `tv_feedback_samples`.

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{tv_classifier_models, tv_events, tv_feedback_samples};

use super::{TvEventRecord, fmt_dt, parse_dt};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvClassifierModelRecord {
    pub room_slug: String,
    pub version: i64,
    pub weights_json: String,
    pub bias: f64,
    pub enter_threshold: f64,
    pub exit_threshold: f64,
    pub true_positives: i64,
    pub false_positives: i64,
    pub false_negatives: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvFeedbackSampleRecord {
    pub id: String,
    pub event_id: Option<String>,
    pub room_slug: String,
    pub verdict: String,
    pub features_json: String,
    pub program_title: Option<String>,
    pub duration_secs: Option<i64>,
    pub created_at: DateTime<Utc>,
}

#[derive(Queryable, Selectable, Insertable, AsChangeset)]
#[diesel(table_name = tv_classifier_models)]
struct TvClassifierModelRow {
    room_slug: String,
    version: i64,
    weights_json: String,
    bias: f64,
    enter_threshold: f64,
    exit_threshold: f64,
    true_positives: i64,
    false_positives: i64,
    false_negatives: i64,
    updated_at: String,
}

#[derive(Queryable, Selectable, Insertable)]
#[diesel(table_name = tv_feedback_samples)]
struct TvFeedbackSampleRow {
    id: String,
    event_id: Option<String>,
    room_slug: String,
    verdict: String,
    features_json: String,
    program_title: Option<String>,
    duration_secs: Option<i64>,
    created_at: String,
}

impl From<TvClassifierModelRow> for TvClassifierModelRecord {
    fn from(r: TvClassifierModelRow) -> Self {
        Self {
            room_slug: r.room_slug,
            version: r.version,
            weights_json: r.weights_json,
            bias: r.bias,
            enter_threshold: r.enter_threshold,
            exit_threshold: r.exit_threshold,
            true_positives: r.true_positives,
            false_positives: r.false_positives,
            false_negatives: r.false_negatives,
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

impl From<TvFeedbackSampleRow> for TvFeedbackSampleRecord {
    fn from(r: TvFeedbackSampleRow) -> Self {
        Self {
            id: r.id,
            event_id: r.event_id,
            room_slug: r.room_slug,
            verdict: r.verdict,
            features_json: r.features_json,
            program_title: r.program_title,
            duration_secs: r.duration_secs,
            created_at: parse_dt(&r.created_at),
        }
    }
}

impl Store {
    pub async fn get_tv_classifier_model(
        &self,
        room_slug: &str,
    ) -> StorageResult<Option<TvClassifierModelRecord>> {
        let slug = room_slug.trim().to_ascii_lowercase();
        self.db
            .run(move |conn| {
                let row: Option<TvClassifierModelRow> = tv_classifier_models::table
                    .find(&slug)
                    .first(conn)
                    .optional()?;
                Ok(row.map(TvClassifierModelRecord::from))
            })
            .await
    }

    pub async fn upsert_tv_classifier_model(
        &self,
        rec: TvClassifierModelRecord,
    ) -> StorageResult<TvClassifierModelRecord> {
        let row = TvClassifierModelRow {
            room_slug: rec.room_slug.trim().to_ascii_lowercase(),
            version: rec.version,
            weights_json: rec.weights_json,
            bias: rec.bias,
            enter_threshold: rec.enter_threshold,
            exit_threshold: rec.exit_threshold,
            true_positives: rec.true_positives,
            false_positives: rec.false_positives,
            false_negatives: rec.false_negatives,
            updated_at: fmt_dt(rec.updated_at),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_classifier_models::table)
                    .values(&row)
                    .on_conflict(tv_classifier_models::room_slug)
                    .do_update()
                    .set((
                        tv_classifier_models::version.eq(row.version),
                        tv_classifier_models::weights_json.eq(&row.weights_json),
                        tv_classifier_models::bias.eq(row.bias),
                        tv_classifier_models::enter_threshold.eq(row.enter_threshold),
                        tv_classifier_models::exit_threshold.eq(row.exit_threshold),
                        tv_classifier_models::true_positives.eq(row.true_positives),
                        tv_classifier_models::false_positives.eq(row.false_positives),
                        tv_classifier_models::false_negatives.eq(row.false_negatives),
                        tv_classifier_models::updated_at.eq(&row.updated_at),
                    ))
                    .execute(conn)?;
                let saved: TvClassifierModelRow = tv_classifier_models::table
                    .find(&row.room_slug)
                    .first(conn)?;
                Ok(TvClassifierModelRecord::from(saved))
            })
            .await
    }

    pub async fn insert_tv_feedback_sample(
        &self,
        rec: TvFeedbackSampleRecord,
    ) -> StorageResult<()> {
        let row = TvFeedbackSampleRow {
            id: rec.id,
            event_id: rec.event_id,
            room_slug: rec.room_slug.trim().to_ascii_lowercase(),
            verdict: rec.verdict,
            features_json: rec.features_json,
            program_title: rec.program_title,
            duration_secs: rec.duration_secs,
            created_at: fmt_dt(rec.created_at),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_feedback_samples::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_tv_feedback_samples(
        &self,
        room_slug: Option<&str>,
        limit: i64,
    ) -> StorageResult<Vec<TvFeedbackSampleRecord>> {
        let room = room_slug.map(|s| s.trim().to_ascii_lowercase());
        let lim = limit.clamp(1, 200);
        self.db
            .run(move |conn| {
                let rows: Vec<TvFeedbackSampleRow> = if let Some(ref slug) = room {
                    tv_feedback_samples::table
                        .filter(tv_feedback_samples::room_slug.eq(slug))
                        .order(tv_feedback_samples::created_at.desc())
                        .limit(lim)
                        .load(conn)?
                } else {
                    tv_feedback_samples::table
                        .order(tv_feedback_samples::created_at.desc())
                        .limit(lim)
                        .load(conn)?
                };
                Ok(rows.into_iter().map(TvFeedbackSampleRecord::from).collect())
            })
            .await
    }

    pub async fn get_tv_event_by_id(&self, event_id: &str) -> StorageResult<Option<TvEventRecord>> {
        let id = event_id.to_string();
        self.db
            .run(move |conn| {
                #[derive(Queryable, Selectable)]
                #[diesel(table_name = tv_events)]
                struct Row {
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
                let row: Option<Row> = tv_events::table.find(&id).first(conn).optional()?;
                Ok(row.map(|r| TvEventRecord {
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
                }))
            })
            .await
    }
}
