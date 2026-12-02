//! Storage repository for Camera Timeline Bookmarks and Context-Aware Expiring Guest Passes.

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use sentinel_core::ResourceId;

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{camera_bookmarks, guest_passes};

fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraBookmarkRecord {
    pub id: String,
    pub resource_id: ResourceId,
    pub timestamp_ms: i64,
    pub clip_start_ms: i64,
    pub clip_end_ms: i64,
    pub tag: String,
    pub title: String,
    pub note: String,
    pub event_id: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewCameraBookmarkRecord {
    pub resource_id: ResourceId,
    pub timestamp_ms: i64,
    pub clip_start_ms: i64,
    pub clip_end_ms: i64,
    pub tag: String,
    pub title: String,
    pub note: String,
    pub event_id: Option<String>,
    pub created_by: String,
}

#[derive(Debug, Clone, Queryable)]
struct CameraBookmarkRow {
    id: String,
    resource_id: String,
    timestamp_ms: i64,
    clip_start_ms: i64,
    clip_end_ms: i64,
    tag: String,
    title: String,
    note: String,
    event_id: Option<String>,
    created_by: String,
    created_at: String,
}

impl From<CameraBookmarkRow> for CameraBookmarkRecord {
    fn from(r: CameraBookmarkRow) -> Self {
        Self {
            id: r.id,
            resource_id: r.resource_id.parse().unwrap_or_default(),
            timestamp_ms: r.timestamp_ms,
            clip_start_ms: r.clip_start_ms,
            clip_end_ms: r.clip_end_ms,
            tag: r.tag,
            title: r.title,
            note: r.note,
            event_id: r.event_id,
            created_by: r.created_by,
            created_at: parse_dt(&r.created_at),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuestPassRecord {
    pub id: String,
    pub label: String,
    pub pass_type: String,
    pub token: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub include_wifi: bool,
    pub include_binder: bool,
    pub revoked: bool,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct NewGuestPassRecord {
    pub label: String,
    pub pass_type: String,
    pub token: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub include_wifi: bool,
    pub include_binder: bool,
    pub created_by: String,
}

#[derive(Debug, Clone, Queryable)]
struct GuestPassRow {
    id: String,
    label: String,
    pass_type: String,
    token: String,
    expires_at: Option<String>,
    include_wifi: i32,
    include_binder: i32,
    revoked: i32,
    created_by: String,
    created_at: String,
    last_used_at: Option<String>,
}

impl From<GuestPassRow> for GuestPassRecord {
    fn from(r: GuestPassRow) -> Self {
        Self {
            id: r.id,
            label: r.label,
            pass_type: r.pass_type,
            token: r.token,
            expires_at: r.expires_at.as_deref().map(parse_dt),
            include_wifi: r.include_wifi != 0,
            include_binder: r.include_binder != 0,
            revoked: r.revoked != 0,
            created_by: r.created_by,
            created_at: parse_dt(&r.created_at),
            last_used_at: r.last_used_at.as_deref().map(parse_dt),
        }
    }
}

impl Store {
    pub async fn create_camera_bookmark(
        &self,
        input: NewCameraBookmarkRecord,
    ) -> StorageResult<CameraBookmarkRecord> {
        let id = Uuid::now_v7().to_string();
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let res_id_str = input.resource_id.to_string();
        let id_c = id.clone();

        self.db
            .run(move |conn| {
                diesel::insert_into(camera_bookmarks::table)
                    .values((
                        camera_bookmarks::id.eq(&id_c),
                        camera_bookmarks::resource_id.eq(&res_id_str),
                        camera_bookmarks::timestamp_ms.eq(input.timestamp_ms),
                        camera_bookmarks::clip_start_ms.eq(input.clip_start_ms),
                        camera_bookmarks::clip_end_ms.eq(input.clip_end_ms),
                        camera_bookmarks::tag.eq(&input.tag),
                        camera_bookmarks::title.eq(&input.title),
                        camera_bookmarks::note.eq(&input.note),
                        camera_bookmarks::event_id.eq(&input.event_id),
                        camera_bookmarks::created_by.eq(&input.created_by),
                        camera_bookmarks::created_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(CameraBookmarkRecord {
                    id: id_c,
                    resource_id: input.resource_id,
                    timestamp_ms: input.timestamp_ms,
                    clip_start_ms: input.clip_start_ms,
                    clip_end_ms: input.clip_end_ms,
                    tag: input.tag,
                    title: input.title,
                    note: input.note,
                    event_id: input.event_id,
                    created_by: input.created_by,
                    created_at: now,
                })
            })
            .await
    }

    pub async fn list_camera_bookmarks(
        &self,
        resource_id: Option<ResourceId>,
        limit: i64,
    ) -> StorageResult<Vec<CameraBookmarkRecord>> {
        let res_filter = resource_id.map(|r| r.to_string());
        let lim = limit.clamp(1, 200);
        self.db
            .run(move |conn| {
                let mut q = camera_bookmarks::table.into_boxed();
                if let Some(rid) = res_filter {
                    q = q.filter(camera_bookmarks::resource_id.eq(rid));
                }
                let rows: Vec<CameraBookmarkRow> = q
                    .order(camera_bookmarks::timestamp_ms.desc())
                    .limit(lim)
                    .load(conn)?;
                Ok(rows.into_iter().map(CameraBookmarkRecord::from).collect())
            })
            .await
    }

    pub async fn delete_camera_bookmark(&self, bookmark_id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n = diesel::delete(
                    camera_bookmarks::table.filter(camera_bookmarks::id.eq(&bookmark_id)),
                )
                .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn create_guest_pass(
        &self,
        input: NewGuestPassRecord,
    ) -> StorageResult<GuestPassRecord> {
        let id = Uuid::now_v7().to_string();
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let exp_str = input.expires_at.map(fmt_dt);
        let id_c = id.clone();

        self.db
            .run(move |conn| {
                diesel::insert_into(guest_passes::table)
                    .values((
                        guest_passes::id.eq(&id_c),
                        guest_passes::label.eq(&input.label),
                        guest_passes::pass_type.eq(&input.pass_type),
                        guest_passes::token.eq(&input.token),
                        guest_passes::expires_at.eq(&exp_str),
                        guest_passes::include_wifi.eq(i32::from(input.include_wifi)),
                        guest_passes::include_binder.eq(i32::from(input.include_binder)),
                        guest_passes::revoked.eq(0),
                        guest_passes::created_by.eq(&input.created_by),
                        guest_passes::created_at.eq(&now_str),
                        guest_passes::last_used_at.eq::<Option<String>>(None),
                    ))
                    .execute(conn)?;
                Ok(GuestPassRecord {
                    id: id_c,
                    label: input.label,
                    pass_type: input.pass_type,
                    token: input.token,
                    expires_at: input.expires_at,
                    include_wifi: input.include_wifi,
                    include_binder: input.include_binder,
                    revoked: false,
                    created_by: input.created_by,
                    created_at: now,
                    last_used_at: None,
                })
            })
            .await
    }

    pub async fn list_guest_passes(&self) -> StorageResult<Vec<GuestPassRecord>> {
        self.db
            .run(move |conn| {
                let rows: Vec<GuestPassRow> = guest_passes::table
                    .order(guest_passes::created_at.desc())
                    .load(conn)?;
                Ok(rows.into_iter().map(GuestPassRecord::from).collect())
            })
            .await
    }

    pub async fn find_guest_pass_by_token(
        &self,
        token: String,
    ) -> StorageResult<Option<GuestPassRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<GuestPassRow> = guest_passes::table
                    .filter(guest_passes::token.eq(&token))
                    .first(conn)
                    .optional()?;
                Ok(row.map(GuestPassRecord::from))
            })
            .await
    }

    pub async fn touch_guest_pass_used(&self, pass_id: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(guest_passes::table.filter(guest_passes::id.eq(&pass_id)))
                    .set(guest_passes::last_used_at.eq(&now_str))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn revoke_guest_pass(&self, pass_id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n = diesel::update(guest_passes::table.filter(guest_passes::id.eq(&pass_id)))
                    .set(guest_passes::revoked.eq(1))
                    .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }

    pub async fn delete_guest_pass(&self, pass_id: String) -> StorageResult<bool> {
        self.db
            .run(move |conn| {
                let n = diesel::delete(guest_passes::table.filter(guest_passes::id.eq(&pass_id)))
                    .execute(conn)?;
                Ok(n > 0)
            })
            .await
    }
}
