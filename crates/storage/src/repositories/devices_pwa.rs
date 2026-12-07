#![allow(clippy::type_complexity)]

use chrono::Utc;
use diesel::prelude::*;

use sentinel_core::ActorId;

use crate::pool::StorageResult;
use crate::schema::{linked_devices, push_subscriptions, user_passkeys};

use super::{
    LinkedDeviceDbRow, LinkedDeviceRecord, PushSubscriptionRecord, Store, UpdateLinkedDevicePatch,
    UpsertLinkedDeviceRecord, UserPasskeyRecord, fmt_dt, parse_dt,
};

impl Store {
    // ── Web Push Subscriptions ───────────────────────────────────────────────

    pub async fn upsert_push_subscription(
        &self,
        sub: PushSubscriptionRecord,
    ) -> StorageResult<PushSubscriptionRecord> {
        let uid = sub.user_id.to_string();
        let created_str = fmt_dt(sub.created_at);
        let nd = i32::from(sub.notify_doorbell);
        let ndet = i32::from(sub.notify_detections);
        let s_clone = sub.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(push_subscriptions::table)
                    .values((
                        push_subscriptions::id.eq(&s_clone.id),
                        push_subscriptions::user_id.eq(&uid),
                        push_subscriptions::endpoint.eq(&s_clone.endpoint),
                        push_subscriptions::p256dh.eq(&s_clone.p256dh),
                        push_subscriptions::auth_secret.eq(&s_clone.auth_secret),
                        push_subscriptions::device_label.eq(&s_clone.device_label),
                        push_subscriptions::notify_doorbell.eq(nd),
                        push_subscriptions::notify_detections.eq(ndet),
                        push_subscriptions::created_at.eq(&created_str),
                        push_subscriptions::last_used_at.eq::<Option<String>>(None),
                    ))
                    .on_conflict(push_subscriptions::endpoint)
                    .do_update()
                    .set((
                        push_subscriptions::user_id.eq(&uid),
                        push_subscriptions::p256dh.eq(&s_clone.p256dh),
                        push_subscriptions::auth_secret.eq(&s_clone.auth_secret),
                        push_subscriptions::device_label.eq(&s_clone.device_label),
                        push_subscriptions::notify_doorbell.eq(nd),
                        push_subscriptions::notify_detections.eq(ndet),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(sub)
    }

    pub async fn list_push_subscriptions(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<PushSubscriptionRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                type PushRow = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    i32,
                    String,
                    Option<String>,
                );
                let mut query = push_subscriptions::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(push_subscriptions::user_id.eq(uid));
                }
                let rows: Vec<PushRow> = query
                    .order(push_subscriptions::created_at.desc())
                    .select((
                        push_subscriptions::id,
                        push_subscriptions::user_id,
                        push_subscriptions::endpoint,
                        push_subscriptions::p256dh,
                        push_subscriptions::auth_secret,
                        push_subscriptions::device_label,
                        push_subscriptions::notify_doorbell,
                        push_subscriptions::notify_detections,
                        push_subscriptions::created_at,
                        push_subscriptions::last_used_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| PushSubscriptionRecord {
                        id: r.0,
                        user_id: r.1.parse().unwrap_or_default(),
                        endpoint: r.2,
                        p256dh: r.3,
                        auth_secret: r.4,
                        device_label: r.5,
                        notify_doorbell: r.6 != 0,
                        notify_detections: r.7 != 0,
                        created_at: parse_dt(&r.8),
                        last_used_at: r.9.as_deref().map(parse_dt),
                    })
                    .collect())
            })
            .await
    }

    pub async fn delete_push_subscription_by_endpoint(
        &self,
        endpoint: String,
    ) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    push_subscriptions::table.filter(push_subscriptions::endpoint.eq(&endpoint)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_push_subscription_by_id(&self, id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(push_subscriptions::table.filter(push_subscriptions::id.eq(&id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn touch_push_subscription(&self, endpoint: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(
                    push_subscriptions::table.filter(push_subscriptions::endpoint.eq(&endpoint)),
                )
                .set(push_subscriptions::last_used_at.eq(Some(&now_str)))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    // ── WebAuthn Passkeys ────────────────────────────────────────────────────

    pub async fn insert_user_passkey(&self, pk: UserPasskeyRecord) -> StorageResult<()> {
        let uid = pk.user_id.to_string();
        let transports_json = serde_json::to_string(&pk.transports)?;
        let created_str = fmt_dt(pk.created_at);
        let sc = pk.sign_count as i32;
        self.db
            .run(move |conn| {
                diesel::insert_into(user_passkeys::table)
                    .values((
                        user_passkeys::credential_id.eq(&pk.credential_id),
                        user_passkeys::user_id.eq(&uid),
                        user_passkeys::public_key_hex.eq(&pk.public_key_hex),
                        user_passkeys::sign_count.eq(sc),
                        user_passkeys::label.eq(&pk.label),
                        user_passkeys::transports_json.eq(&transports_json),
                        user_passkeys::created_at.eq(&created_str),
                        user_passkeys::last_used_at.eq::<Option<String>>(None),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_user_passkeys(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<UserPasskeyRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                type PkRow = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let mut query = user_passkeys::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(user_passkeys::user_id.eq(uid));
                }
                let rows: Vec<PkRow> = query
                    .order(user_passkeys::created_at.desc())
                    .select((
                        user_passkeys::credential_id,
                        user_passkeys::user_id,
                        user_passkeys::public_key_hex,
                        user_passkeys::sign_count,
                        user_passkeys::label,
                        user_passkeys::transports_json,
                        user_passkeys::created_at,
                        user_passkeys::last_used_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| UserPasskeyRecord {
                        credential_id: r.0,
                        user_id: r.1.parse().unwrap_or_default(),
                        public_key_hex: r.2,
                        sign_count: u32::try_from(r.3.max(0)).unwrap_or(0),
                        label: r.4,
                        transports: serde_json::from_str(&r.5).unwrap_or_default(),
                        created_at: parse_dt(&r.6),
                        last_used_at: r.7.as_deref().map(parse_dt),
                    })
                    .collect())
            })
            .await
    }

    pub async fn find_user_passkey(
        &self,
        credential_id: String,
    ) -> StorageResult<Option<UserPasskeyRecord>> {
        self.db
            .run(move |conn| {
                type PkRow = (
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let row: Option<PkRow> = user_passkeys::table
                    .filter(user_passkeys::credential_id.eq(&credential_id))
                    .select((
                        user_passkeys::credential_id,
                        user_passkeys::user_id,
                        user_passkeys::public_key_hex,
                        user_passkeys::sign_count,
                        user_passkeys::label,
                        user_passkeys::transports_json,
                        user_passkeys::created_at,
                        user_passkeys::last_used_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| UserPasskeyRecord {
                    credential_id: r.0,
                    user_id: r.1.parse().unwrap_or_default(),
                    public_key_hex: r.2,
                    sign_count: u32::try_from(r.3.max(0)).unwrap_or(0),
                    label: r.4,
                    transports: serde_json::from_str(&r.5).unwrap_or_default(),
                    created_at: parse_dt(&r.6),
                    last_used_at: r.7.as_deref().map(parse_dt),
                }))
            })
            .await
    }

    pub async fn update_user_passkey_usage(
        &self,
        credential_id: String,
        sign_count: u32,
    ) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        let sc = sign_count as i32;
        self.db
            .run(move |conn| {
                diesel::update(
                    user_passkeys::table.filter(user_passkeys::credential_id.eq(&credential_id)),
                )
                .set((
                    user_passkeys::sign_count.eq(sc),
                    user_passkeys::last_used_at.eq(Some(&now_str)),
                ))
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_user_passkey(&self, credential_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(
                    user_passkeys::table.filter(user_passkeys::credential_id.eq(&credential_id)),
                )
                .execute(conn)?;
                Ok(())
            })
            .await
    }

    // ── Linked Client Devices ────────────────────────────────────────────────

    pub async fn upsert_linked_device(
        &self,
        input: UpsertLinkedDeviceRecord,
    ) -> StorageResult<LinkedDeviceRecord> {
        let now = Utc::now();
        let now_str = fmt_dt(now);
        let uid = input.user_id.to_string();
        let is_pwa_i = i32::from(input.is_pwa);
        self.db
            .run(move |conn| {
                let existing: Option<LinkedDeviceDbRow> = linked_devices::table
                    .filter(linked_devices::id.eq(&input.id))
                    .first(conn)
                    .optional()?;

                if let Some(row) = existing {
                    let same_user = row.user_id == uid;
                    let was_revoked = row.revoked != 0;
                    let same_session = input.session_token_hash.is_some()
                        && row.session_token_hash.as_deref() == input.session_token_hash.as_deref();

                    if same_user && was_revoked && same_session {
                        return Ok(LinkedDeviceRecord::from(row));
                    }

                    let final_name = if same_user && !row.device_name.trim().is_empty() {
                        row.device_name
                    } else {
                        input.device_name.clone()
                    };
                    let final_kind = if same_user && !row.device_kind.trim().is_empty() {
                        row.device_kind
                    } else {
                        input.device_kind.clone()
                    };
                    let final_push_muted = if same_user {
                        row.push_muted != 0
                    } else {
                        false
                    };
                    let final_default_route = if same_user { row.default_route } else { None };
                    let final_room_context = if same_user { row.room_context } else { None };
                    let final_wall_cfg_json = if same_user {
                        row.wall_config_json
                    } else {
                        "{}".to_string()
                    };
                    let final_session_hash = input.session_token_hash.or(row.session_token_hash);

                    diesel::update(linked_devices::table.filter(linked_devices::id.eq(&input.id)))
                        .set((
                            linked_devices::user_id.eq(&uid),
                            linked_devices::device_name.eq(&final_name),
                            linked_devices::device_kind.eq(&final_kind),
                            linked_devices::platform.eq(&input.platform),
                            linked_devices::browser.eq(&input.browser),
                            linked_devices::is_pwa.eq(is_pwa_i),
                            linked_devices::user_agent.eq(&input.user_agent),
                            linked_devices::last_ip.eq(&input.last_ip),
                            linked_devices::session_token_hash.eq(&final_session_hash),
                            linked_devices::push_muted.eq(i32::from(final_push_muted)),
                            linked_devices::default_route.eq(&final_default_route),
                            linked_devices::room_context.eq(&final_room_context),
                            linked_devices::wall_config_json.eq(&final_wall_cfg_json),
                            linked_devices::revoked.eq(0),
                            linked_devices::last_seen_at.eq(&now_str),
                            linked_devices::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;

                    Ok(LinkedDeviceRecord {
                        id: input.id,
                        user_id: input.user_id,
                        device_name: final_name,
                        device_kind: final_kind,
                        platform: input.platform,
                        browser: input.browser,
                        is_pwa: input.is_pwa,
                        user_agent: input.user_agent,
                        last_ip: input.last_ip,
                        session_token_hash: final_session_hash,
                        push_muted: final_push_muted,
                        default_route: final_default_route,
                        room_context: final_room_context,
                        wall_config: serde_json::from_str(&final_wall_cfg_json)
                            .unwrap_or_else(|_| serde_json::json!({})),
                        trust_status: row.trust_status,
                        trust_expires_at: row.trust_expires_at.as_deref().map(parse_dt),
                        lan_only: row.lan_only != 0,
                        revoked: false,
                        last_seen_at: now,
                        created_at: parse_dt(&row.created_at),
                        updated_at: now,
                    })
                } else {
                    diesel::insert_into(linked_devices::table)
                        .values((
                            linked_devices::id.eq(&input.id),
                            linked_devices::user_id.eq(&uid),
                            linked_devices::device_name.eq(&input.device_name),
                            linked_devices::device_kind.eq(&input.device_kind),
                            linked_devices::platform.eq(&input.platform),
                            linked_devices::browser.eq(&input.browser),
                            linked_devices::is_pwa.eq(is_pwa_i),
                            linked_devices::user_agent.eq(&input.user_agent),
                            linked_devices::last_ip.eq(&input.last_ip),
                            linked_devices::session_token_hash.eq(&input.session_token_hash),
                            linked_devices::push_muted.eq(0),
                            linked_devices::default_route.eq::<Option<String>>(None),
                            linked_devices::revoked.eq(0),
                            linked_devices::last_seen_at.eq(&now_str),
                            linked_devices::created_at.eq(&now_str),
                            linked_devices::updated_at.eq(&now_str),
                        ))
                        .execute(conn)?;

                    Ok(LinkedDeviceRecord {
                        id: input.id,
                        user_id: input.user_id,
                        device_name: input.device_name,
                        device_kind: input.device_kind,
                        platform: input.platform,
                        browser: input.browser,
                        is_pwa: input.is_pwa,
                        user_agent: input.user_agent,
                        last_ip: input.last_ip,
                        session_token_hash: input.session_token_hash,
                        push_muted: false,
                        default_route: None,
                        room_context: None,
                        wall_config: serde_json::json!({}),
                        trust_status: "approved".to_string(),
                        trust_expires_at: None,
                        lan_only: false,
                        revoked: false,
                        last_seen_at: now,
                        created_at: now,
                        updated_at: now,
                    })
                }
            })
            .await
    }

    pub async fn list_linked_devices(
        &self,
        user_id: Option<ActorId>,
    ) -> StorageResult<Vec<LinkedDeviceRecord>> {
        let uid_filter = user_id.map(|id| id.to_string());
        self.db
            .run(move |conn| {
                let mut query = linked_devices::table.into_boxed();
                if let Some(uid) = uid_filter {
                    query = query.filter(linked_devices::user_id.eq(uid));
                }
                let rows: Vec<LinkedDeviceDbRow> = query
                    .filter(linked_devices::revoked.eq(0))
                    .order(linked_devices::last_seen_at.desc())
                    .load(conn)?;
                Ok(rows.into_iter().map(LinkedDeviceRecord::from).collect())
            })
            .await
    }

    pub async fn find_linked_device(
        &self,
        device_id: String,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<LinkedDeviceDbRow> = linked_devices::table
                    .filter(linked_devices::id.eq(&device_id))
                    .first(conn)
                    .optional()?;
                Ok(row.map(LinkedDeviceRecord::from))
            })
            .await
    }

    pub async fn update_linked_device(
        &self,
        device_id: String,
        patch: UpdateLinkedDevicePatch,
    ) -> StorageResult<Option<LinkedDeviceRecord>> {
        let now_str = fmt_dt(Utc::now());
        let id_c = device_id.clone();
        self.db
            .run(move |conn| {
                let Some(existing) = linked_devices::table
                    .filter(linked_devices::id.eq(&id_c))
                    .select((
                        linked_devices::device_name,
                        linked_devices::device_kind,
                        linked_devices::push_muted,
                        linked_devices::default_route,
                        linked_devices::room_context,
                        linked_devices::wall_config_json,
                    ))
                    .first::<(String, String, i32, Option<String>, Option<String>, String)>(conn)
                    .optional()?
                else {
                    return Ok(());
                };

                let next_name = patch.device_name.unwrap_or(existing.0);
                let next_kind = patch.device_kind.unwrap_or(existing.1);
                let next_muted = patch.push_muted.map_or(existing.2, i32::from);
                let next_route = match patch.default_route {
                    Some(v) => v,
                    None => existing.3,
                };
                let next_room_context = match patch.room_context {
                    Some(v) => v,
                    None => existing.4,
                };
                let next_wall_cfg_json = match patch.wall_config {
                    Some(v) => serde_json::to_string(&v).unwrap_or(existing.5),
                    None => existing.5,
                };

                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&id_c)))
                    .set((
                        linked_devices::device_name.eq(&next_name),
                        linked_devices::device_kind.eq(&next_kind),
                        linked_devices::push_muted.eq(next_muted),
                        linked_devices::default_route.eq(&next_route),
                        linked_devices::room_context.eq(&next_room_context),
                        linked_devices::wall_config_json.eq(&next_wall_cfg_json),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        self.find_linked_device(device_id).await
    }

    pub async fn touch_linked_device_seen(&self, device_id: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .set((
                        linked_devices::last_seen_at.eq(&now_str),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn revoke_linked_device(&self, device_id: String) -> StorageResult<()> {
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .set((
                        linked_devices::revoked.eq(1),
                        linked_devices::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_linked_device(&self, device_id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(linked_devices::table.filter(linked_devices::id.eq(&device_id)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }
}
