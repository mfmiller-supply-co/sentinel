//! Diesel persistence for `tv_nodes` and `tv_show_profiles`.

use chrono::{DateTime, Utc};
use diesel::prelude::*;

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{tv_nodes, tv_show_profiles};

use super::{TvNodeRecord, TvShowProfileRecord, fmt_dt, parse_dt};

#[derive(Queryable, Selectable, Insertable, AsChangeset)]
#[diesel(table_name = tv_nodes)]
struct TvNodeRow {
    id: String,
    room_slug: String,
    display_name: String,
    hdmi_primary_phys_addr: String,
    hdmi_intermission_phys_addr: String,
    tv_driver: String,
    tv_ip: Option<String>,
    infer_url: Option<String>,
    status: String,
    active_state: String,
    detected_program_json: Option<String>,
    active_profile_id: Option<String>,
    snoozed_until: Option<String>,
    last_seen_at: String,
}

#[derive(Queryable, Selectable, Insertable, AsChangeset)]
#[diesel(table_name = tv_show_profiles)]
struct TvShowProfileRow {
    id: String,
    name: String,
    priority: i32,
    match_rules_json: String,
    action_mode: String,
    intermission_layout: String,
    lighting_scene_on_ad: Option<String>,
    auto_skip_max_jumps: i32,
    enabled: i32,
}

impl From<TvNodeRow> for TvNodeRecord {
    fn from(r: TvNodeRow) -> Self {
        Self {
            id: r.id,
            room_slug: r.room_slug,
            display_name: r.display_name,
            hdmi_primary_phys_addr: r.hdmi_primary_phys_addr,
            hdmi_intermission_phys_addr: r.hdmi_intermission_phys_addr,
            tv_driver: r.tv_driver,
            tv_ip: r.tv_ip,
            infer_url: r.infer_url,
            status: r.status,
            active_state: r.active_state,
            detected_program_json: r.detected_program_json,
            active_profile_id: r.active_profile_id,
            snoozed_until: r.snoozed_until.as_deref().map(parse_dt),
            last_seen_at: parse_dt(&r.last_seen_at),
        }
    }
}

impl From<TvShowProfileRow> for TvShowProfileRecord {
    fn from(r: TvShowProfileRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            priority: r.priority,
            match_rules_json: r.match_rules_json,
            action_mode: r.action_mode,
            intermission_layout: r.intermission_layout,
            lighting_scene_on_ad: r.lighting_scene_on_ad,
            auto_skip_max_jumps: r.auto_skip_max_jumps,
            enabled: r.enabled != 0,
        }
    }
}

impl Store {
    pub async fn list_tv_nodes(&self) -> StorageResult<Vec<TvNodeRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<TvNodeRow> = tv_nodes::table
                    .order(tv_nodes::display_name.asc())
                    .load(conn)?;
                Ok(rows.into_iter().map(TvNodeRecord::from).collect())
            })
            .await
    }

    pub async fn get_tv_node_by_slug(
        &self,
        room_slug: &str,
    ) -> StorageResult<Option<TvNodeRecord>> {
        let slug = room_slug.trim().to_ascii_lowercase();
        self.db
            .run(move |conn| {
                let row: Option<TvNodeRow> = tv_nodes::table
                    .filter(tv_nodes::room_slug.eq(&slug))
                    .first(conn)
                    .optional()?;
                Ok(row.map(TvNodeRecord::from))
            })
            .await
    }

    pub async fn upsert_tv_node(&self, rec: TvNodeRecord) -> StorageResult<TvNodeRecord> {
        let row = TvNodeRow {
            id: rec.id,
            room_slug: rec.room_slug.trim().to_ascii_lowercase(),
            display_name: rec.display_name,
            hdmi_primary_phys_addr: rec.hdmi_primary_phys_addr,
            hdmi_intermission_phys_addr: rec.hdmi_intermission_phys_addr,
            tv_driver: rec.tv_driver,
            tv_ip: rec.tv_ip,
            infer_url: rec.infer_url,
            status: rec.status,
            active_state: rec.active_state,
            detected_program_json: rec.detected_program_json,
            active_profile_id: rec.active_profile_id,
            snoozed_until: rec.snoozed_until.map(fmt_dt),
            last_seen_at: fmt_dt(rec.last_seen_at),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_nodes::table)
                    .values(&row)
                    .on_conflict(tv_nodes::id)
                    .do_update()
                    .set((
                        tv_nodes::room_slug.eq(&row.room_slug),
                        tv_nodes::display_name.eq(&row.display_name),
                        tv_nodes::hdmi_primary_phys_addr.eq(&row.hdmi_primary_phys_addr),
                        tv_nodes::hdmi_intermission_phys_addr.eq(&row.hdmi_intermission_phys_addr),
                        tv_nodes::tv_driver.eq(&row.tv_driver),
                        tv_nodes::tv_ip.eq(&row.tv_ip),
                        tv_nodes::infer_url.eq(&row.infer_url),
                        tv_nodes::status.eq(&row.status),
                        tv_nodes::active_state.eq(&row.active_state),
                        tv_nodes::detected_program_json.eq(&row.detected_program_json),
                        tv_nodes::active_profile_id.eq(&row.active_profile_id),
                        tv_nodes::snoozed_until.eq(&row.snoozed_until),
                        tv_nodes::last_seen_at.eq(&row.last_seen_at),
                    ))
                    .execute(conn)?;
                let saved: TvNodeRow = tv_nodes::table.find(&row.id).first(conn)?;
                Ok(TvNodeRecord::from(saved))
            })
            .await
    }

    pub async fn update_tv_node_runtime(
        &self,
        room_slug: &str,
        status: &str,
        active_state: &str,
        detected_program_json: Option<String>,
        active_profile_id: Option<String>,
        snoozed_until: Option<DateTime<Utc>>,
    ) -> StorageResult<Option<TvNodeRecord>> {
        let slug = room_slug.trim().to_ascii_lowercase();
        let status = status.to_string();
        let active_state = active_state.to_string();
        let now_str = fmt_dt(Utc::now());
        let snooze_str = snoozed_until.map(fmt_dt);
        self.db
            .run(move |conn| {
                let updated = diesel::update(tv_nodes::table.filter(tv_nodes::room_slug.eq(&slug)))
                    .set((
                        tv_nodes::status.eq(&status),
                        tv_nodes::active_state.eq(&active_state),
                        tv_nodes::detected_program_json.eq(&detected_program_json),
                        tv_nodes::active_profile_id.eq(&active_profile_id),
                        tv_nodes::snoozed_until.eq(&snooze_str),
                        tv_nodes::last_seen_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                if updated == 0 {
                    return Ok(None);
                }
                let row: Option<TvNodeRow> = tv_nodes::table
                    .filter(tv_nodes::room_slug.eq(&slug))
                    .first(conn)
                    .optional()?;
                Ok(row.map(TvNodeRecord::from))
            })
            .await
    }

    pub async fn list_tv_show_profiles(&self) -> StorageResult<Vec<TvShowProfileRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<TvShowProfileRow> = tv_show_profiles::table
                    .order((
                        tv_show_profiles::priority.desc(),
                        tv_show_profiles::name.asc(),
                    ))
                    .load(conn)?;
                Ok(rows.into_iter().map(TvShowProfileRecord::from).collect())
            })
            .await
    }

    pub async fn upsert_tv_show_profile(
        &self,
        rec: TvShowProfileRecord,
    ) -> StorageResult<TvShowProfileRecord> {
        let row = TvShowProfileRow {
            id: rec.id,
            name: rec.name,
            priority: rec.priority,
            match_rules_json: rec.match_rules_json,
            action_mode: rec.action_mode,
            intermission_layout: rec.intermission_layout,
            lighting_scene_on_ad: rec.lighting_scene_on_ad,
            auto_skip_max_jumps: rec.auto_skip_max_jumps,
            enabled: i32::from(rec.enabled),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(tv_show_profiles::table)
                    .values(&row)
                    .on_conflict(tv_show_profiles::id)
                    .do_update()
                    .set((
                        tv_show_profiles::name.eq(&row.name),
                        tv_show_profiles::priority.eq(row.priority),
                        tv_show_profiles::match_rules_json.eq(&row.match_rules_json),
                        tv_show_profiles::action_mode.eq(&row.action_mode),
                        tv_show_profiles::intermission_layout.eq(&row.intermission_layout),
                        tv_show_profiles::lighting_scene_on_ad.eq(&row.lighting_scene_on_ad),
                        tv_show_profiles::auto_skip_max_jumps.eq(row.auto_skip_max_jumps),
                        tv_show_profiles::enabled.eq(row.enabled),
                    ))
                    .execute(conn)?;
                let saved: TvShowProfileRow = tv_show_profiles::table.find(&row.id).first(conn)?;
                Ok(TvShowProfileRecord::from(saved))
            })
            .await
    }

    pub async fn delete_tv_show_profile(&self, id: &str) -> StorageResult<bool> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(tv_show_profiles::table.find(&id)).execute(conn)?;
                Ok(n > 0)
            })
            .await
    }
}
