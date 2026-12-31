#![allow(clippy::type_complexity)]

use std::collections::BTreeMap;

use chrono::Utc;
use diesel::prelude::*;
use serde_json::Value;

use sentinel_core::ResourceId;

use crate::pool::{StorageError, StorageResult};
use crate::schema::{
    audit_records, domain_events, homekit_bridge_state, homekit_pairings,
    homekit_published_accessories, resources, user_preferences,
};

use super::{
    HomeKitBridgeRecord, HomeKitPairingRecord, HomeKitPublishedAccessory, Store, fmt_dt, parse_dt,
};

impl Store {
    // ==================== HOMEKIT PERSISTENCE ====================

    pub async fn load_homekit_bridge(&self) -> StorageResult<Option<HomeKitBridgeRecord>> {
        let secrets = self.secrets.clone();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    i32,
                    i32,
                    String,
                    String,
                    String,
                );
                let row: Option<Row> = homekit_bridge_state::table
                    .filter(homekit_bridge_state::id.eq(1))
                    .select((
                        homekit_bridge_state::bridge_name,
                        homekit_bridge_state::device_id,
                        homekit_bridge_state::setup_code,
                        homekit_bridge_state::setup_id,
                        homekit_bridge_state::config_number,
                        homekit_bridge_state::port,
                        homekit_bridge_state::encrypted_ed25519_seed,
                        homekit_bridge_state::created_at,
                        homekit_bridge_state::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                let Some(r) = row else {
                    return Ok(None);
                };
                let seed_hex = secrets.decrypt_string(&r.6)?;
                let seed_vec = hex::decode(seed_hex).map_err(|_| {
                    StorageError::Crypto(crate::crypto::CryptoError::DecryptionFailed)
                })?;
                let ed25519_seed: [u8; 32] = seed_vec.try_into().map_err(|_| {
                    StorageError::Crypto(crate::crypto::CryptoError::InvalidKeyLength)
                })?;
                Ok(Some(HomeKitBridgeRecord {
                    bridge_name: r.0,
                    device_id: r.1,
                    setup_code: r.2,
                    setup_id: r.3,
                    config_number: r.4,
                    port: r.5,
                    ed25519_seed,
                    created_at: parse_dt(&r.7),
                    updated_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn save_homekit_bridge(&self, rec: &HomeKitBridgeRecord) -> StorageResult<()> {
        let encrypted_seed = self
            .secrets
            .encrypt_string(&hex::encode(rec.ed25519_seed))?;
        let r = rec.clone();
        let cat = fmt_dt(r.created_at);
        let uat = fmt_dt(r.updated_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(homekit_bridge_state::table)
                    .values((
                        homekit_bridge_state::id.eq(1),
                        homekit_bridge_state::bridge_name.eq(&r.bridge_name),
                        homekit_bridge_state::device_id.eq(&r.device_id),
                        homekit_bridge_state::setup_code.eq(&r.setup_code),
                        homekit_bridge_state::setup_id.eq(&r.setup_id),
                        homekit_bridge_state::config_number.eq(r.config_number),
                        homekit_bridge_state::port.eq(r.port),
                        homekit_bridge_state::encrypted_ed25519_seed.eq(&encrypted_seed),
                        homekit_bridge_state::created_at.eq(&cat),
                        homekit_bridge_state::updated_at.eq(&uat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn upsert_homekit_pairing(
        &self,
        pairing: &HomeKitPairingRecord,
    ) -> StorageResult<()> {
        let p = pairing.clone();
        let ts = fmt_dt(p.paired_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(homekit_pairings::table)
                    .values((
                        homekit_pairings::controller_id.eq(&p.controller_id),
                        homekit_pairings::public_key_hex.eq(&p.public_key_hex),
                        homekit_pairings::permissions.eq(p.permissions),
                        homekit_pairings::paired_at.eq(&ts),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn remove_homekit_pairing(&self, controller_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    homekit_pairings::table
                        .filter(homekit_pairings::controller_id.eq(&controller_id)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_homekit_pairings(&self) -> StorageResult<Vec<HomeKitPairingRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, String, i32, String)> = homekit_pairings::table
                    .select((
                        homekit_pairings::controller_id,
                        homekit_pairings::public_key_hex,
                        homekit_pairings::permissions,
                        homekit_pairings::paired_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| HomeKitPairingRecord {
                        controller_id: r.0,
                        public_key_hex: r.1,
                        permissions: r.2,
                        paired_at: parse_dt(&r.3),
                    })
                    .collect())
            })
            .await
    }

    pub async fn set_homekit_published(
        &self,
        resource_id: ResourceId,
        category: i32,
        published: bool,
        metadata: Value,
    ) -> StorageResult<HomeKitPublishedAccessory> {
        let res_str = resource_id.to_string();
        let meta_str = serde_json::to_string(&metadata)?;
        let now = Utc::now();
        let now_str = fmt_dt(now);
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing: Option<(i32, String)> = homekit_published_accessories::table
                        .filter(homekit_published_accessories::resource_id.eq(&res_str))
                        .select((
                            homekit_published_accessories::aid,
                            homekit_published_accessories::created_at,
                        ))
                        .first(tx)
                        .optional()?;

                    let (aid, created_at) = if let Some((existing_aid, cat)) = existing {
                        diesel::update(
                            homekit_published_accessories::table
                                .filter(homekit_published_accessories::resource_id.eq(&res_str)),
                        )
                        .set((
                            homekit_published_accessories::category.eq(category),
                            homekit_published_accessories::published.eq(i32::from(published)),
                            homekit_published_accessories::metadata_json.eq(&meta_str),
                        ))
                        .execute(tx)?;
                        (existing_aid, parse_dt(&cat))
                    } else {
                        let max_aid: Option<i32> = homekit_published_accessories::table
                            .select(diesel::dsl::max(homekit_published_accessories::aid))
                            .first(tx)?;
                        // AID 1 is reserved for the bridge accessory itself
                        let next_aid = max_aid.unwrap_or(1) + 1;
                        diesel::insert_into(homekit_published_accessories::table)
                            .values((
                                homekit_published_accessories::resource_id.eq(&res_str),
                                homekit_published_accessories::aid.eq(next_aid),
                                homekit_published_accessories::category.eq(category),
                                homekit_published_accessories::published.eq(i32::from(published)),
                                homekit_published_accessories::metadata_json.eq(&meta_str),
                                homekit_published_accessories::created_at.eq(&now_str),
                            ))
                            .execute(tx)?;
                        (next_aid, now)
                    };

                    let mode = if published {
                        "bridged_by_sentinel"
                    } else {
                        "eligible_not_published"
                    };
                    diesel::update(resources::table.filter(resources::id.eq(&res_str)))
                        .set((
                            resources::apple_home_mode.eq(mode),
                            resources::updated_at.eq(&now_str),
                        ))
                        .execute(tx)?;

                    // Increment HAP configuration number so controllers refresh accessory database
                    diesel::update(
                        homekit_bridge_state::table.filter(homekit_bridge_state::id.eq(1)),
                    )
                    .set((
                        homekit_bridge_state::config_number
                            .eq(homekit_bridge_state::config_number + 1),
                        homekit_bridge_state::updated_at.eq(&now_str),
                    ))
                    .execute(tx)?;

                    Ok(HomeKitPublishedAccessory {
                        resource_id,
                        aid,
                        category,
                        published,
                        metadata,
                        created_at,
                    })
                })
            })
            .await
    }

    pub async fn list_homekit_published(&self) -> StorageResult<Vec<HomeKitPublishedAccessory>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, i32, i32, i32, String, String)> =
                    homekit_published_accessories::table
                        .select((
                            homekit_published_accessories::resource_id,
                            homekit_published_accessories::aid,
                            homekit_published_accessories::category,
                            homekit_published_accessories::published,
                            homekit_published_accessories::metadata_json,
                            homekit_published_accessories::created_at,
                        ))
                        .order(homekit_published_accessories::aid.asc())
                        .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(HomeKitPublishedAccessory {
                        resource_id: r.0.parse().unwrap_or_default(),
                        aid: r.1,
                        category: r.2,
                        published: r.3 != 0,
                        metadata: serde_json::from_str(&r.4)?,
                        created_at: parse_dt(&r.5),
                    });
                }
                Ok(out)
            })
            .await
    }

    // ==================== USER PREFERENCES & RETENTION ====================

    pub async fn set_preference(&self, key: String, value: Value) -> StorageResult<()> {
        let val_str = serde_json::to_string(&value)?;
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::replace_into(user_preferences::table)
                    .values((
                        user_preferences::pref_key.eq(&key),
                        user_preferences::value_json.eq(&val_str),
                        user_preferences::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_preferences(&self) -> StorageResult<BTreeMap<String, Value>> {
        self.db
            .run(|conn| {
                let rows: Vec<(String, String)> = user_preferences::table
                    .select((user_preferences::pref_key, user_preferences::value_json))
                    .load(conn)?;
                let mut out = BTreeMap::new();
                for (k, v) in rows {
                    out.insert(k, serde_json::from_str(&v)?);
                }
                Ok(out)
            })
            .await
    }

    pub async fn prune_retention(
        &self,
        event_days: i64,
        audit_days: i64,
    ) -> StorageResult<(usize, usize)> {
        let event_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(event_days.max(1)));
        let audit_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(audit_days.max(1)));
        let noisy_telemetry_cutoff = fmt_dt(Utc::now() - chrono::Duration::hours(1));
        let obs_cutoff = fmt_dt(Utc::now() - chrono::Duration::days(90));
        let tv_events_cutoff =
            fmt_dt(Utc::now() - chrono::Duration::days(crate::tv_repo::TV_EVENTS_RETENTION_DAYS));
        let tv_feedback_cutoff =
            fmt_dt(Utc::now() - chrono::Duration::days(crate::tv_repo::TV_FEEDBACK_RETENTION_DAYS));
        let now = Utc::now();
        self.db
            .run(move |conn| {
                let deleted_noisy = diesel::delete(
                    domain_events::table
                        .filter(domain_events::event_type.eq("network.telemetry_updated"))
                        .filter(domain_events::timestamp.lt(&noisy_telemetry_cutoff)),
                )
                .execute(conn)?;
                let deleted_old_events = diesel::delete(
                    domain_events::table.filter(domain_events::timestamp.lt(&event_cutoff)),
                )
                .execute(conn)?;
                let deleted_audits = diesel::delete(
                    audit_records::table.filter(audit_records::created_at.lt(&audit_cutoff)),
                )
                .execute(conn)?;
                let _ = diesel::delete(
                    crate::schema::house_observations::table
                        .filter(crate::schema::house_observations::observed_at.lt(&obs_cutoff)),
                )
                .execute(conn);
                let _ = diesel::delete(
                    crate::schema::tv_events::table
                        .filter(crate::schema::tv_events::created_at.lt(&tv_events_cutoff)),
                )
                .execute(conn);
                let _ = diesel::delete(crate::schema::tv_feedback_samples::table.filter(
                    crate::schema::tv_feedback_samples::created_at.lt(&tv_feedback_cutoff),
                ))
                .execute(conn);
                // Roll `raw` (>7d) -> `5m`, `5m` (>90d) -> `1h`, and prune `1h` (>365d)
                // so long-term telemetry persists compactly in `telemetry_points`.
                let _ = super::telemetry::downsample_and_prune_telemetry_sync(conn, 7, 90, now);
                let _ =
                    diesel::connection::SimpleConnection::batch_execute(conn, "PRAGMA optimize;");
                Ok((deleted_noisy + deleted_old_events, deleted_audits))
            })
            .await
    }
}
