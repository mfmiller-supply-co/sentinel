//! Diesel persistence for Sentinel Personal Workspace, Launcher Apps, Workspaces,
//! Custom Themes, Content-Addressed Asset Metadata, RSS/Atom Feeds, and Health History.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde_json::{Value, json};

use sentinel_core::{
    AppHealthConfig, AppHealthHistoryPoint, AppHealthState, AppHealthStatus, AppOpenMode,
    CachedAssetRecord, CustomThemeRecord, FeedArticle, FeedSubscription, IconRef, LauncherApp,
    ResourceId, WidgetInstance, Workspace, WorkspaceSection,
};

use crate::pool::{StorageError, StorageResult};
use crate::repositories::Store;
use crate::schema::{
    app_health_history, cached_assets, custom_themes, feed_articles, feed_subscriptions,
    launcher_apps, launcher_workspaces, user_preferences,
};

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

fn parse_open_mode(s: &str) -> AppOpenMode {
    match s {
        "same_tab" => AppOpenMode::SameTab,
        "popup" => AppOpenMode::Popup,
        _ => AppOpenMode::NewTab,
    }
}

fn fmt_open_mode(m: AppOpenMode) -> &'static str {
    match m {
        AppOpenMode::NewTab => "new_tab",
        AppOpenMode::SameTab => "same_tab",
        AppOpenMode::Popup => "popup",
    }
}

fn parse_health_state(s: &str) -> AppHealthState {
    match s {
        "online" => AppHealthState::Online,
        "degraded" => AppHealthState::Degraded,
        "offline" => AppHealthState::Offline,
        _ => AppHealthState::Unknown,
    }
}

fn fmt_health_state(s: AppHealthState) -> &'static str {
    match s {
        AppHealthState::Online => "online",
        AppHealthState::Degraded => "degraded",
        AppHealthState::Offline => "offline",
        AppHealthState::Unknown => "unknown",
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = launcher_apps)]
struct LauncherAppRow {
    id: String,
    name: String,
    description: Option<String>,
    url: String,
    local_url: Option<String>,
    external_url: Option<String>,
    icon_json: String,
    categories_json: String,
    tags_json: String,
    group_name: Option<String>,
    favorite: i32,
    open_mode: String,
    shortcut: Option<String>,
    resource_id: Option<String>,
    health_check_json: Option<String>,
    health_status_json: String,
    launch_count: i64,
    last_launched_at: Option<String>,
    archived: i32,
    display_order: i32,
    display_prefs_json: String,
    created_at: String,
    updated_at: String,
}

impl LauncherAppRow {
    fn into_model(self) -> StorageResult<LauncherApp> {
        let icon: IconRef = serde_json::from_str(&self.icon_json).unwrap_or_default();
        let categories: Vec<String> =
            serde_json::from_str(&self.categories_json).unwrap_or_default();
        let tags: Vec<String> = serde_json::from_str(&self.tags_json).unwrap_or_default();
        let health_check: Option<AppHealthConfig> = self
            .health_check_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok());
        let health_status: AppHealthStatus =
            serde_json::from_str(&self.health_status_json).unwrap_or_default();
        let display_prefs: Value =
            serde_json::from_str(&self.display_prefs_json).unwrap_or_else(|_| json!({}));
        let resource_id: Option<ResourceId> =
            self.resource_id.as_deref().and_then(|s| s.parse().ok());

        Ok(LauncherApp {
            id: self.id,
            name: self.name,
            description: self.description,
            url: self.url,
            local_url: self.local_url,
            external_url: self.external_url,
            icon,
            categories,
            tags,
            group_name: self.group_name,
            favorite: self.favorite != 0,
            open_mode: parse_open_mode(&self.open_mode),
            shortcut: self.shortcut,
            resource_id,
            health_check,
            health_status,
            launch_count: self.launch_count,
            last_launched_at: self.last_launched_at.as_deref().map(parse_dt),
            archived: self.archived != 0,
            display_order: self.display_order,
            display_prefs,
            created_at: parse_dt(&self.created_at),
            updated_at: parse_dt(&self.updated_at),
        })
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = launcher_workspaces)]
struct WorkspaceRow {
    id: String,
    name: String,
    slug: String,
    icon_json: String,
    is_default: i32,
    theme_override: Option<String>,
    background_json: String,
    density: String,
    schema_version: i32,
    revision: i64,
    display_order: i32,
    sections_json: String,
    created_at: String,
    updated_at: String,
}

impl WorkspaceRow {
    fn into_model(self) -> Workspace {
        let icon: IconRef = serde_json::from_str(&self.icon_json).unwrap_or_default();
        let background: Value =
            serde_json::from_str(&self.background_json).unwrap_or_else(|_| json!({}));
        let sections: Vec<WorkspaceSection> =
            serde_json::from_str(&self.sections_json).unwrap_or_default();
        Workspace {
            id: self.id,
            name: self.name,
            slug: self.slug,
            icon,
            is_default: self.is_default != 0,
            theme_override: self.theme_override,
            background,
            density: self.density,
            schema_version: self.schema_version.max(1) as u32,
            revision: self.revision,
            display_order: self.display_order,
            sections,
            created_at: parse_dt(&self.created_at),
            updated_at: parse_dt(&self.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = custom_themes)]
struct CustomThemeRow {
    id: String,
    name: String,
    schema_version: i32,
    base_mode: String,
    author: Option<String>,
    license: Option<String>,
    is_favorite: i32,
    palette_json: String,
    tokens_json: String,
    created_at: String,
    updated_at: String,
}

impl CustomThemeRow {
    fn into_model(self) -> CustomThemeRecord {
        let palette: BTreeMap<String, String> =
            serde_json::from_str(&self.palette_json).unwrap_or_default();
        let tokens: BTreeMap<String, String> =
            serde_json::from_str(&self.tokens_json).unwrap_or_default();
        CustomThemeRecord {
            id: self.id,
            name: self.name,
            schema_version: self.schema_version.max(1) as u32,
            base_mode: self.base_mode,
            author: self.author,
            license: self.license,
            is_favorite: self.is_favorite != 0,
            palette,
            tokens,
            created_at: parse_dt(&self.created_at),
            updated_at: parse_dt(&self.updated_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = cached_assets)]
struct CachedAssetRow {
    hash: String,
    source_url: Option<String>,
    mime_type: String,
    size_bytes: i64,
    etag: Option<String>,
    last_modified: Option<String>,
    created_at: String,
    last_accessed_at: String,
}

impl CachedAssetRow {
    fn into_model(self) -> CachedAssetRecord {
        CachedAssetRecord {
            hash: self.hash,
            source_url: self.source_url,
            mime_type: self.mime_type,
            size_bytes: self.size_bytes,
            etag: self.etag,
            last_modified: self.last_modified,
            created_at: parse_dt(&self.created_at),
            last_accessed_at: parse_dt(&self.last_accessed_at),
        }
    }
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = feed_subscriptions)]
struct FeedSubRow {
    id: String,
    title: String,
    feed_url: String,
    site_url: Option<String>,
    category: Option<String>,
    collection: Option<String>,
    refresh_interval_secs: i64,
    etag: Option<String>,
    last_modified: Option<String>,
    last_fetched_at: Option<String>,
    last_error: Option<String>,
    consecutive_errors: i32,
    created_at: String,
    updated_at: String,
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = feed_articles)]
struct FeedArticleRow {
    id: String,
    feed_id: String,
    guid: String,
    title: String,
    url: String,
    author: Option<String>,
    summary: Option<String>,
    sanitized_html: Option<String>,
    published_at: Option<String>,
    is_read: i32,
    is_saved: i32,
    created_at: String,
}

impl Store {
    // ── User Preferences (appearance, shortcuts, search engines) ─────────────

    pub async fn get_preference(&self, key: &str) -> StorageResult<Option<Value>> {
        let k = key.to_string();
        self.db
            .run(move |conn| {
                let row: Option<String> = user_preferences::table
                    .filter(user_preferences::pref_key.eq(&k))
                    .select(user_preferences::value_json)
                    .first(conn)
                    .optional()?;
                row.map(|s| serde_json::from_str(&s).map_err(StorageError::from))
                    .transpose()
            })
            .await
    }

    // ── Launcher Applications & Bookmarks ────────────────────────────────────

    pub async fn list_launcher_apps(
        &self,
        include_archived: bool,
    ) -> StorageResult<Vec<LauncherApp>> {
        self.db
            .run(move |conn| {
                let rows: Vec<LauncherAppRow> = if include_archived {
                    launcher_apps::table
                        .select(LauncherAppRow::as_select())
                        .order((
                            launcher_apps::display_order.asc(),
                            launcher_apps::name.asc(),
                        ))
                        .load(conn)?
                } else {
                    launcher_apps::table
                        .filter(launcher_apps::archived.eq(0))
                        .select(LauncherAppRow::as_select())
                        .order((
                            launcher_apps::display_order.asc(),
                            launcher_apps::name.asc(),
                        ))
                        .load(conn)?
                };
                rows.into_iter().map(LauncherAppRow::into_model).collect()
            })
            .await
    }

    pub async fn get_launcher_app(&self, id: &str) -> StorageResult<LauncherApp> {
        let app_id = id.to_string();
        self.db
            .run(move |conn| {
                let row: LauncherAppRow = launcher_apps::table
                    .filter(launcher_apps::id.eq(&app_id))
                    .select(LauncherAppRow::as_select())
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("launcher app {app_id}")))?;
                row.into_model()
            })
            .await
    }

    pub async fn upsert_launcher_app(&self, app: &LauncherApp) -> StorageResult<LauncherApp> {
        let mut model = app.clone();
        let now = Utc::now();
        if model.id.trim().is_empty() {
            model.id = uuid::Uuid::now_v7().to_string();
            model.created_at = now;
        }
        model.updated_at = now;

        let icon_json = serde_json::to_string(&model.icon)?;
        let cats_json = serde_json::to_string(&model.categories)?;
        let tags_json = serde_json::to_string(&model.tags)?;
        let hc_json = model
            .health_check
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let hs_json = serde_json::to_string(&model.health_status)?;
        let prefs_json = serde_json::to_string(&model.display_prefs)?;
        let res_id_str = model.resource_id.map(|r| r.to_string());
        let last_launch = model.last_launched_at.map(fmt_dt);
        let created = fmt_dt(model.created_at);
        let updated = fmt_dt(model.updated_at);
        let out = model.clone();

        self.db
            .run(move |conn| {
                diesel::replace_into(launcher_apps::table)
                    .values((
                        launcher_apps::id.eq(&model.id),
                        launcher_apps::name.eq(&model.name),
                        launcher_apps::description.eq(&model.description),
                        launcher_apps::url.eq(&model.url),
                        launcher_apps::local_url.eq(&model.local_url),
                        launcher_apps::external_url.eq(&model.external_url),
                        launcher_apps::icon_json.eq(&icon_json),
                        launcher_apps::categories_json.eq(&cats_json),
                        launcher_apps::tags_json.eq(&tags_json),
                        launcher_apps::group_name.eq(&model.group_name),
                        launcher_apps::favorite.eq(i32::from(model.favorite)),
                        launcher_apps::open_mode.eq(fmt_open_mode(model.open_mode)),
                        launcher_apps::shortcut.eq(&model.shortcut),
                        launcher_apps::resource_id.eq(&res_id_str),
                        launcher_apps::health_check_json.eq(&hc_json),
                        launcher_apps::health_status_json.eq(&hs_json),
                        launcher_apps::launch_count.eq(model.launch_count),
                        launcher_apps::last_launched_at.eq(&last_launch),
                        launcher_apps::archived.eq(i32::from(model.archived)),
                        launcher_apps::display_order.eq(model.display_order),
                        launcher_apps::display_prefs_json.eq(&prefs_json),
                        launcher_apps::created_at.eq(&created),
                        launcher_apps::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn delete_launcher_app(&self, id: &str) -> StorageResult<()> {
        let app_id = id.to_string();
        self.db
            .run(move |conn| {
                let count =
                    diesel::delete(launcher_apps::table.filter(launcher_apps::id.eq(&app_id)))
                        .execute(conn)?;
                if count == 0 {
                    return Err(StorageError::NotFound(format!("launcher app {app_id}")));
                }
                Ok(())
            })
            .await
    }

    pub async fn reorder_launcher_apps(
        &self,
        items: Vec<(String, Option<String>, i32)>,
    ) -> StorageResult<()> {
        let now = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    for (app_id, group_name, order) in items {
                        diesel::update(launcher_apps::table.filter(launcher_apps::id.eq(&app_id)))
                            .set((
                                launcher_apps::group_name.eq(&group_name),
                                launcher_apps::display_order.eq(order),
                                launcher_apps::updated_at.eq(&now),
                            ))
                            .execute(tx)?;
                    }
                    Ok(())
                })
            })
            .await
    }

    pub async fn record_app_launch(&self, id: &str) -> StorageResult<LauncherApp> {
        let app_id = id.to_string();
        let now = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                diesel::update(launcher_apps::table.filter(launcher_apps::id.eq(&app_id)))
                    .set((
                        launcher_apps::launch_count.eq(launcher_apps::launch_count + 1),
                        launcher_apps::last_launched_at.eq(&now),
                        launcher_apps::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                let row: LauncherAppRow = launcher_apps::table
                    .filter(launcher_apps::id.eq(&app_id))
                    .select(LauncherAppRow::as_select())
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("launcher app {app_id}")))?;
                row.into_model()
            })
            .await
    }

    pub async fn update_app_health(
        &self,
        app_id: &str,
        status: &AppHealthStatus,
    ) -> StorageResult<()> {
        let id = app_id.to_string();
        let hs_json = serde_json::to_string(status)?;
        let state_str = fmt_health_state(status.state).to_string();
        let status_code = status.status_code.map(i32::from);
        let latency_ms = status.latency_ms.map(|v| v as i64);
        let err = status.error.clone();
        let checked = fmt_dt(status.last_checked_at.unwrap_or_else(Utc::now));
        let hist_id = uuid::Uuid::now_v7().to_string();

        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    diesel::update(launcher_apps::table.filter(launcher_apps::id.eq(&id)))
                        .set((
                            launcher_apps::health_status_json.eq(&hs_json),
                            launcher_apps::updated_at.eq(&checked),
                        ))
                        .execute(tx)?;
                    diesel::insert_into(app_health_history::table)
                        .values((
                            app_health_history::id.eq(&hist_id),
                            app_health_history::app_id.eq(&id),
                            app_health_history::state.eq(&state_str),
                            app_health_history::status_code.eq(status_code),
                            app_health_history::latency_ms.eq(latency_ms),
                            app_health_history::error.eq(&err),
                            app_health_history::checked_at.eq(&checked),
                        ))
                        .execute(tx)?;
                    Ok(())
                })
            })
            .await
    }

    pub async fn list_app_health_history(
        &self,
        app_id: &str,
        limit: i64,
    ) -> StorageResult<Vec<AppHealthHistoryPoint>> {
        let id = app_id.to_string();
        self.db
            .run(move |conn| {
                type HealthHistoryRow = (
                    String,
                    String,
                    Option<i32>,
                    Option<i64>,
                    Option<String>,
                    String,
                );
                let rows: Vec<HealthHistoryRow> = app_health_history::table
                    .filter(app_health_history::app_id.eq(&id))
                    .select((
                        app_health_history::app_id,
                        app_health_history::state,
                        app_health_history::status_code,
                        app_health_history::latency_ms,
                        app_health_history::error,
                        app_health_history::checked_at,
                    ))
                    .order(app_health_history::checked_at.desc())
                    .limit(limit.clamp(1, 200))
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(|r| AppHealthHistoryPoint {
                        app_id: r.0,
                        state: parse_health_state(&r.1),
                        status_code: r.2.map(|v| v as u16),
                        latency_ms: r.3.map(|v| v.max(0) as u64),
                        error: r.4,
                        checked_at: parse_dt(&r.5),
                    })
                    .collect())
            })
            .await
    }

    // ── Workspaces (with revision-aware optimistic concurrency) ──────────────

    pub async fn list_workspaces(&self) -> StorageResult<Vec<Workspace>> {
        self.db
            .run(|conn| {
                let rows: Vec<WorkspaceRow> = launcher_workspaces::table
                    .select(WorkspaceRow::as_select())
                    .order((
                        launcher_workspaces::display_order.asc(),
                        launcher_workspaces::name.asc(),
                    ))
                    .load(conn)?;
                Ok(rows.into_iter().map(WorkspaceRow::into_model).collect())
            })
            .await
    }

    pub async fn get_workspace(&self, id_or_slug: &str) -> StorageResult<Workspace> {
        let key = id_or_slug.to_string();
        self.db
            .run(move |conn| {
                let row: WorkspaceRow = launcher_workspaces::table
                    .filter(
                        launcher_workspaces::id
                            .eq(&key)
                            .or(launcher_workspaces::slug.eq(&key)),
                    )
                    .select(WorkspaceRow::as_select())
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("workspace {key}")))?;
                Ok(row.into_model())
            })
            .await
    }

    pub async fn upsert_workspace(
        &self,
        workspace: &Workspace,
        expected_revision: Option<i64>,
    ) -> StorageResult<Workspace> {
        let mut model = workspace.clone();
        let now = Utc::now();
        if model.id.trim().is_empty() {
            model.id = uuid::Uuid::now_v7().to_string();
            model.created_at = now;
        }
        if model.slug.trim().is_empty() {
            model.slug = slugify(&model.name);
        }
        model.updated_at = now;

        let icon_json = serde_json::to_string(&model.icon)?;
        let bg_json = serde_json::to_string(&model.background)?;
        let sections_json = serde_json::to_string(&model.sections)?;
        let created = fmt_dt(model.created_at);
        let updated = fmt_dt(model.updated_at);

        self.db
            .run(move |conn| {
                conn.transaction::<_, StorageError, _>(|tx| {
                    let existing_rev: Option<i64> = launcher_workspaces::table
                        .filter(launcher_workspaces::id.eq(&model.id))
                        .select(launcher_workspaces::revision)
                        .first(tx)
                        .optional()?;

                    if let (Some(curr_rev), Some(exp_rev)) = (existing_rev, expected_revision)
                        && curr_rev != exp_rev
                    {
                        return Err(StorageError::Conflict(format!(
                            "workspace '{}' was modified concurrently (expected rev {exp_rev}, current rev {curr_rev})",
                            model.name
                        )));
                    }

                    let next_rev = existing_rev.map(|r| r + 1).unwrap_or(1);
                    model.revision = next_rev;

                    if model.is_default {
                        diesel::update(launcher_workspaces::table)
                            .set(launcher_workspaces::is_default.eq(0))
                            .execute(tx)?;
                    }

                    diesel::replace_into(launcher_workspaces::table)
                        .values((
                            launcher_workspaces::id.eq(&model.id),
                            launcher_workspaces::name.eq(&model.name),
                            launcher_workspaces::slug.eq(&model.slug),
                            launcher_workspaces::icon_json.eq(&icon_json),
                            launcher_workspaces::is_default.eq(i32::from(model.is_default)),
                            launcher_workspaces::theme_override.eq(&model.theme_override),
                            launcher_workspaces::background_json.eq(&bg_json),
                            launcher_workspaces::density.eq(&model.density),
                            launcher_workspaces::schema_version.eq(model.schema_version as i32),
                            launcher_workspaces::revision.eq(model.revision),
                            launcher_workspaces::display_order.eq(model.display_order),
                            launcher_workspaces::sections_json.eq(&sections_json),
                            launcher_workspaces::created_at.eq(&created),
                            launcher_workspaces::updated_at.eq(&updated),
                        ))
                        .execute(tx)?;

                    Ok(model)
                })
            })
            .await
    }

    pub async fn delete_workspace(&self, id: &str) -> StorageResult<()> {
        let ws_id = id.to_string();
        self.db
            .run(move |conn| {
                let count = diesel::delete(
                    launcher_workspaces::table.filter(launcher_workspaces::id.eq(&ws_id)),
                )
                .execute(conn)?;
                if count == 0 {
                    return Err(StorageError::NotFound(format!("workspace {ws_id}")));
                }
                Ok(())
            })
            .await
    }

    /// Ensures a useful default personal workspace exists on first launch so Sentinel is
    /// immediately productive as a browser homepage with zero manual setup required.
    pub async fn ensure_default_workspace(&self) -> StorageResult<Workspace> {
        let existing = self.list_workspaces().await?;
        if let Some(def) = existing.iter().find(|w| w.is_default).or(existing.first()) {
            return Ok(def.clone());
        }
        let now = Utc::now();
        let default_ws = Workspace {
            id: uuid::Uuid::now_v7().to_string(),
            name: "Home".into(),
            slug: "home".into(),
            icon: IconRef::Catalog {
                source: "lucide".into(),
                slug: "compass".into(),
                variant: None,
            },
            is_default: true,
            theme_override: None,
            background: json!({}),
            density: "comfortable".into(),
            schema_version: 1,
            revision: 1,
            display_order: 0,
            sections: vec![
                WorkspaceSection {
                    id: "sec-quick".into(),
                    title: "Quick Access".into(),
                    collapsed: false,
                    columns: 12,
                    order: 0,
                    widgets: vec![
                        WidgetInstance {
                            id: "w-clock".into(),
                            widget_type: "clock".into(),
                            schema_version: 1,
                            title: "Clock & Greeting".into(),
                            col_span: 4,
                            row_span: 1,
                            order: 0,
                            presentation: "compact".into(),
                            config: json!({"show_seconds": false, "hour24": false}),
                            mobile_override: None,
                        },
                        WidgetInstance {
                            id: "w-search".into(),
                            widget_type: "search_bar".into(),
                            schema_version: 1,
                            title: "Universal Search".into(),
                            col_span: 8,
                            row_span: 1,
                            order: 1,
                            presentation: "compact".into(),
                            config: json!({"placeholder": "Search apps, resources, feeds, commands, or web (gh:, docs:, rss:, theme:)..."}),
                            mobile_override: None,
                        },
                    ],
                },
                WorkspaceSection {
                    id: "sec-apps".into(),
                    title: "Applications & Bookmarks".into(),
                    collapsed: false,
                    columns: 12,
                    order: 1,
                    widgets: vec![
                        WidgetInstance {
                            id: "w-apps-grid".into(),
                            widget_type: "app_grid".into(),
                            schema_version: 1,
                            title: "Applications".into(),
                            col_span: 8,
                            row_span: 2,
                            order: 0,
                            presentation: "medium".into(),
                            config: json!({"show_health": true, "show_favorites_first": true}),
                            mobile_override: None,
                        },
                        WidgetInstance {
                            id: "w-notes".into(),
                            widget_type: "markdown_notes".into(),
                            schema_version: 1,
                            title: "Scratchpad".into(),
                            col_span: 4,
                            row_span: 2,
                            order: 1,
                            presentation: "medium".into(),
                            config: json!({"content": "Welcome to **Sentinel Workspace**.\n\n- Press `⌘K` / `Ctrl+K` for the global command palette\n- Click **Edit Layout** to drag, reorder, or resize widgets\n- Switch themes anytime with `theme:` in the palette"}),
                            mobile_override: None,
                        },
                    ],
                },
                WorkspaceSection {
                    id: "sec-infra-feeds".into(),
                    title: "Household Infrastructure & Feeds".into(),
                    collapsed: false,
                    columns: 12,
                    order: 2,
                    widgets: vec![
                        WidgetInstance {
                            id: "w-infra-status".into(),
                            widget_type: "infrastructure_status".into(),
                            schema_version: 1,
                            title: "Household & Runtime".into(),
                            col_span: 4,
                            row_span: 2,
                            order: 0,
                            presentation: "medium".into(),
                            config: json!({"show_homekit": true, "show_runtime": true}),
                            mobile_override: None,
                        },
                        WidgetInstance {
                            id: "w-cameras".into(),
                            widget_type: "camera_previews".into(),
                            schema_version: 1,
                            title: "Cameras".into(),
                            col_span: 4,
                            row_span: 2,
                            order: 1,
                            presentation: "medium".into(),
                            config: json!({"max_cameras": 4}),
                            mobile_override: None,
                        },
                        WidgetInstance {
                            id: "w-rss".into(),
                            widget_type: "rss_feed".into(),
                            schema_version: 1,
                            title: "Latest Articles".into(),
                            col_span: 4,
                            row_span: 2,
                            order: 2,
                            presentation: "medium".into(),
                            config: json!({"limit": 8, "unread_only": false}),
                            mobile_override: None,
                        },
                    ],
                },
            ],
            created_at: now,
            updated_at: now,
        };
        self.upsert_workspace(&default_ws, None).await
    }

    // ── Custom Themes ────────────────────────────────────────────────────────

    pub async fn list_custom_themes(&self) -> StorageResult<Vec<CustomThemeRecord>> {
        self.db
            .run(|conn| {
                let rows: Vec<CustomThemeRow> = custom_themes::table
                    .select(CustomThemeRow::as_select())
                    .order(custom_themes::name.asc())
                    .load(conn)?;
                Ok(rows.into_iter().map(CustomThemeRow::into_model).collect())
            })
            .await
    }

    pub async fn upsert_custom_theme(
        &self,
        theme: &CustomThemeRecord,
    ) -> StorageResult<CustomThemeRecord> {
        let mut model = theme.clone();
        let now = Utc::now();
        if model.id.trim().is_empty() {
            model.id = format!("custom-{}", slugify(&model.name));
            model.created_at = now;
        }
        model.updated_at = now;
        let palette_json = serde_json::to_string(&model.palette)?;
        let tokens_json = serde_json::to_string(&model.tokens)?;
        let created = fmt_dt(model.created_at);
        let updated = fmt_dt(model.updated_at);
        let out = model.clone();

        self.db
            .run(move |conn| {
                diesel::replace_into(custom_themes::table)
                    .values((
                        custom_themes::id.eq(&model.id),
                        custom_themes::name.eq(&model.name),
                        custom_themes::schema_version.eq(model.schema_version as i32),
                        custom_themes::base_mode.eq(&model.base_mode),
                        custom_themes::author.eq(&model.author),
                        custom_themes::license.eq(&model.license),
                        custom_themes::is_favorite.eq(i32::from(model.is_favorite)),
                        custom_themes::palette_json.eq(&palette_json),
                        custom_themes::tokens_json.eq(&tokens_json),
                        custom_themes::created_at.eq(&created),
                        custom_themes::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn delete_custom_theme(&self, id: &str) -> StorageResult<()> {
        let tid = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(custom_themes::table.filter(custom_themes::id.eq(&tid)))
                    .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("custom theme {tid}")));
                }
                Ok(())
            })
            .await
    }

    // ── Content-Addressed Asset Metadata ─────────────────────────────────────

    pub async fn get_cached_asset(&self, hash: &str) -> StorageResult<Option<CachedAssetRecord>> {
        let h = hash.to_string();
        let now = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                let row: Option<CachedAssetRow> = cached_assets::table
                    .filter(cached_assets::hash.eq(&h))
                    .select(CachedAssetRow::as_select())
                    .first(conn)
                    .optional()?;
                if row.is_some() {
                    let _ = diesel::update(cached_assets::table.filter(cached_assets::hash.eq(&h)))
                        .set(cached_assets::last_accessed_at.eq(&now))
                        .execute(conn);
                }
                Ok(row.map(CachedAssetRow::into_model))
            })
            .await
    }

    pub async fn find_cached_asset_by_url(
        &self,
        source_url: &str,
    ) -> StorageResult<Option<CachedAssetRecord>> {
        let url = source_url.to_string();
        self.db
            .run(move |conn| {
                let row: Option<CachedAssetRow> = cached_assets::table
                    .filter(cached_assets::source_url.eq(&url))
                    .select(CachedAssetRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(CachedAssetRow::into_model))
            })
            .await
    }

    pub async fn upsert_cached_asset(
        &self,
        rec: &CachedAssetRecord,
    ) -> StorageResult<CachedAssetRecord> {
        let r = rec.clone();
        let created = fmt_dt(r.created_at);
        let accessed = fmt_dt(r.last_accessed_at);
        let out = r.clone();
        self.db
            .run(move |conn| {
                diesel::replace_into(cached_assets::table)
                    .values((
                        cached_assets::hash.eq(&r.hash),
                        cached_assets::source_url.eq(&r.source_url),
                        cached_assets::mime_type.eq(&r.mime_type),
                        cached_assets::size_bytes.eq(r.size_bytes),
                        cached_assets::etag.eq(&r.etag),
                        cached_assets::last_modified.eq(&r.last_modified),
                        cached_assets::created_at.eq(&created),
                        cached_assets::last_accessed_at.eq(&accessed),
                    ))
                    .execute(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn list_cached_assets(&self, limit: i64) -> StorageResult<Vec<CachedAssetRecord>> {
        self.db
            .run(move |conn| {
                let rows: Vec<CachedAssetRow> = cached_assets::table
                    .select(CachedAssetRow::as_select())
                    .order(cached_assets::last_accessed_at.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                Ok(rows.into_iter().map(CachedAssetRow::into_model).collect())
            })
            .await
    }

    // ── Native RSS / Atom Subscriptions & Articles ───────────────────────────

    pub async fn list_feed_subscriptions(&self) -> StorageResult<Vec<FeedSubscription>> {
        self.db
            .run(|conn| {
                let rows: Vec<FeedSubRow> = feed_subscriptions::table
                    .select(FeedSubRow::as_select())
                    .order((
                        feed_subscriptions::category.asc(),
                        feed_subscriptions::title.asc(),
                    ))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let unread: i64 = feed_articles::table
                        .filter(feed_articles::feed_id.eq(&r.id))
                        .filter(feed_articles::is_read.eq(0))
                        .count()
                        .get_result(conn)
                        .unwrap_or(0);
                    out.push(FeedSubscription {
                        id: r.id,
                        title: r.title,
                        feed_url: r.feed_url,
                        site_url: r.site_url,
                        category: r.category,
                        collection: r.collection,
                        refresh_interval_secs: r.refresh_interval_secs,
                        etag: r.etag,
                        last_modified: r.last_modified,
                        last_fetched_at: r.last_fetched_at.as_deref().map(parse_dt),
                        last_error: r.last_error,
                        consecutive_errors: r.consecutive_errors,
                        unread_count: unread,
                        created_at: parse_dt(&r.created_at),
                        updated_at: parse_dt(&r.updated_at),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn get_feed_subscription(&self, id: &str) -> StorageResult<FeedSubscription> {
        let fid = id.to_string();
        let all = self.list_feed_subscriptions().await?;
        all.into_iter()
            .find(|f| f.id == fid)
            .ok_or_else(|| StorageError::NotFound(format!("feed subscription {fid}")))
    }

    pub async fn upsert_feed_subscription(
        &self,
        sub: &FeedSubscription,
    ) -> StorageResult<FeedSubscription> {
        let mut model = sub.clone();
        let now = Utc::now();
        if model.id.trim().is_empty() {
            model.id = uuid::Uuid::now_v7().to_string();
            model.created_at = now;
        }
        model.updated_at = now;

        let last_fetched = model.last_fetched_at.map(fmt_dt);
        let created = fmt_dt(model.created_at);
        let updated = fmt_dt(model.updated_at);
        let out = model.clone();

        self.db
            .run(move |conn| {
                // If feed_url already exists under another id, update in place to avoid UNIQUE error
                let existing_id: Option<String> = feed_subscriptions::table
                    .filter(feed_subscriptions::feed_url.eq(&model.feed_url))
                    .select(feed_subscriptions::id)
                    .first(conn)
                    .optional()?;
                let target_id = existing_id.unwrap_or(model.id);

                diesel::replace_into(feed_subscriptions::table)
                    .values((
                        feed_subscriptions::id.eq(&target_id),
                        feed_subscriptions::title.eq(&model.title),
                        feed_subscriptions::feed_url.eq(&model.feed_url),
                        feed_subscriptions::site_url.eq(&model.site_url),
                        feed_subscriptions::category.eq(&model.category),
                        feed_subscriptions::collection.eq(&model.collection),
                        feed_subscriptions::refresh_interval_secs
                            .eq(model.refresh_interval_secs.max(60)),
                        feed_subscriptions::etag.eq(&model.etag),
                        feed_subscriptions::last_modified.eq(&model.last_modified),
                        feed_subscriptions::last_fetched_at.eq(&last_fetched),
                        feed_subscriptions::last_error.eq(&model.last_error),
                        feed_subscriptions::consecutive_errors.eq(model.consecutive_errors),
                        feed_subscriptions::created_at.eq(&created),
                        feed_subscriptions::updated_at.eq(&updated),
                    ))
                    .execute(conn)?;
                Ok(FeedSubscription {
                    id: target_id,
                    ..out
                })
            })
            .await
    }

    pub async fn delete_feed_subscription(&self, id: &str) -> StorageResult<()> {
        let fid = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(
                    feed_subscriptions::table.filter(feed_subscriptions::id.eq(&fid)),
                )
                .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("feed subscription {fid}")));
                }
                Ok(())
            })
            .await
    }

    pub async fn update_feed_sync_state(
        &self,
        feed_id: &str,
        title: Option<String>,
        site_url: Option<String>,
        etag: Option<String>,
        last_modified: Option<String>,
        error: Option<String>,
    ) -> StorageResult<()> {
        let fid = feed_id.to_string();
        let now = fmt_dt(Utc::now());
        self.db
            .run(move |conn| {
                let is_err = error.is_some();
                if let Some(t) = title {
                    diesel::update(
                        feed_subscriptions::table.filter(feed_subscriptions::id.eq(&fid)),
                    )
                    .set(feed_subscriptions::title.eq(t))
                    .execute(conn)?;
                }
                if let Some(su) = site_url {
                    diesel::update(
                        feed_subscriptions::table.filter(feed_subscriptions::id.eq(&fid)),
                    )
                    .set(feed_subscriptions::site_url.eq(Some(su)))
                    .execute(conn)?;
                }
                if is_err {
                    diesel::update(
                        feed_subscriptions::table.filter(feed_subscriptions::id.eq(&fid)),
                    )
                    .set((
                        feed_subscriptions::last_fetched_at.eq(Some(&now)),
                        feed_subscriptions::last_error.eq(&error),
                        feed_subscriptions::consecutive_errors
                            .eq(feed_subscriptions::consecutive_errors + 1),
                        feed_subscriptions::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                } else {
                    diesel::update(
                        feed_subscriptions::table.filter(feed_subscriptions::id.eq(&fid)),
                    )
                    .set((
                        feed_subscriptions::etag.eq(&etag),
                        feed_subscriptions::last_modified.eq(&last_modified),
                        feed_subscriptions::last_fetched_at.eq(Some(&now)),
                        feed_subscriptions::last_error.eq::<Option<String>>(None),
                        feed_subscriptions::consecutive_errors.eq(0),
                        feed_subscriptions::updated_at.eq(&now),
                    ))
                    .execute(conn)?;
                }
                Ok(())
            })
            .await
    }

    pub async fn upsert_feed_articles(&self, articles: &[FeedArticle]) -> StorageResult<usize> {
        let batch = articles.to_vec();
        self.db
            .run(move |conn| {
                let mut inserted = 0usize;
                conn.transaction::<_, StorageError, _>(|tx| {
                    for art in batch {
                        let pub_str = art.published_at.map(fmt_dt);
                        let created = fmt_dt(art.created_at);
                        let n = diesel::insert_or_ignore_into(feed_articles::table)
                            .values((
                                feed_articles::id.eq(&art.id),
                                feed_articles::feed_id.eq(&art.feed_id),
                                feed_articles::guid.eq(&art.guid),
                                feed_articles::title.eq(&art.title),
                                feed_articles::url.eq(&art.url),
                                feed_articles::author.eq(&art.author),
                                feed_articles::summary.eq(&art.summary),
                                feed_articles::sanitized_html.eq(&art.sanitized_html),
                                feed_articles::published_at.eq(&pub_str),
                                feed_articles::is_read.eq(i32::from(art.is_read)),
                                feed_articles::is_saved.eq(i32::from(art.is_saved)),
                                feed_articles::created_at.eq(&created),
                            ))
                            .execute(tx)?;
                        inserted += n;
                    }
                    Ok(inserted)
                })
            })
            .await
    }

    pub async fn list_feed_articles(
        &self,
        feed_id: Option<String>,
        unread_only: bool,
        saved_only: bool,
        query: Option<String>,
        limit: i64,
    ) -> StorageResult<Vec<FeedArticle>> {
        self.db
            .run(move |conn| {
                let feeds: Vec<(String, String)> = feed_subscriptions::table
                    .select((feed_subscriptions::id, feed_subscriptions::title))
                    .load(conn)?;
                let title_map: BTreeMap<String, String> = feeds.into_iter().collect();

                let mut q = feed_articles::table.into_boxed();
                if let Some(ref fid) = feed_id {
                    q = q.filter(feed_articles::feed_id.eq(fid));
                }
                if unread_only {
                    q = q.filter(feed_articles::is_read.eq(0));
                }
                if saved_only {
                    q = q.filter(feed_articles::is_saved.eq(1));
                }
                if let Some(ref search) = query {
                    let trimmed = search.trim();
                    if !trimmed.is_empty() {
                        let pattern = format!("%{trimmed}%");
                        q = q.filter(
                            feed_articles::title
                                .like(pattern.clone())
                                .or(feed_articles::summary.like(pattern)),
                        );
                    }
                }

                let rows: Vec<FeedArticleRow> = q
                    .select(FeedArticleRow::as_select())
                    .order((
                        feed_articles::published_at.desc(),
                        feed_articles::created_at.desc(),
                    ))
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;

                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let feed_title = title_map.get(&r.feed_id).cloned();
                        FeedArticle {
                            id: r.id,
                            feed_id: r.feed_id,
                            feed_title,
                            guid: r.guid,
                            title: r.title,
                            url: r.url,
                            author: r.author,
                            summary: r.summary,
                            sanitized_html: r.sanitized_html,
                            published_at: r.published_at.as_deref().map(parse_dt),
                            is_read: r.is_read != 0,
                            is_saved: r.is_saved != 0,
                            created_at: parse_dt(&r.created_at),
                        }
                    })
                    .collect())
            })
            .await
    }

    pub async fn get_feed_article(&self, article_id: &str) -> StorageResult<FeedArticle> {
        let aid = article_id.to_string();
        self.db
            .run(move |conn| {
                let row: FeedArticleRow = feed_articles::table
                    .filter(feed_articles::id.eq(&aid))
                    .select(FeedArticleRow::as_select())
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("feed article {aid}")))?;
                let feed_title: Option<String> = feed_subscriptions::table
                    .filter(feed_subscriptions::id.eq(&row.feed_id))
                    .select(feed_subscriptions::title)
                    .first(conn)
                    .optional()?;
                Ok(FeedArticle {
                    id: row.id,
                    feed_id: row.feed_id,
                    feed_title,
                    guid: row.guid,
                    title: row.title,
                    url: row.url,
                    author: row.author,
                    summary: row.summary,
                    sanitized_html: row.sanitized_html,
                    published_at: row.published_at.as_deref().map(parse_dt),
                    is_read: row.is_read != 0,
                    is_saved: row.is_saved != 0,
                    created_at: parse_dt(&row.created_at),
                })
            })
            .await
    }

    pub async fn update_feed_article_html(
        &self,
        article_id: &str,
        sanitized_html: &str,
        summary: Option<String>,
    ) -> StorageResult<FeedArticle> {
        let aid = article_id.to_string();
        let html = sanitized_html.to_string();
        self.db
            .run(move |conn| {
                if let Some(ref sum) = summary {
                    diesel::update(feed_articles::table.filter(feed_articles::id.eq(&aid)))
                        .set((
                            feed_articles::sanitized_html.eq(Some(&html)),
                            feed_articles::summary.eq(Some(sum)),
                        ))
                        .execute(conn)?;
                } else {
                    diesel::update(feed_articles::table.filter(feed_articles::id.eq(&aid)))
                        .set(feed_articles::sanitized_html.eq(Some(&html)))
                        .execute(conn)?;
                }
                let row: FeedArticleRow = feed_articles::table
                    .filter(feed_articles::id.eq(&aid))
                    .select(FeedArticleRow::as_select())
                    .first(conn)
                    .optional()?
                    .ok_or_else(|| StorageError::NotFound(format!("feed article {aid}")))?;
                let feed_title: Option<String> = feed_subscriptions::table
                    .filter(feed_subscriptions::id.eq(&row.feed_id))
                    .select(feed_subscriptions::title)
                    .first(conn)
                    .optional()?;
                Ok(FeedArticle {
                    id: row.id,
                    feed_id: row.feed_id,
                    feed_title,
                    guid: row.guid,
                    title: row.title,
                    url: row.url,
                    author: row.author,
                    summary: row.summary,
                    sanitized_html: row.sanitized_html,
                    published_at: row.published_at.as_deref().map(parse_dt),
                    is_read: row.is_read != 0,
                    is_saved: row.is_saved != 0,
                    created_at: parse_dt(&row.created_at),
                })
            })
            .await
    }

    pub async fn mark_article_state(
        &self,
        article_id: &str,
        is_read: Option<bool>,
        is_saved: Option<bool>,
    ) -> StorageResult<()> {
        let aid = article_id.to_string();
        self.db
            .run(move |conn| {
                if let Some(r) = is_read {
                    diesel::update(feed_articles::table.filter(feed_articles::id.eq(&aid)))
                        .set(feed_articles::is_read.eq(i32::from(r)))
                        .execute(conn)?;
                }
                if let Some(s) = is_saved {
                    diesel::update(feed_articles::table.filter(feed_articles::id.eq(&aid)))
                        .set(feed_articles::is_saved.eq(i32::from(s)))
                        .execute(conn)?;
                }
                Ok(())
            })
            .await
    }

    pub async fn mark_feed_all_read(&self, feed_id: Option<String>) -> StorageResult<usize> {
        self.db
            .run(move |conn| {
                let n = if let Some(fid) = feed_id {
                    diesel::update(feed_articles::table.filter(feed_articles::feed_id.eq(&fid)))
                        .set(feed_articles::is_read.eq(1))
                        .execute(conn)?
                } else {
                    diesel::update(feed_articles::table)
                        .set(feed_articles::is_read.eq(1))
                        .execute(conn)?
                };
                Ok(n)
            })
            .await
    }
}

fn slugify(input: &str) -> String {
    let s: String = input
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() {
        format!("ws-{}", &uuid::Uuid::now_v7().to_string()[..8])
    } else {
        trimmed.to_string()
    }
}
