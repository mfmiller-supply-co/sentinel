//! Application service facade for Sentinel's Personal Workspace, Launcher Registry,
//! IDE Theme Engine, Local Content-Addressed Asset Pipeline, Native RSS Aggregator,
//! Application Health Monitoring, Discovery Suggestions, and Configuration Portability.

use std::time::Duration;

use chrono::Utc;
use sentinel_core::{
    ActorContext, AppHealthHistoryPoint, AppHealthStatus, CachedAssetRecord, CustomThemeRecord,
    DomainError, DomainEvent, DomainResult, EventSeverity, FeedArticle, FeedSubscription,
    LauncherApp, LauncherDiscoverySuggestion, PermissionScope, SentinelConfigBundle, Workspace,
};
use serde_json::{Value, json};

use crate::launcher_services::{
    AssetDiskStore, MAX_ASSET_BYTES, MAX_FEED_BYTES, build_discovery_suggestions,
    discover_favicon_urls_in_html, discover_feed_urls_in_html, generate_opml,
    parse_browser_bookmarks_html, parse_feed_xml, parse_opml, probe_app_health, safe_http_get,
    sanitize_svg, suggest_icon_for_app,
};
use crate::service::{
    AppService, is_internal_system_preference, is_shared_household_preference, map_storage,
    require_scope, scoped_preference_key,
};

impl AppService {
    #[must_use]
    pub fn asset_disk_store(&self) -> AssetDiskStore {
        AssetDiskStore::new(self.store().db().data_dir())
    }

    pub(crate) async fn emit_launcher_event(&self, event_type: &str, payload: Value) {
        self.events()
            .publish(
                DomainEvent::new(event_type, "launcher", None, payload)
                    .with_severity(EventSeverity::Info),
            )
            .await;
    }

    // ── Launcher Applications & Bookmarks ────────────────────────────────────

    pub async fn list_launcher_apps(
        &self,
        actor: &ActorContext,
        include_archived: bool,
    ) -> DomainResult<Vec<LauncherApp>> {
        require_scope(actor, PermissionScope::Observe)?;
        let apps = self
            .store()
            .list_launcher_apps(include_archived)
            .await
            .map_err(map_storage)?;
        self.filter_launcher_apps_for_actor(actor, apps).await
    }

    pub async fn upsert_launcher_app(
        &self,
        actor: &ActorContext,
        mut app: LauncherApp,
    ) -> DomainResult<LauncherApp> {
        require_scope(actor, PermissionScope::Control)?;
        if app.name.trim().is_empty() || app.url.trim().is_empty() {
            return Err(DomainError::Validation(
                "application name and url are required".into(),
            ));
        }
        // Normalize bare hostnames/IPs (e.g. "proxmox.lan:8006" -> "https://proxmox.lan:8006")
        let mut u = app.url.trim().to_string();
        if !u.starts_with("http://") && !u.starts_with("https://") && !u.starts_with('/') {
            u = format!("https://{u}");
        }
        app.url = u;

        // Automatically inherit and locally cache the site's favicon when no explicit icon is set
        let wants_auto_favicon = match &app.icon {
            sentinel_core::IconRef::Favicon { cached_hash, .. } => cached_hash.is_none(),
            sentinel_core::IconRef::Catalog { source, slug, .. } => {
                slug.is_empty() || (source == "lucide" && slug == "globe")
            }
            _ => false,
        };
        if wants_auto_favicon && (app.url.starts_with("http://") || app.url.starts_with("https://"))
        {
            if let Some(rec) = self.resolve_and_cache_favicon(&app.url, true).await {
                app.icon = sentinel_core::IconRef::Favicon {
                    site_url: app.url.clone(),
                    cached_hash: Some(rec.hash),
                };
            } else if matches!(
                &app.icon,
                sentinel_core::IconRef::Catalog { slug, .. } if slug.is_empty()
            ) {
                app.icon = suggest_icon_for_app(&app.name, &app.url);
            }
        } else if matches!(
            &app.icon,
            sentinel_core::IconRef::Catalog { slug, .. } if slug.is_empty()
        ) {
            app.icon = suggest_icon_for_app(&app.name, &app.url);
        }
        let saved = self
            .store()
            .upsert_launcher_app(&app)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event(
            "launcher.app_updated",
            json!({"app_id": saved.id, "name": saved.name}),
        )
        .await;
        Ok(saved)
    }

    pub async fn delete_launcher_app(&self, actor: &ActorContext, id: &str) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .delete_launcher_app(id)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.app_deleted", json!({"app_id": id}))
            .await;
        Ok(())
    }

    pub async fn reorder_launcher_apps(
        &self,
        actor: &ActorContext,
        items: Vec<(String, Option<String>, i32)>,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .reorder_launcher_apps(items)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.apps_reordered", json!({}))
            .await;
        Ok(())
    }

    pub async fn record_app_launch(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<LauncherApp> {
        require_scope(actor, PermissionScope::Observe)?;
        let prefs = self
            .get_preference_or_default(actor, "appearance")
            .await
            .unwrap_or_else(|_| json!({}));
        let tracking = prefs
            .get("usage_tracking_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if !tracking {
            return self.store().get_launcher_app(id).await.map_err(map_storage);
        }
        self.store()
            .record_app_launch(id)
            .await
            .map_err(map_storage)
    }

    pub async fn list_app_health_history(
        &self,
        actor: &ActorContext,
        app_id: &str,
        limit: i64,
    ) -> DomainResult<Vec<AppHealthHistoryPoint>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_app_health_history(app_id, limit)
            .await
            .map_err(map_storage)
    }

    pub async fn probe_and_record_app_health(
        &self,
        app: &LauncherApp,
    ) -> DomainResult<AppHealthStatus> {
        let cfg = app.health_check.clone().ok_or_else(|| {
            DomainError::Validation("health monitoring is not configured for this app".into())
        })?;
        let status = probe_app_health(app, &cfg).await;
        self.store()
            .update_app_health(&app.id, &status)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event(
            "launcher.health_changed",
            json!({"app_id": app.id, "state": status.state, "latency_ms": status.latency_ms}),
        )
        .await;
        Ok(status)
    }

    pub async fn check_app_health_now(
        &self,
        actor: &ActorContext,
        app_id: &str,
    ) -> DomainResult<AppHealthStatus> {
        require_scope(actor, PermissionScope::Control)?;
        let app = self
            .store()
            .get_launcher_app(app_id)
            .await
            .map_err(map_storage)?;
        self.probe_and_record_app_health(&app).await
    }

    pub async fn list_discovery_suggestions(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<LauncherDiscoverySuggestion>> {
        require_scope(actor, PermissionScope::Observe)?;
        let resources = self.list_resources(actor).await?;
        let apps = self
            .store()
            .list_launcher_apps(false)
            .await
            .map_err(map_storage)?;
        Ok(build_discovery_suggestions(&resources, &apps))
    }

    // ── Workspaces ───────────────────────────────────────────────────────────

    pub async fn list_workspaces(&self, actor: &ActorContext) -> DomainResult<Vec<Workspace>> {
        require_scope(actor, PermissionScope::Observe)?;
        let _ = self
            .store()
            .ensure_default_workspace()
            .await
            .map_err(map_storage)?;
        self.store().list_workspaces().await.map_err(map_storage)
    }

    pub async fn get_workspace(
        &self,
        actor: &ActorContext,
        id_or_slug: &str,
    ) -> DomainResult<Workspace> {
        require_scope(actor, PermissionScope::Observe)?;
        let _ = self
            .store()
            .ensure_default_workspace()
            .await
            .map_err(map_storage)?;
        self.store()
            .get_workspace(id_or_slug)
            .await
            .map_err(map_storage)
    }

    pub async fn upsert_workspace(
        &self,
        actor: &ActorContext,
        workspace: Workspace,
        expected_revision: Option<i64>,
    ) -> DomainResult<Workspace> {
        require_scope(actor, PermissionScope::Control)?;
        if workspace.name.trim().is_empty() {
            return Err(DomainError::Validation("workspace name is required".into()));
        }
        let saved = self
            .store()
            .upsert_workspace(&workspace, expected_revision)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event(
            "launcher.workspace_updated",
            json!({"workspace_id": saved.id, "slug": saved.slug, "revision": saved.revision}),
        )
        .await;
        Ok(saved)
    }

    pub async fn delete_workspace(&self, actor: &ActorContext, id: &str) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        let all = self.store().list_workspaces().await.map_err(map_storage)?;
        if all.len() <= 1 {
            return Err(DomainError::Validation(
                "cannot delete the last remaining workspace".into(),
            ));
        }
        self.store()
            .delete_workspace(id)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.workspace_deleted", json!({"workspace_id": id}))
            .await;
        Ok(())
    }

    // ── Themes, Appearance & Shortcuts Preferences ───────────────────────────

    pub async fn list_custom_themes(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<CustomThemeRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store().list_custom_themes().await.map_err(map_storage)
    }

    pub async fn upsert_custom_theme(
        &self,
        actor: &ActorContext,
        theme: CustomThemeRecord,
    ) -> DomainResult<CustomThemeRecord> {
        require_scope(actor, PermissionScope::Control)?;
        if theme.name.trim().is_empty() {
            return Err(DomainError::Validation("theme name is required".into()));
        }
        // Reject CSS injection / script vectors in imported token values
        for (k, v) in theme.palette.iter().chain(theme.tokens.iter()) {
            let vl = v.to_ascii_lowercase();
            if vl.contains("url(")
                || vl.contains("expression(")
                || vl.contains("javascript:")
                || vl.contains('<')
                || vl.contains(';')
                || vl.contains('}')
            {
                return Err(DomainError::Validation(format!(
                    "disallowed characters in theme token '{k}'"
                )));
            }
        }
        let saved = self
            .store()
            .upsert_custom_theme(&theme)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.theme_updated", json!({"theme_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn delete_custom_theme(&self, actor: &ActorContext, id: &str) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .delete_custom_theme(id)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.theme_deleted", json!({"theme_id": id}))
            .await;
        Ok(())
    }

    pub async fn get_preference_or_default(
        &self,
        actor: &ActorContext,
        key: &str,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        if is_internal_system_preference(key) || key.starts_with("user:") {
            return Err(DomainError::Forbidden(format!(
                "preference key '{key}' is managed internally"
            )));
        }
        let storage_key = scoped_preference_key(actor, key);
        if let Some(val) = self
            .store()
            .get_preference(&storage_key)
            .await
            .map_err(map_storage)?
        {
            return Ok(val);
        }
        // For non-appearance personal preferences (like camera_order), inherit any legacy
        // household-wide value until the user customizes their own.
        if !is_shared_household_preference(key)
            && key != "appearance"
            && let Some(legacy) = self
                .store()
                .get_preference(key)
                .await
                .map_err(map_storage)?
        {
            return Ok(legacy);
        }
        Ok(default_preference_for_key(key))
    }

    pub async fn set_launcher_preference(
        &self,
        actor: &ActorContext,
        key: &str,
        value: Value,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        if !matches!(key, "appearance" | "shortcuts" | "search_engines") {
            return Err(DomainError::Validation(format!(
                "unsupported preference key '{key}'"
            )));
        }
        let storage_key = scoped_preference_key(actor, key);
        self.store()
            .set_preference(storage_key, value.clone())
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("launcher.preference_updated", json!({"key": key}))
            .await;
        Ok(value)
    }

    // ── Local Content-Addressed Icon & Asset Pipeline ────────────────────────

    pub async fn upload_asset(
        &self,
        actor: &ActorContext,
        mime_type: &str,
        raw_bytes: Vec<u8>,
    ) -> DomainResult<CachedAssetRecord> {
        require_scope(actor, PermissionScope::Control)?;
        if raw_bytes.is_empty() || raw_bytes.len() > MAX_ASSET_BYTES {
            return Err(DomainError::Validation(
                "asset must be between 1 byte and 2 MiB".into(),
            ));
        }
        let clean_mime = mime_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let bytes = match clean_mime.as_str() {
            "image/svg+xml" => {
                let text = std::str::from_utf8(&raw_bytes)
                    .map_err(|_| DomainError::Validation("SVG must be valid UTF-8".into()))?;
                sanitize_svg(text)
                    .map_err(DomainError::Validation)?
                    .into_bytes()
            }
            "image/png"
            | "image/webp"
            | "image/jpeg"
            | "image/x-icon"
            | "image/vnd.microsoft.icon" => raw_bytes,
            other => {
                return Err(DomainError::Validation(format!(
                    "unsupported image MIME type '{other}'"
                )));
            }
        };

        let disk = self.asset_disk_store();
        let hash = disk
            .write_bytes(&bytes)
            .await
            .map_err(DomainError::Internal)?;
        let now = Utc::now();
        let rec = CachedAssetRecord {
            hash,
            source_url: None,
            mime_type: clean_mime,
            size_bytes: bytes.len() as i64,
            etag: None,
            last_modified: None,
            created_at: now,
            last_accessed_at: now,
        };
        self.store()
            .upsert_cached_asset(&rec)
            .await
            .map_err(map_storage)
    }

    /// Best-effort favicon discovery & local content-addressed caching for a website or LAN app.
    /// Always respects the SSRF guard (blocks loopback, link-local, and cloud metadata IPs).
    pub async fn resolve_and_cache_favicon(
        &self,
        site_url: &str,
        allow_local_lan: bool,
    ) -> Option<CachedAssetRecord> {
        let mut candidates: Vec<String> = Vec::new();
        if let Ok(page) = safe_http_get(
            site_url,
            allow_local_lan,
            None,
            None,
            512 * 1024,
            Duration::from_secs(3),
        )
        .await
            && (200..300).contains(&page.status)
        {
            let ct = page
                .content_type
                .as_deref()
                .unwrap_or("")
                .to_ascii_lowercase();
            if ct.starts_with("image/") {
                return self.store_fetched_image(site_url, page).await.ok();
            }
            let html = String::from_utf8_lossy(&page.body);
            candidates = discover_favicon_urls_in_html(&page.final_url, &html);
        }
        if candidates.is_empty() {
            candidates = discover_favicon_urls_in_html(site_url, "");
        }

        for candidate in candidates.into_iter().take(5) {
            if let Ok(Some(existing)) = self.store().find_cached_asset_by_url(&candidate).await
                && self
                    .asset_disk_store()
                    .read_bytes(&existing.hash)
                    .await
                    .is_ok()
            {
                return Some(existing);
            }
            if let Ok(resp) = safe_http_get(
                &candidate,
                allow_local_lan,
                None,
                None,
                MAX_ASSET_BYTES,
                Duration::from_secs(3),
            )
            .await
                && (200..300).contains(&resp.status)
                && !resp.body.is_empty()
                && let Ok(rec) = self.store_fetched_image(&candidate, resp).await
            {
                return Some(rec);
            }
        }
        None
    }

    async fn store_fetched_image(
        &self,
        source_url: &str,
        resp: crate::launcher_services::SafeHttpResponse,
    ) -> DomainResult<CachedAssetRecord> {
        let raw_ct = resp
            .content_type
            .as_deref()
            .and_then(|ct| ct.split(';').next())
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();

        // Reject HTML error pages disguised as 200 OK
        if raw_ct.starts_with("text/html") {
            return Err(DomainError::Validation(
                "response was HTML, not an image".into(),
            ));
        }
        let body_trim = resp.body.iter().copied().take(64).collect::<Vec<u8>>();
        let head_str = String::from_utf8_lossy(&body_trim).to_ascii_lowercase();
        if head_str.contains("<!doctype") || head_str.contains("<html") {
            return Err(DomainError::Validation("response body is HTML".into()));
        }

        let mime = if raw_ct.starts_with("image/") {
            raw_ct
        } else if head_str.contains("<svg") || source_url.to_ascii_lowercase().ends_with(".svg") {
            "image/svg+xml".into()
        } else if resp.body.starts_with(&[0x89, b'P', b'N', b'G']) {
            "image/png".into()
        } else if resp.body.starts_with(&[0x00, 0x00, 0x01, 0x00])
            || source_url.to_ascii_lowercase().ends_with(".ico")
        {
            "image/x-icon".into()
        } else if resp.body.starts_with(b"RIFF")
            && resp.body.len() > 12
            && &resp.body[8..12] == b"WEBP"
        {
            "image/webp".into()
        } else if resp.body.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "image/jpeg".into()
        } else {
            return Err(DomainError::Validation("unrecognized image format".into()));
        };

        let final_bytes = if mime == "image/svg+xml" {
            let txt = std::str::from_utf8(&resp.body)
                .map_err(|_| DomainError::Validation("invalid UTF-8 SVG".into()))?;
            sanitize_svg(txt)
                .map_err(DomainError::Validation)?
                .into_bytes()
        } else {
            resp.body
        };

        let hash = self
            .asset_disk_store()
            .write_bytes(&final_bytes)
            .await
            .map_err(DomainError::Internal)?;
        let now = Utc::now();
        let rec = CachedAssetRecord {
            hash,
            source_url: Some(source_url.to_string()),
            mime_type: mime,
            size_bytes: final_bytes.len() as i64,
            etag: resp.etag,
            last_modified: resp.last_modified,
            created_at: now,
            last_accessed_at: now,
        };
        self.store()
            .upsert_cached_asset(&rec)
            .await
            .map_err(map_storage)
    }

    pub async fn fetch_and_cache_remote_icon(
        &self,
        actor: &ActorContext,
        url: &str,
        allow_local_lan: bool,
    ) -> DomainResult<CachedAssetRecord> {
        require_scope(actor, PermissionScope::Control)?;
        if let Some(existing) = self
            .store()
            .find_cached_asset_by_url(url)
            .await
            .map_err(map_storage)?
            && self
                .asset_disk_store()
                .read_bytes(&existing.hash)
                .await
                .is_ok()
        {
            return Ok(existing);
        }

        let resp = safe_http_get(
            url,
            allow_local_lan,
            None,
            None,
            MAX_ASSET_BYTES,
            Duration::from_secs(6),
        )
        .await
        .map_err(DomainError::Validation)?;
        if !(200..300).contains(&resp.status) {
            return Err(DomainError::Validation(format!(
                "remote icon returned HTTP {}",
                resp.status
            )));
        }

        if let Ok(rec) = self.store_fetched_image(url, resp).await {
            return Ok(rec);
        }

        self.resolve_and_cache_favicon(url, allow_local_lan)
            .await
            .ok_or_else(|| {
                DomainError::Validation(
                    "could not find a valid favicon or image at that URL".into(),
                )
            })
    }

    pub async fn read_cached_asset(
        &self,
        actor: &ActorContext,
        hash: &str,
    ) -> DomainResult<(String, Vec<u8>)> {
        require_scope(actor, PermissionScope::Observe)?;
        let meta = self
            .store()
            .get_cached_asset(hash)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("asset {hash}")))?;
        let bytes = self
            .asset_disk_store()
            .read_bytes(&meta.hash)
            .await
            .map_err(DomainError::NotFound)?;
        Ok((meta.mime_type, bytes))
    }

    /// Safely fetches a community skin JSON file or community skin directory index from an
    /// `https://` URL using Sentinel's SSRF-hardened `safe_http_get` helper (no local/private IPs).
    pub async fn fetch_remote_skin_json(
        &self,
        actor: &ActorContext,
        url: &str,
    ) -> DomainResult<serde_json::Value> {
        require_scope(actor, PermissionScope::Control)?;
        let trimmed = url.trim();
        if !trimmed.starts_with("https://") {
            return Err(DomainError::Validation(
                "Skin URLs must use https:// (for example a GitHub raw or Gist URL)".into(),
            ));
        }
        let resp = safe_http_get(
            trimmed,
            false,
            None,
            None,
            256 * 1024,
            Duration::from_secs(10),
        )
        .await
        .map_err(DomainError::Validation)?;
        if !(200..300).contains(&resp.status) {
            return Err(DomainError::Validation(format!(
                "Remote skin server returned HTTP {}",
                resp.status
            )));
        }
        serde_json::from_slice::<serde_json::Value>(&resp.body)
            .map_err(|e| DomainError::Validation(format!("Invalid skin JSON payload: {e}")))
    }

    // ── Native RSS & Atom Aggregation ────────────────────────────────────────

    pub async fn list_feeds(&self, actor: &ActorContext) -> DomainResult<Vec<FeedSubscription>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_feed_subscriptions()
            .await
            .map_err(map_storage)
    }

    pub async fn subscribe_feed(
        &self,
        actor: &ActorContext,
        url: String,
        title: Option<String>,
        category: Option<String>,
        collection: Option<String>,
        refresh_interval_secs: Option<i64>,
    ) -> DomainResult<FeedSubscription> {
        require_scope(actor, PermissionScope::Control)?;
        let trimmed = url.trim().to_string();
        if trimmed.is_empty() {
            return Err(DomainError::Validation("feed URL is required".into()));
        }

        // Fetch target (auto-discovering RSS/Atom link if user pasted a website homepage URL!)
        let resp = safe_http_get(
            &trimmed,
            false,
            None,
            None,
            MAX_FEED_BYTES,
            Duration::from_secs(12),
        )
        .await
        .map_err(DomainError::Validation)?;

        if !(200..300).contains(&resp.status) {
            return Err(DomainError::Validation(format!(
                "feed URL returned HTTP {}",
                resp.status
            )));
        }

        let body_str = String::from_utf8_lossy(&resp.body).to_string();
        let (resolved_url, parsed) = match parse_feed_xml("temp", &body_str) {
            Ok(p) => (resp.final_url, p),
            Err(_) => {
                // Attempt HTML <link rel="alternate"> auto-discovery
                let discovered = discover_feed_urls_in_html(&resp.final_url, &body_str);
                let first = discovered.first().ok_or_else(|| {
                    DomainError::Validation(
                        "URL is not an RSS/Atom feed and no alternate feed link was discovered"
                            .into(),
                    )
                })?;
                let feed_resp = safe_http_get(
                    first,
                    false,
                    None,
                    None,
                    MAX_FEED_BYTES,
                    Duration::from_secs(12),
                )
                .await
                .map_err(DomainError::Validation)?;
                let feed_xml = String::from_utf8_lossy(&feed_resp.body);
                let p = parse_feed_xml("temp", &feed_xml).map_err(DomainError::Validation)?;
                (feed_resp.final_url, p)
            }
        };

        let now = Utc::now();
        let sub = FeedSubscription {
            id: uuid::Uuid::now_v7().to_string(),
            title: title
                .filter(|t| !t.trim().is_empty())
                .unwrap_or(parsed.title),
            feed_url: resolved_url,
            site_url: parsed.site_url,
            category,
            collection,
            refresh_interval_secs: refresh_interval_secs.unwrap_or(900).clamp(60, 86_400),
            etag: resp.etag,
            last_modified: resp.last_modified,
            last_fetched_at: Some(now),
            last_error: None,
            consecutive_errors: 0,
            unread_count: 0,
            created_at: now,
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_feed_subscription(&sub)
            .await
            .map_err(map_storage)?;

        let articles: Vec<FeedArticle> = parsed
            .articles
            .into_iter()
            .map(|mut a| {
                a.feed_id = saved.id.clone();
                a
            })
            .collect();
        let inserted = self
            .store()
            .upsert_feed_articles(&articles)
            .await
            .map_err(map_storage)?;

        self.emit_launcher_event(
            "feed.articles_updated",
            json!({"feed_id": saved.id, "inserted": inserted}),
        )
        .await;
        self.store()
            .get_feed_subscription(&saved.id)
            .await
            .map_err(map_storage)
    }

    pub async fn refresh_feed_by_id(&self, feed_id: &str) -> DomainResult<usize> {
        let sub = self
            .store()
            .get_feed_subscription(feed_id)
            .await
            .map_err(map_storage)?;
        if sub.feed_url.starts_with("sentinel://") {
            return Ok(0);
        }
        match safe_http_get(
            &sub.feed_url,
            false,
            sub.etag.as_deref(),
            sub.last_modified.as_deref(),
            MAX_FEED_BYTES,
            Duration::from_secs(12),
        )
        .await
        {
            Ok(resp) if resp.not_modified => {
                self.store()
                    .update_feed_sync_state(
                        &sub.id,
                        None,
                        None,
                        resp.etag.or(sub.etag),
                        resp.last_modified.or(sub.last_modified),
                        None,
                    )
                    .await
                    .map_err(map_storage)?;
                Ok(0)
            }
            Ok(resp) if (200..300).contains(&resp.status) => {
                let xml = String::from_utf8_lossy(&resp.body);
                match parse_feed_xml(&sub.id, &xml) {
                    Ok(parsed) => {
                        let inserted = self
                            .store()
                            .upsert_feed_articles(&parsed.articles)
                            .await
                            .map_err(map_storage)?;
                        self.store()
                            .update_feed_sync_state(
                                &sub.id,
                                None,
                                parsed.site_url,
                                resp.etag,
                                resp.last_modified,
                                None,
                            )
                            .await
                            .map_err(map_storage)?;
                        if inserted > 0 {
                            self.emit_launcher_event(
                                "feed.articles_updated",
                                json!({"feed_id": sub.id, "inserted": inserted}),
                            )
                            .await;
                        }
                        Ok(inserted)
                    }
                    Err(e) => {
                        let _ = self
                            .store()
                            .update_feed_sync_state(
                                &sub.id,
                                None,
                                None,
                                None,
                                None,
                                Some(e.clone()),
                            )
                            .await;
                        Err(DomainError::IntegrationUnavailable(e))
                    }
                }
            }
            Ok(resp) => {
                let msg = format!("HTTP {}", resp.status);
                let _ = self
                    .store()
                    .update_feed_sync_state(&sub.id, None, None, None, None, Some(msg.clone()))
                    .await;
                Err(DomainError::IntegrationUnavailable(msg))
            }
            Err(e) => {
                let _ = self
                    .store()
                    .update_feed_sync_state(&sub.id, None, None, None, None, Some(e.clone()))
                    .await;
                Err(DomainError::IntegrationUnavailable(e))
            }
        }
    }

    pub async fn refresh_feed(&self, actor: &ActorContext, feed_id: &str) -> DomainResult<usize> {
        require_scope(actor, PermissionScope::Control)?;
        self.refresh_feed_by_id(feed_id).await
    }

    pub async fn refresh_all_feeds(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;
        let feeds = self
            .store()
            .list_feed_subscriptions()
            .await
            .map_err(map_storage)?;
        let mut refreshed = 0usize;
        let mut new_articles = 0usize;
        let mut errors = Vec::new();
        for f in feeds {
            match self.refresh_feed_by_id(&f.id).await {
                Ok(n) => {
                    refreshed += 1;
                    new_articles += n;
                }
                Err(e) => errors.push(json!({"feed_id": f.id, "error": e.to_string()})),
            }
        }
        Ok(json!({
            "refreshed": refreshed,
            "new_articles": new_articles,
            "errors": errors,
        }))
    }

    pub async fn delete_feed(&self, actor: &ActorContext, id: &str) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .delete_feed_subscription(id)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("feed.deleted", json!({"feed_id": id}))
            .await;
        Ok(())
    }

    pub async fn list_feed_articles(
        &self,
        actor: &ActorContext,
        feed_id: Option<String>,
        unread_only: bool,
        saved_only: bool,
        query: Option<String>,
        limit: i64,
    ) -> DomainResult<Vec<FeedArticle>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_feed_articles(feed_id, unread_only, saved_only, query, limit)
            .await
            .map_err(map_storage)
    }

    pub async fn fetch_full_article(
        &self,
        actor: &ActorContext,
        article_id: &str,
    ) -> DomainResult<FeedArticle> {
        require_scope(actor, PermissionScope::Observe)?;
        let article = self
            .store()
            .get_feed_article(article_id)
            .await
            .map_err(map_storage)?;
        if article.url.trim().is_empty() {
            return Err(DomainError::Validation(
                "article has no source URL to fetch".into(),
            ));
        }

        let resp = safe_http_get(
            &article.url,
            false,
            None,
            None,
            MAX_FEED_BYTES,
            Duration::from_secs(12),
        )
        .await
        .map_err(DomainError::IntegrationUnavailable)?;

        if !(200..300).contains(&resp.status) {
            return Err(DomainError::IntegrationUnavailable(format!(
                "article source returned HTTP {}",
                resp.status
            )));
        }

        let raw_html = String::from_utf8_lossy(&resp.body);
        let extracted =
            crate::launcher_services::extract_readable_article_html(&resp.final_url, &raw_html)
                .ok_or_else(|| {
                    DomainError::Validation(
                        "could not extract readable article body from source page".into(),
                    )
                })?;

        let plain = crate::launcher_services::strip_html_to_text(&extracted);
        let new_summary = if plain.len() > article.summary.as_deref().map_or(0, str::len) {
            Some(plain.chars().take(320).collect())
        } else {
            None
        };

        self.store()
            .update_feed_article_html(&article.id, &extracted, new_summary)
            .await
            .map_err(map_storage)
    }

    /// Read-It-Later URL Clipper: fetches any web page via SSRF-safe HTTP, extracts clean
    /// readable article HTML, archives it into Sentinel's built-in "Reading List" feed
    /// marked as saved, and optionally attaches an initial note.
    pub async fn clip_url_to_reading_list(
        &self,
        actor: &ActorContext,
        raw_url: &str,
        title_override: Option<String>,
        initial_note: Option<String>,
    ) -> DomainResult<FeedArticle> {
        require_scope(actor, PermissionScope::Control)?;
        let trimmed = raw_url.trim();
        if trimmed.is_empty()
            || (!trimmed.starts_with("http://") && !trimmed.starts_with("https://"))
        {
            return Err(DomainError::Validation(
                "clip URL must start with http:// or https://".into(),
            ));
        }

        let resp = safe_http_get(
            trimmed,
            false,
            None,
            None,
            MAX_FEED_BYTES,
            Duration::from_secs(14),
        )
        .await
        .map_err(DomainError::IntegrationUnavailable)?;

        if !(200..300).contains(&resp.status) {
            return Err(DomainError::IntegrationUnavailable(format!(
                "source page returned HTTP {}",
                resp.status
            )));
        }

        let raw_html = String::from_utf8_lossy(&resp.body);
        let extracted =
            crate::launcher_services::extract_readable_article_html(&resp.final_url, &raw_html);
        let fallback_title =
            extract_html_title(&raw_html).unwrap_or_else(|| resp.final_url.clone());
        let resolved_title = title_override
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or(fallback_title);

        let plain = extracted
            .as_deref()
            .map(crate::launcher_services::strip_html_to_text)
            .unwrap_or_else(|| crate::launcher_services::strip_html_to_text(&raw_html));
        let summary = if plain.is_empty() {
            None
        } else {
            Some(plain.chars().take(340).collect::<String>())
        };

        // Ensure the built-in "Reading List" subscription exists
        const READING_LIST_ID: &str = "reading-list-saved";
        let now = Utc::now();
        if self
            .store()
            .get_feed_subscription(READING_LIST_ID)
            .await
            .is_err()
        {
            let sub = FeedSubscription {
                id: READING_LIST_ID.to_string(),
                title: "Reading List".to_string(),
                feed_url: "sentinel://reading-list".to_string(),
                site_url: None,
                category: Some("Saved".to_string()),
                collection: Some("Reading List".to_string()),
                refresh_interval_secs: 86_400,
                etag: None,
                last_modified: None,
                last_fetched_at: Some(now),
                last_error: None,
                consecutive_errors: 0,
                unread_count: 0,
                created_at: now,
                updated_at: now,
            };
            let _ = self.store().upsert_feed_subscription(&sub).await;
        }

        let article_id = uuid::Uuid::now_v7().to_string();
        let article = FeedArticle {
            id: article_id.clone(),
            feed_id: READING_LIST_ID.to_string(),
            feed_title: Some("Reading List".to_string()),
            guid: resp.final_url.clone(),
            title: resolved_title,
            url: resp.final_url,
            author: None,
            summary,
            sanitized_html: extracted,
            published_at: Some(now),
            is_read: false,
            is_saved: true,
            created_at: now,
        };

        self.store()
            .upsert_feed_articles(std::slice::from_ref(&article))
            .await
            .map_err(map_storage)?;

        // Look up the stored article (in case same URL was clipped before and kept its original id)
        let stored = self
            .store()
            .list_feed_articles(Some(READING_LIST_ID.to_string()), false, false, None, 200)
            .await
            .map_err(map_storage)?
            .into_iter()
            .find(|a| a.guid == article.guid || a.id == article_id)
            .unwrap_or(article);

        // Ensure saved flag is set even on re-clip
        let _ = self
            .store()
            .mark_article_state(&stored.id, Some(false), Some(true))
            .await;

        if let Some(note_text) = initial_note
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
        {
            let existing = self
                .store()
                .get_article_note(stored.id.clone())
                .await
                .ok()
                .flatten();
            let highlights = existing.map(|e| e.highlights).unwrap_or_default();
            let _ = self
                .store()
                .upsert_article_note(stored.id.clone(), note_text, highlights)
                .await;
        }

        self.emit_launcher_event(
            "feed.articles_updated",
            json!({"feed_id": READING_LIST_ID, "clipped": true}),
        )
        .await;

        self.store()
            .get_feed_article(&stored.id)
            .await
            .map_err(map_storage)
    }

    pub async fn get_article_note(
        &self,
        actor: &ActorContext,
        article_id: &str,
    ) -> DomainResult<sentinel_storage::ArticleNoteRecord> {
        require_scope(actor, PermissionScope::Observe)?;
        let found = self
            .store()
            .get_article_note(article_id.to_string())
            .await
            .map_err(map_storage)?;
        Ok(
            found.unwrap_or_else(|| sentinel_storage::ArticleNoteRecord {
                article_id: article_id.to_string(),
                note: String::new(),
                highlights: Vec::new(),
                updated_at: Utc::now(),
            }),
        )
    }

    pub async fn save_article_note(
        &self,
        actor: &ActorContext,
        article_id: &str,
        note: String,
        highlights: Vec<sentinel_storage::ArticleHighlight>,
    ) -> DomainResult<sentinel_storage::ArticleNoteRecord> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .upsert_article_note(article_id.to_string(), note, highlights)
            .await
            .map_err(map_storage)
    }

    pub async fn mark_article_state(
        &self,
        actor: &ActorContext,
        article_id: &str,
        is_read: Option<bool>,
        is_saved: Option<bool>,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        self.store()
            .mark_article_state(article_id, is_read, is_saved)
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event(
            "feed.article_updated",
            json!({"article_id": article_id, "is_read": is_read, "is_saved": is_saved}),
        )
        .await;
        Ok(())
    }

    pub async fn mark_feed_all_read(
        &self,
        actor: &ActorContext,
        feed_id: Option<String>,
    ) -> DomainResult<usize> {
        require_scope(actor, PermissionScope::Control)?;
        let n = self
            .store()
            .mark_feed_all_read(feed_id.clone())
            .await
            .map_err(map_storage)?;
        self.emit_launcher_event("feed.articles_updated", json!({"feed_id": feed_id}))
            .await;
        Ok(n)
    }

    pub async fn import_opml(&self, actor: &ActorContext, opml_xml: &str) -> DomainResult<usize> {
        require_scope(actor, PermissionScope::Control)?;
        let entries = parse_opml(opml_xml).map_err(DomainError::Validation)?;
        let now = Utc::now();
        let mut count = 0usize;
        for (title, feed_url, category) in entries {
            let sub = FeedSubscription {
                id: uuid::Uuid::now_v7().to_string(),
                title,
                feed_url,
                site_url: None,
                category,
                collection: None,
                refresh_interval_secs: 900,
                etag: None,
                last_modified: None,
                last_fetched_at: None,
                last_error: None,
                consecutive_errors: 0,
                unread_count: 0,
                created_at: now,
                updated_at: now,
            };
            if self.store().upsert_feed_subscription(&sub).await.is_ok() {
                count += 1;
            }
        }
        self.emit_launcher_event("feed.articles_updated", json!({"imported_opml": count}))
            .await;
        Ok(count)
    }

    pub async fn export_opml(&self, actor: &ActorContext) -> DomainResult<String> {
        require_scope(actor, PermissionScope::Observe)?;
        let feeds = self
            .store()
            .list_feed_subscriptions()
            .await
            .map_err(map_storage)?;
        Ok(generate_opml(&feeds))
    }

    // ── Configuration Portability (Export / Import, zero secrets) ────────────

    pub async fn export_config_bundle(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<SentinelConfigBundle> {
        require_scope(actor, PermissionScope::Observe)?;
        let workspaces = self.list_workspaces(actor).await?;
        let apps = self.list_launcher_apps(actor, true).await?;
        let feeds = self.list_feeds(actor).await?;
        let custom_themes = self.list_custom_themes(actor).await?;
        let appearance = self.get_preference_or_default(actor, "appearance").await?;
        let shortcuts = self.get_preference_or_default(actor, "shortcuts").await?;
        Ok(SentinelConfigBundle {
            schema_version: 1,
            exported_at: Utc::now(),
            workspaces,
            apps,
            feeds,
            custom_themes,
            appearance,
            shortcuts,
        })
    }

    pub async fn import_config_bundle(
        &self,
        actor: &ActorContext,
        bundle: SentinelConfigBundle,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let mut apps_n = 0usize;
        let mut ws_n = 0usize;
        let mut feeds_n = 0usize;
        let mut themes_n = 0usize;

        for app in bundle.apps {
            self.upsert_launcher_app(actor, app).await?;
            apps_n += 1;
        }
        for ws in bundle.workspaces {
            self.upsert_workspace(actor, ws, None).await?;
            ws_n += 1;
        }
        for feed in bundle.feeds {
            self.store()
                .upsert_feed_subscription(&feed)
                .await
                .map_err(map_storage)?;
            feeds_n += 1;
        }
        for theme in bundle.custom_themes {
            self.upsert_custom_theme(actor, theme).await?;
            themes_n += 1;
        }
        if bundle.appearance.is_object() {
            self.set_launcher_preference(actor, "appearance", bundle.appearance)
                .await?;
        }
        if bundle.shortcuts.is_object() {
            self.set_launcher_preference(actor, "shortcuts", bundle.shortcuts)
                .await?;
        }
        Ok(json!({
            "imported_apps": apps_n,
            "imported_workspaces": ws_n,
            "imported_feeds": feeds_n,
            "imported_themes": themes_n,
        }))
    }

    pub async fn import_browser_bookmarks_html(
        &self,
        actor: &ActorContext,
        html: &str,
        group_name: Option<String>,
    ) -> DomainResult<usize> {
        require_scope(actor, PermissionScope::Control)?;
        let parsed = parse_browser_bookmarks_html(html);
        let existing = self
            .store()
            .list_launcher_apps(true)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        let mut count = 0usize;
        for (idx, (name, url)) in parsed.into_iter().enumerate() {
            if existing.iter().any(|a| a.url == url) {
                continue;
            }
            let icon = suggest_icon_for_app(&name, &url);
            let app = LauncherApp {
                id: uuid::Uuid::now_v7().to_string(),
                name,
                description: None,
                url,
                local_url: None,
                external_url: None,
                icon,
                categories: vec!["Bookmarks".into()],
                tags: vec!["imported".into()],
                group_name: group_name.clone().or_else(|| Some("Bookmarks".into())),
                favorite: false,
                open_mode: sentinel_core::AppOpenMode::NewTab,
                shortcut: None,
                resource_id: None,
                health_check: None,
                health_status: AppHealthStatus::default(),
                launch_count: 0,
                last_launched_at: None,
                archived: false,
                display_order: (existing.len() + idx) as i32,
                display_prefs: json!({}),
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_launcher_app(&app)
                .await
                .map_err(map_storage)?;
            count += 1;
        }
        self.emit_launcher_event("launcher.app_updated", json!({"imported_bookmarks": count}))
            .await;
        Ok(count)
    }
}

#[must_use]
pub fn default_preference_for_key(key: &str) -> Value {
    match key {
        "appearance" => json!({
            "schema_version": 1,
            "theme_id": "gruvbox-dark-medium",
            "dark_theme_id": "gruvbox-dark-medium",
            "light_theme_id": "gruvbox-light-medium",
            "follow_system": false,
            "favorite_themes": ["gruvbox-dark-medium", "catppuccin-mocha", "tokyo-night", "nord"],
            "font_family": "inter",
            "mono_font_family": "jetbrains-mono",
            "font_size_px": 13.5,
            "line_height": 1.48,
            "density": "comfortable",
            "radius_scale": "sm",
            "border_width": 1,
            "shadow_strength": "subtle",
            "widget_opacity": 1.0,
            "backdrop_blur_px": 0,
            "icon_size": "md",
            "nav_style": "sidebar",
            "usage_tracking_enabled": true
        }),
        "shortcuts" => json!({
            "schema_version": 1,
            "overrides": {}
        }),
        "search_engines" => json!({
            "schema_version": 1,
            "default_engine": "ddg",
            "engines": [
                {"prefix": "g", "name": "Google", "url": "https://www.google.com/search?q={query}"},
                {"prefix": "ddg", "name": "DuckDuckGo", "url": "https://duckduckgo.com/?q={query}"},
                {"prefix": "gh", "name": "GitHub", "url": "https://github.com/search?q={query}"},
                {"prefix": "mdn", "name": "MDN Docs", "url": "https://developer.mozilla.org/en-US/search?q={query}"},
                {"prefix": "crates", "name": "crates.io", "url": "https://crates.io/search?q={query}"}
            ]
        }),
        _ => json!({}),
    }
}

fn extract_html_title(raw_html: &str) -> Option<String> {
    let lower = raw_html.to_ascii_lowercase();
    if let Some(start) = lower.find("<title")
        && let Some(gt) = raw_html[start..].find('>')
    {
        let content_start = start + gt + 1;
        if let Some(end_rel) = lower[content_start..].find("</title>") {
            let title = raw_html[content_start..content_start + end_rel]
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">");
            let collapsed = title.split_whitespace().collect::<Vec<_>>().join(" ");
            if !collapsed.is_empty() {
                return Some(collapsed.chars().take(180).collect());
            }
        }
    }
    None
}
