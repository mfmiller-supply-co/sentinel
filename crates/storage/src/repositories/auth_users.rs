#![allow(clippy::type_complexity)]

use chrono::{DateTime, Utc};
use diesel::prelude::*;

use sentinel_core::{AccessTokenSummary, ActorId, PermissionScope, RoleDefinition, TokenId};

use crate::pool::{StorageError, StorageResult};
use crate::schema::{access_tokens, admin_users, roles, sessions};

use super::{AdminUserRecord, SessionRecord, Store, fmt_dt, parse_dt};

impl Store {
    // ==================== AUTH: ADMIN USERS, SESSIONS, ACCESS TOKENS ====================

    pub async fn count_admin_users(&self) -> StorageResult<i64> {
        self.db
            .run(|conn| Ok(admin_users::table.count().get_result::<i64>(conn)?))
            .await
    }

    pub async fn create_admin_user(
        &self,
        username: String,
        password_hash: String,
        role_id: String,
    ) -> StorageResult<AdminUserRecord> {
        let id = ActorId::new();
        let now = Utc::now();
        let id_str = id.to_string();
        let now_str = fmt_dt(now);
        let u_clone = username.clone();
        let h_clone = password_hash.clone();
        let r_clone = role_id.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(admin_users::table)
                    .values((
                        admin_users::id.eq(&id_str),
                        admin_users::username.eq(&u_clone),
                        admin_users::password_hash.eq(&h_clone),
                        admin_users::role_id.eq(&r_clone),
                        admin_users::display_name.eq::<Option<String>>(None),
                        admin_users::avatar_data_url.eq::<Option<String>>(None),
                        admin_users::created_at.eq(&now_str),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AdminUserRecord {
            id,
            username,
            password_hash,
            role_id,
            display_name: None,
            avatar_data_url: None,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn find_admin_user(
        &self,
        username: String,
    ) -> StorageResult<Option<AdminUserRecord>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .filter(admin_users::username.eq(&username))
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| AdminUserRecord {
                    id: r.0.parse().unwrap_or_default(),
                    username: r.1,
                    password_hash: r.2,
                    role_id: r.3,
                    display_name: r.4,
                    avatar_data_url: r.5,
                    created_at: parse_dt(&r.6),
                    updated_at: parse_dt(&r.7),
                }))
            })
            .await
    }

    pub async fn find_admin_user_by_id(
        &self,
        id: ActorId,
    ) -> StorageResult<Option<AdminUserRecord>> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .filter(admin_users::id.eq(&id_str))
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| AdminUserRecord {
                    id: r.0.parse().unwrap_or_default(),
                    username: r.1,
                    password_hash: r.2,
                    role_id: r.3,
                    display_name: r.4,
                    avatar_data_url: r.5,
                    created_at: parse_dt(&r.6),
                    updated_at: parse_dt(&r.7),
                }))
            })
            .await
    }

    pub async fn list_admin_users(&self) -> StorageResult<Vec<AdminUserRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<(
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = admin_users::table
                    .order(admin_users::created_at.asc())
                    .select((
                        admin_users::id,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| AdminUserRecord {
                        id: r.0.parse().unwrap_or_default(),
                        username: r.1,
                        password_hash: r.2,
                        role_id: r.3,
                        display_name: r.4,
                        avatar_data_url: r.5,
                        created_at: parse_dt(&r.6),
                        updated_at: parse_dt(&r.7),
                    })
                    .collect())
            })
            .await
    }

    pub async fn update_admin_user_profile(
        &self,
        id: ActorId,
        username: String,
        display_name: Option<String>,
        avatar_data_url: Option<String>,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::username.eq(&username),
                        admin_users::display_name.eq(&display_name),
                        admin_users::avatar_data_url.eq(&avatar_data_url),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn update_admin_user_password(
        &self,
        id: ActorId,
        password_hash: String,
    ) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::password_hash.eq(&password_hash),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn update_admin_user_role(&self, id: ActorId, role_id: String) -> StorageResult<()> {
        let id_str = id.to_string();
        let now_str = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .set((
                        admin_users::role_id.eq(&role_id),
                        admin_users::updated_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_admin_user(&self, id: ActorId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::user_id.eq(&id_str)))
                    .execute(conn)?;
                diesel::delete(admin_users::table.filter(admin_users::id.eq(&id_str)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn delete_sessions_for_user(&self, id: ActorId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::user_id.eq(&id_str)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn count_active_sessions_by_user(
        &self,
    ) -> StorageResult<std::collections::HashMap<ActorId, i64>> {
        let now = Utc::now();
        self.db
            .run(move |conn| {
                let rows: Vec<(String, String)> = sessions::table
                    .select((sessions::user_id, sessions::expires_at))
                    .load(conn)?;
                let mut counts = std::collections::HashMap::new();
                for (uid, exp) in rows {
                    if parse_dt(&exp) > now
                        && let Ok(actor_id) = uid.parse::<ActorId>()
                    {
                        *counts.entry(actor_id).or_insert(0) += 1;
                    }
                }
                Ok(counts)
            })
            .await
    }

    pub async fn count_users_by_role(
        &self,
    ) -> StorageResult<std::collections::HashMap<String, i64>> {
        self.db
            .run(move |conn| {
                let rows: Vec<String> =
                    admin_users::table.select(admin_users::role_id).load(conn)?;
                let mut counts = std::collections::HashMap::new();
                for rid in rows {
                    *counts.entry(rid).or_insert(0) += 1;
                }
                Ok(counts)
            })
            .await
    }

    pub async fn list_roles(&self) -> StorageResult<Vec<RoleDefinition>> {
        self.db
            .run(|conn| {
                let rows: Vec<(
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                )> = roles::table
                    .order((
                        roles::is_system.desc(),
                        roles::created_at.asc(),
                        roles::name.asc(),
                    ))
                    .select((
                        roles::id,
                        roles::name,
                        roles::description,
                        roles::color,
                        roles::scopes_json,
                        roles::allowed_sections_json,
                        roles::is_system,
                        roles::created_at,
                        roles::updated_at,
                    ))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(RoleDefinition {
                        id: r.0,
                        name: r.1,
                        description: r.2,
                        color: r.3,
                        scopes: serde_json::from_str(&r.4).unwrap_or_default(),
                        allowed_sections: serde_json::from_str(&r.5).unwrap_or_default(),
                        is_system: r.6 != 0,
                        created_at: parse_dt(&r.7),
                        updated_at: parse_dt(&r.8),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn find_role(&self, id: String) -> StorageResult<Option<RoleDefinition>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    String,
                    String,
                )> = roles::table
                    .filter(roles::id.eq(&id))
                    .select((
                        roles::id,
                        roles::name,
                        roles::description,
                        roles::color,
                        roles::scopes_json,
                        roles::allowed_sections_json,
                        roles::is_system,
                        roles::created_at,
                        roles::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| RoleDefinition {
                    id: r.0,
                    name: r.1,
                    description: r.2,
                    color: r.3,
                    scopes: serde_json::from_str(&r.4).unwrap_or_default(),
                    allowed_sections: serde_json::from_str(&r.5).unwrap_or_default(),
                    is_system: r.6 != 0,
                    created_at: parse_dt(&r.7),
                    updated_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn upsert_role(&self, role: RoleDefinition) -> StorageResult<RoleDefinition> {
        let scopes_json = serde_json::to_string(&role.scopes)?;
        let sections_json = serde_json::to_string(&role.allowed_sections)?;
        let created_str = fmt_dt(role.created_at);
        let updated_str = fmt_dt(role.updated_at);
        let is_sys = i32::from(role.is_system);
        let r_clone = role.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(roles::table)
                    .values((
                        roles::id.eq(&r_clone.id),
                        roles::name.eq(&r_clone.name),
                        roles::description.eq(&r_clone.description),
                        roles::color.eq(&r_clone.color),
                        roles::scopes_json.eq(&scopes_json),
                        roles::allowed_sections_json.eq(&sections_json),
                        roles::is_system.eq(is_sys),
                        roles::created_at.eq(&created_str),
                        roles::updated_at.eq(&updated_str),
                    ))
                    .on_conflict(roles::id)
                    .do_update()
                    .set((
                        roles::name.eq(&r_clone.name),
                        roles::description.eq(&r_clone.description),
                        roles::color.eq(&r_clone.color),
                        roles::scopes_json.eq(&scopes_json),
                        roles::allowed_sections_json.eq(&sections_json),
                        roles::updated_at.eq(&updated_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(role)
    }

    pub async fn delete_role(&self, id: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::update(sessions::table.filter(sessions::impersonating_role_id.eq(&id)))
                    .set(sessions::impersonating_role_id.eq::<Option<String>>(None))
                    .execute(conn)?;
                diesel::delete(roles::table.filter(roles::id.eq(&id))).execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn create_session(&self, session: SessionRecord) -> StorageResult<()> {
        let user_str = session.user_id.to_string();
        let exp_str = fmt_dt(session.expires_at);
        let cat_str = fmt_dt(session.created_at);
        self.db
            .run(move |conn| {
                diesel::insert_into(sessions::table)
                    .values((
                        sessions::token_hash.eq(&session.token_hash),
                        sessions::user_id.eq(&user_str),
                        sessions::csrf_token.eq(&session.csrf_token),
                        sessions::impersonating_role_id.eq(&session.impersonating_role_id),
                        sessions::expires_at.eq(&exp_str),
                        sessions::created_at.eq(&cat_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn set_session_impersonating_role(
        &self,
        token_hash: String,
        impersonating_role_id: Option<String>,
    ) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::update(sessions::table.filter(sessions::token_hash.eq(&token_hash)))
                    .set(sessions::impersonating_role_id.eq(impersonating_role_id))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn find_session(
        &self,
        token_hash: String,
    ) -> StorageResult<Option<(SessionRecord, AdminUserRecord)>> {
        self.db
            .run(move |conn| {
                let row: Option<(
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                )> = sessions::table
                    .inner_join(admin_users::table)
                    .filter(sessions::token_hash.eq(&token_hash))
                    .select((
                        sessions::token_hash,
                        sessions::user_id,
                        sessions::csrf_token,
                        sessions::impersonating_role_id,
                        sessions::expires_at,
                        sessions::created_at,
                        admin_users::username,
                        admin_users::password_hash,
                        admin_users::role_id,
                        admin_users::display_name,
                        admin_users::avatar_data_url,
                        admin_users::created_at,
                        admin_users::updated_at,
                    ))
                    .first(conn)
                    .optional()?;
                Ok(row.map(|r| {
                    let uid: ActorId = r.1.parse().unwrap_or_default();
                    (
                        SessionRecord {
                            token_hash: r.0,
                            user_id: uid,
                            csrf_token: r.2,
                            impersonating_role_id: r.3,
                            expires_at: parse_dt(&r.4),
                            created_at: parse_dt(&r.5),
                        },
                        AdminUserRecord {
                            id: uid,
                            username: r.6,
                            password_hash: r.7,
                            role_id: r.8,
                            display_name: r.9,
                            avatar_data_url: r.10,
                            created_at: parse_dt(&r.11),
                            updated_at: parse_dt(&r.12),
                        },
                    )
                }))
            })
            .await
    }

    pub async fn delete_session(&self, token_hash: String) -> StorageResult<()> {
        self.db
            .run(move |conn| {
                diesel::delete(sessions::table.filter(sessions::token_hash.eq(&token_hash)))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_access_token(
        &self,
        id: TokenId,
        name: String,
        prefix: String,
        token_hash: String,
        agent_type: String,
        scopes: Vec<PermissionScope>,
        expires_at: Option<DateTime<Utc>>,
    ) -> StorageResult<AccessTokenSummary> {
        let now = Utc::now();
        let id_str = id.to_string();
        let scopes_json = serde_json::to_string(&scopes)?;
        let exp_str = expires_at.map(fmt_dt);
        let now_str = fmt_dt(now);
        let n_c = name.clone();
        let p_c = prefix.clone();
        let a_c = agent_type.clone();
        self.db
            .run(move |conn| {
                diesel::insert_into(access_tokens::table)
                    .values((
                        access_tokens::id.eq(&id_str),
                        access_tokens::name.eq(&n_c),
                        access_tokens::prefix.eq(&p_c),
                        access_tokens::token_hash.eq(&token_hash),
                        access_tokens::agent_type.eq(&a_c),
                        access_tokens::scopes_json.eq(&scopes_json),
                        access_tokens::revoked.eq(0),
                        access_tokens::expires_at.eq(&exp_str),
                        access_tokens::created_at.eq(&now_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;

        Ok(AccessTokenSummary {
            id,
            name,
            prefix,
            agent_type,
            scopes,
            revoked: false,
            last_used_at: None,
            expires_at,
            created_at: now,
        })
    }

    pub async fn verify_access_token(
        &self,
        token_hash: String,
    ) -> StorageResult<Option<AccessTokenSummary>> {
        let now = Utc::now();
        let now_str = fmt_dt(now);
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    Option<String>,
                    Option<String>,
                    String,
                );
                let row: Option<Row> = access_tokens::table
                    .filter(access_tokens::token_hash.eq(&token_hash))
                    .select((
                        access_tokens::id,
                        access_tokens::name,
                        access_tokens::prefix,
                        access_tokens::agent_type,
                        access_tokens::scopes_json,
                        access_tokens::revoked,
                        access_tokens::last_used_at,
                        access_tokens::expires_at,
                        access_tokens::created_at,
                    ))
                    .first(conn)
                    .optional()?;
                let Some(r) = row else {
                    return Ok(None);
                };
                let revoked = r.5 != 0;
                let expires_at = r.7.as_deref().map(parse_dt);
                if revoked || expires_at.is_some_and(|e| e < now) {
                    return Ok(None);
                }
                let _ = diesel::update(access_tokens::table.filter(access_tokens::id.eq(&r.0)))
                    .set(access_tokens::last_used_at.eq(Some(&now_str)))
                    .execute(conn);
                Ok(Some(AccessTokenSummary {
                    id: r.0.parse().unwrap_or_default(),
                    name: r.1,
                    prefix: r.2,
                    agent_type: r.3,
                    scopes: serde_json::from_str(&r.4)?,
                    revoked,
                    last_used_at: Some(now),
                    expires_at,
                    created_at: parse_dt(&r.8),
                }))
            })
            .await
    }

    pub async fn list_access_tokens(&self) -> StorageResult<Vec<AccessTokenSummary>> {
        self.db
            .run(|conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    Option<String>,
                    Option<String>,
                    String,
                );
                let rows: Vec<Row> = access_tokens::table
                    .select((
                        access_tokens::id,
                        access_tokens::name,
                        access_tokens::prefix,
                        access_tokens::agent_type,
                        access_tokens::scopes_json,
                        access_tokens::revoked,
                        access_tokens::last_used_at,
                        access_tokens::expires_at,
                        access_tokens::created_at,
                    ))
                    .order(access_tokens::created_at.desc())
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(AccessTokenSummary {
                        id: r.0.parse().unwrap_or_default(),
                        name: r.1,
                        prefix: r.2,
                        agent_type: r.3,
                        scopes: serde_json::from_str(&r.4)?,
                        revoked: r.5 != 0,
                        last_used_at: r.6.as_deref().map(parse_dt),
                        expires_at: r.7.as_deref().map(parse_dt),
                        created_at: parse_dt(&r.8),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn revoke_access_token(&self, id: TokenId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::update(access_tokens::table.filter(access_tokens::id.eq(&id_str)))
                    .set(access_tokens::revoked.eq(1))
                    .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("token {id_str}")));
                }
                Ok(())
            })
            .await
    }
}
