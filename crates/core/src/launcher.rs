use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::id::ResourceId;

/// Typed icon descriptor supporting built-in catalogs, cached favicons, sanitized uploads,
/// text monograms, and emoji without eager icon bundle loading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum IconRef {
    Catalog {
        /// Catalog source: `dashboard-icons`, `selfhst`, `devicon`, `simple-icons`, `lucide`
        source: String,
        /// Icon slug or Lucide name (e.g. `unifi-protect`, `proxmox`, `home`, `server`)
        slug: String,
        #[serde(default)]
        variant: Option<String>,
    },
    Asset {
        /// SHA-256 content hash stored in Sentinel's local asset cache
        hash: String,
    },
    Favicon {
        /// Associated site URL; fetched server-side with SSRF guards and cached locally
        site_url: String,
        #[serde(default)]
        cached_hash: Option<String>,
    },
    Monogram {
        text: String,
        #[serde(default)]
        color: Option<String>,
    },
    Emoji {
        value: String,
    },
}

impl Default for IconRef {
    fn default() -> Self {
        Self::Catalog {
            source: "lucide".into(),
            slug: "globe".into(),
            variant: None,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum AppOpenMode {
    #[default]
    NewTab,
    SameTab,
    Popup,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum HealthCheckKind {
    #[default]
    Http,
    Tcp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppHealthConfig {
    pub enabled: bool,
    #[serde(default)]
    pub kind: HealthCheckKind,
    #[serde(default)]
    pub target_url: Option<String>,
    #[serde(default = "default_health_interval")]
    pub interval_secs: u64,
    #[serde(default = "default_health_timeout")]
    pub timeout_ms: u64,
    #[serde(default = "default_expected_status")]
    pub expected_status: u16,
    /// Must be explicitly opted-in for local RFC1918 LAN infrastructure monitoring.
    #[serde(default)]
    pub allow_local_lan: bool,
}

fn default_health_interval() -> u64 {
    60
}

fn default_health_timeout() -> u64 {
    4_000
}

fn default_expected_status() -> u16 {
    200
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum AppHealthState {
    Online,
    Degraded,
    Offline,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppHealthStatus {
    #[serde(default)]
    pub state: AppHealthState,
    #[serde(default)]
    pub status_code: Option<u16>,
    #[serde(default)]
    pub latency_ms: Option<u64>,
    #[serde(default)]
    pub last_checked_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_ok_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub error: Option<String>,
}

impl Default for AppHealthStatus {
    fn default() -> Self {
        Self {
            state: AppHealthState::Unknown,
            status_code: None,
            latency_ms: None,
            last_checked_at: None,
            last_ok_at: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppHealthHistoryPoint {
    pub app_id: String,
    pub state: AppHealthState,
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct LauncherApp {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub url: String,
    #[serde(default)]
    pub local_url: Option<String>,
    #[serde(default)]
    pub external_url: Option<String>,
    #[serde(default)]
    pub icon: IconRef,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub group_name: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub open_mode: AppOpenMode,
    #[serde(default)]
    pub shortcut: Option<String>,
    #[serde(default)]
    pub resource_id: Option<ResourceId>,
    #[serde(default)]
    pub health_check: Option<AppHealthConfig>,
    #[serde(default)]
    pub health_status: AppHealthStatus,
    #[serde(default)]
    pub launch_count: i64,
    #[serde(default)]
    pub last_launched_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub display_order: i32,
    #[serde(default)]
    pub display_prefs: Value,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct WidgetInstance {
    pub id: String,
    pub widget_type: String,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub title: String,
    #[serde(default = "default_col_span")]
    pub col_span: u8,
    #[serde(default = "default_row_span")]
    pub row_span: u8,
    #[serde(default)]
    pub order: i32,
    #[serde(default = "default_presentation")]
    pub presentation: String,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub mobile_override: Option<Value>,
}

fn default_schema_version() -> u32 {
    1
}

fn default_col_span() -> u8 {
    4
}

fn default_row_span() -> u8 {
    1
}

fn default_presentation() -> String {
    "medium".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct WorkspaceSection {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default = "default_columns")]
    pub columns: u8,
    #[serde(default)]
    pub order: i32,
    #[serde(default)]
    pub widgets: Vec<WidgetInstance>,
}

fn default_columns() -> u8 {
    12
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub slug: String,
    #[serde(default)]
    pub icon: IconRef,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub theme_override: Option<String>,
    #[serde(default)]
    pub background: Value,
    #[serde(default = "default_density")]
    pub density: String,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_revision")]
    pub revision: i64,
    #[serde(default)]
    pub display_order: i32,
    #[serde(default)]
    pub sections: Vec<WorkspaceSection>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn default_density() -> String {
    "comfortable".into()
}

fn default_revision() -> i64 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CustomThemeRecord {
    pub id: String,
    pub name: String,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub base_mode: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub license: Option<String>,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub palette: BTreeMap<String, String>,
    #[serde(default)]
    pub tokens: BTreeMap<String, String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CachedAssetRecord {
    pub hash: String,
    pub source_url: Option<String>,
    pub mime_type: String,
    pub size_bytes: i64,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_accessed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct FeedSubscription {
    pub id: String,
    pub title: String,
    pub feed_url: String,
    #[serde(default)]
    pub site_url: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub collection: Option<String>,
    #[serde(default = "default_feed_interval")]
    pub refresh_interval_secs: i64,
    #[serde(default)]
    pub etag: Option<String>,
    #[serde(default)]
    pub last_modified: Option<String>,
    #[serde(default)]
    pub last_fetched_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub consecutive_errors: i32,
    #[serde(default)]
    pub unread_count: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn default_feed_interval() -> i64 {
    900
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct FeedArticle {
    pub id: String,
    pub feed_id: String,
    pub feed_title: Option<String>,
    pub guid: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub sanitized_html: Option<String>,
    #[serde(default)]
    pub published_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub is_read: bool,
    #[serde(default)]
    pub is_saved: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct LauncherDiscoverySuggestion {
    pub resource_id: ResourceId,
    pub resource_name: String,
    pub suggested_name: String,
    pub suggested_url: String,
    pub suggested_icon: IconRef,
    pub suggested_category: String,
    pub already_registered: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct SentinelConfigBundle {
    pub schema_version: u32,
    pub exported_at: DateTime<Utc>,
    pub workspaces: Vec<Workspace>,
    pub apps: Vec<LauncherApp>,
    pub feeds: Vec<FeedSubscription>,
    pub custom_themes: Vec<CustomThemeRecord>,
    pub appearance: Value,
    pub shortcuts: Value,
}
