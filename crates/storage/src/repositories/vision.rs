use chrono::Utc;
use diesel::prelude::*;
use serde::{Deserialize, Serialize};

use crate::pool::StorageResult;
use crate::schema::{vision_event_matches, vision_samples, vision_subjects};

use super::{Store, fmt_dt};

#[derive(Debug, Clone, Serialize, Deserialize, Queryable, Selectable)]
#[diesel(table_name = vision_subjects)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct VisionSubjectRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub household_member_id: Option<String>,
    pub notify_mode: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Insertable)]
#[diesel(table_name = vision_subjects)]
pub struct NewVisionSubject {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub household_member_id: Option<String>,
    pub notify_mode: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Queryable, Selectable)]
#[diesel(table_name = vision_samples)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct VisionSampleRecord {
    pub id: String,
    pub subject_id: String,
    pub resource_id: Option<String>,
    pub event_id: Option<String>,
    pub detection_kind: String,
    pub lighting: String,
    pub embedder_id: String,
    pub embedding_blob: Vec<u8>,
    pub crop_b64: String,
    pub is_negative: i32,
    pub source: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Insertable)]
#[diesel(table_name = vision_samples)]
pub struct NewVisionSample {
    pub id: String,
    pub subject_id: String,
    pub resource_id: Option<String>,
    pub event_id: Option<String>,
    pub detection_kind: String,
    pub lighting: String,
    pub embedder_id: String,
    pub embedding_blob: Vec<u8>,
    pub crop_b64: String,
    pub is_negative: i32,
    pub source: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Queryable, Selectable)]
#[diesel(table_name = vision_event_matches)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct VisionEventMatchRecord {
    pub id: String,
    pub event_id: String,
    pub box_index: i32,
    pub box_x: Option<f64>,
    pub box_y: Option<f64>,
    pub box_w: Option<f64>,
    pub box_h: Option<f64>,
    pub resource_id: String,
    pub camera_name: String,
    pub detection_kind: String,
    pub lighting: String,
    pub subject_id: Option<String>,
    pub subject_name: Option<String>,
    pub subject_kind: Option<String>,
    pub confidence: f64,
    pub status: String,
    pub crop_b64: Option<String>,
    pub embedder_id: String,
    pub embedding_blob: Option<Vec<u8>>,
    pub event_ts_ms: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Insertable)]
#[diesel(table_name = vision_event_matches)]
pub struct NewVisionEventMatch {
    pub id: String,
    pub event_id: String,
    pub box_index: i32,
    pub box_x: Option<f64>,
    pub box_y: Option<f64>,
    pub box_w: Option<f64>,
    pub box_h: Option<f64>,
    pub resource_id: String,
    pub camera_name: String,
    pub detection_kind: String,
    pub lighting: String,
    pub subject_id: Option<String>,
    pub subject_name: Option<String>,
    pub subject_kind: Option<String>,
    pub confidence: f64,
    pub status: String,
    pub crop_b64: Option<String>,
    pub embedder_id: String,
    pub embedding_blob: Option<Vec<u8>>,
    pub event_ts_ms: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl Store {
    pub async fn list_vision_subjects(&self) -> StorageResult<Vec<VisionSubjectRecord>> {
        self.db
            .run(|conn| {
                let rows = vision_subjects::table
                    .order(vision_subjects::name.asc())
                    .select(VisionSubjectRecord::as_select())
                    .load(conn)?;
                Ok(rows)
            })
            .await
    }

    pub async fn get_vision_subject(&self, id: &str) -> StorageResult<Option<VisionSubjectRecord>> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let row = vision_subjects::table
                    .filter(vision_subjects::id.eq(&id))
                    .select(VisionSubjectRecord::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row)
            })
            .await
    }

    pub async fn upsert_vision_subject(
        &self,
        row: NewVisionSubject,
    ) -> StorageResult<VisionSubjectRecord> {
        self.db
            .run(move |conn| {
                diesel::insert_into(vision_subjects::table)
                    .values(&row)
                    .on_conflict(vision_subjects::id)
                    .do_update()
                    .set((
                        vision_subjects::name.eq(&row.name),
                        vision_subjects::kind.eq(&row.kind),
                        vision_subjects::household_member_id.eq(&row.household_member_id),
                        vision_subjects::notify_mode.eq(&row.notify_mode),
                        vision_subjects::notes.eq(&row.notes),
                        vision_subjects::updated_at.eq(&row.updated_at),
                    ))
                    .execute(conn)?;
                let out = vision_subjects::table
                    .filter(vision_subjects::id.eq(&row.id))
                    .select(VisionSubjectRecord::as_select())
                    .first(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn delete_vision_subject(&self, id: &str) -> StorageResult<()> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(vision_subjects::table.filter(vision_subjects::id.eq(&id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_vision_samples(
        &self,
        subject_id: Option<String>,
    ) -> StorageResult<Vec<VisionSampleRecord>> {
        self.db
            .run(move |conn| {
                let mut query = vision_samples::table.into_boxed();
                if let Some(ref sid) = subject_id {
                    query = query.filter(vision_samples::subject_id.eq(sid));
                }
                let rows = query
                    .order(vision_samples::created_at.desc())
                    .select(VisionSampleRecord::as_select())
                    .load(conn)?;
                Ok(rows)
            })
            .await
    }

    pub async fn insert_vision_sample(
        &self,
        row: NewVisionSample,
    ) -> StorageResult<VisionSampleRecord> {
        self.db
            .run(move |conn| {
                diesel::insert_into(vision_samples::table)
                    .values(&row)
                    .on_conflict(vision_samples::id)
                    .do_nothing()
                    .execute(conn)?;
                let out = vision_samples::table
                    .filter(vision_samples::id.eq(&row.id))
                    .select(VisionSampleRecord::as_select())
                    .first(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn update_vision_sample_embedding(
        &self,
        sample_id: &str,
        embedder_id: String,
        embedding_blob: Vec<u8>,
    ) -> StorageResult<()> {
        let sample_id = sample_id.to_string();
        self.db
            .run(move |conn| {
                diesel::update(vision_samples::table.filter(vision_samples::id.eq(&sample_id)))
                    .set((
                        vision_samples::embedder_id.eq(&embedder_id),
                        vision_samples::embedding_blob.eq(&embedding_blob),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_vision_sample(&self, sample_id: &str) -> StorageResult<()> {
        let sample_id = sample_id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(vision_samples::table.filter(vision_samples::id.eq(&sample_id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn upsert_vision_event_match(
        &self,
        row: NewVisionEventMatch,
    ) -> StorageResult<VisionEventMatchRecord> {
        self.db
            .run(move |conn| {
                let now = fmt_dt(Utc::now());
                diesel::insert_into(vision_event_matches::table)
                    .values(&row)
                    .on_conflict(vision_event_matches::id)
                    .do_update()
                    .set((
                        vision_event_matches::box_index.eq(row.box_index),
                        vision_event_matches::box_x.eq(row.box_x),
                        vision_event_matches::box_y.eq(row.box_y),
                        vision_event_matches::box_w.eq(row.box_w),
                        vision_event_matches::box_h.eq(row.box_h),
                        vision_event_matches::subject_id.eq(&row.subject_id),
                        vision_event_matches::subject_name.eq(&row.subject_name),
                        vision_event_matches::subject_kind.eq(&row.subject_kind),
                        vision_event_matches::confidence.eq(row.confidence),
                        vision_event_matches::status.eq(&row.status),
                        vision_event_matches::lighting.eq(&row.lighting),
                        vision_event_matches::embedder_id.eq(&row.embedder_id),
                        vision_event_matches::crop_b64.eq(&row.crop_b64),
                        vision_event_matches::embedding_blob.eq(&row.embedding_blob),
                        vision_event_matches::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                let out = vision_event_matches::table
                    .filter(vision_event_matches::id.eq(&row.id))
                    .select(VisionEventMatchRecord::as_select())
                    .first(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn get_vision_event_match_by_id(
        &self,
        id: &str,
    ) -> StorageResult<Option<VisionEventMatchRecord>> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let row = vision_event_matches::table
                    .filter(vision_event_matches::id.eq(&id))
                    .select(VisionEventMatchRecord::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row)
            })
            .await
    }

    pub async fn list_vision_event_matches_for_event(
        &self,
        event_id: &str,
    ) -> StorageResult<Vec<VisionEventMatchRecord>> {
        let event_id = event_id.to_string();
        self.db
            .run(move |conn| {
                let rows = vision_event_matches::table
                    .filter(vision_event_matches::event_id.eq(&event_id))
                    .order(vision_event_matches::box_index.asc())
                    .select(VisionEventMatchRecord::as_select())
                    .load(conn)?;
                Ok(rows)
            })
            .await
    }

    pub async fn delete_vision_event_match(&self, id: &str) -> StorageResult<()> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(
                    vision_event_matches::table.filter(vision_event_matches::id.eq(&id)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_vision_event_matches(
        &self,
        event_ids: Option<Vec<String>>,
        subject_id: Option<String>,
        status: Option<String>,
        limit: i64,
    ) -> StorageResult<Vec<VisionEventMatchRecord>> {
        let capped = limit.clamp(1, 300);
        self.db
            .run(move |conn| {
                let mut query = vision_event_matches::table.into_boxed();
                if let Some(ids) = event_ids
                    && !ids.is_empty()
                {
                    query = query.filter(vision_event_matches::event_id.eq_any(ids));
                }
                if let Some(ref sid) = subject_id {
                    query = query.filter(vision_event_matches::subject_id.eq(sid));
                }
                if let Some(ref st) = status {
                    query = query.filter(vision_event_matches::status.eq(st));
                }
                let rows = query
                    .order((
                        vision_event_matches::event_ts_ms.desc(),
                        vision_event_matches::box_index.asc(),
                    ))
                    .limit(capped)
                    .select(VisionEventMatchRecord::as_select())
                    .load(conn)?;
                Ok(rows)
            })
            .await
    }
}
