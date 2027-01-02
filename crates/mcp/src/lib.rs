use std::sync::Arc;

use base64::Engine;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, ListResourcesResult, PaginatedRequestParams,
    ReadResourceRequestParams, ReadResourceResponse, ReadResourceResult, Resource as McpResource,
    ResourceContents, ServerCapabilities, ServerConfig,
};
use rmcp::service::RequestContext;
use rmcp::transport::stdio;
use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler, ServiceExt, tool, tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::{
    AppService, CreateMaintenanceEntryInput, RecordObservationInput, ResolveQuestionInput,
    UpdateHouseAssetInput, UpsertHouseSpecInput, UpsertRunbookPageRequest,
};
use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, CustomThemeRecord, DomainError, LauncherApp,
    PermissionScope, ResourceHealth, ResourceId, Workspace,
};
use sentinel_storage::NewCameraBookmarkRecord;

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DailyBriefingArgs {
    #[schemars(description = "Lookback window in hours (default 24, max 168).")]
    pub hours: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CameraBookmarkArgs {
    #[schemars(description = "Action: 'list' (default), 'create', or 'delete'.")]
    pub action: Option<String>,
    #[schemars(description = "Camera resource UUID (for create or filtering list).")]
    pub resource_id: Option<String>,
    #[schemars(description = "Bookmark ID (required for delete).")]
    pub bookmark_id: Option<String>,
    #[schemars(description = "Unix timestamp in milliseconds (required for create).")]
    pub timestamp_ms: Option<i64>,
    #[schemars(description = "Short bookmark title (required for create).")]
    pub title: Option<String>,
    #[schemars(
        description = "Tag: delivery, package, contractor, animal, visitor, security, note."
    )]
    pub tag: Option<String>,
    #[schemars(description = "Optional incident note.")]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct PreviewCommandSafetyArgs {
    #[schemars(
        description = "Sentinel command name, e.g. 'switch.set_state' or 'climate.set_target'."
    )]
    pub command_name: String,
    #[schemars(description = "Optional target resource UUID.")]
    pub resource_id: Option<String>,
    #[schemars(description = "Optional command input JSON payload.")]
    pub input: Option<Value>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpsertWorkspaceArgs {
    #[schemars(description = "Full Workspace JSON definition to create or update.")]
    pub workspace: Workspace,
    #[schemars(description = "Optional expected revision for optimistic concurrency protection.")]
    pub expected_revision: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpsertLauncherAppArgs {
    #[schemars(description = "Full LauncherApp JSON definition to create or update.")]
    pub app: LauncherApp,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SubscribeFeedArgs {
    #[schemars(description = "Feed or website URL (RSS/Atom auto-discovery supported).")]
    pub url: String,
    #[schemars(description = "Optional display title override.")]
    pub title: Option<String>,
    #[schemars(description = "Optional feed category.")]
    pub category: Option<String>,
    #[schemars(description = "Optional feed collection.")]
    pub collection: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchArticlesArgs {
    #[schemars(description = "Optional substring query against title and summary.")]
    pub query: Option<String>,
    #[schemars(description = "Optional specific feed ID filter.")]
    pub feed_id: Option<String>,
    #[schemars(description = "If true, return only unread articles.")]
    #[serde(default)]
    pub unread_only: bool,
    #[schemars(description = "If true, return only saved/bookmarked articles.")]
    #[serde(default)]
    pub saved_only: bool,
    #[schemars(description = "Maximum articles to return (default 40, max 200).")]
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ManageThemesArgs {
    #[schemars(description = "Action: 'list', 'upsert', 'delete', or 'set_appearance'.")]
    pub action: String,
    #[schemars(description = "CustomThemeRecord when action='upsert'.")]
    pub theme: Option<CustomThemeRecord>,
    #[schemars(description = "Theme ID when action='delete'.")]
    pub theme_id: Option<String>,
    #[schemars(description = "Appearance preferences JSON when action='set_appearance'.")]
    pub appearance: Option<Value>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ManageShortcutsArgs {
    #[schemars(description = "Action: 'get' or 'set'.")]
    pub action: String,
    #[schemars(description = "Shortcuts mapping JSON when action='set'.")]
    pub shortcuts: Option<Value>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseSearchArgs {
    #[schemars(
        description = "Search query matched against house equipment, circuits, documents, and extracted manual PDF page text."
    )]
    pub query: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseAssetArgs {
    #[schemars(
        description = "House asset ID (e.g. 'elec-main', 'hvac-zone-panel', 'water-heater-left', 'net-gateway')."
    )]
    pub asset_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseCircuitsArgs {
    #[schemars(
        description = "Optional electrical panel asset ID filter (e.g. 'elec-main' or 'elec-well-septic')."
    )]
    pub panel_asset_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseManualSearchArgs {
    #[schemars(
        description = "Full-text query to search across extracted manufacturer manual PDF pages."
    )]
    pub query: String,
    #[schemars(description = "Optional specific house document ID filter.")]
    pub document_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseRecordMaintenanceArgs {
    #[schemars(description = "House asset ID this service entry applies to.")]
    pub asset_id: String,
    #[schemars(
        description = "Service date (ISO-8601 date string such as '2026-11-29') or null if unknown."
    )]
    pub service_date: Option<String>,
    #[schemars(description = "Short summary of the work performed.")]
    pub work_performed: String,
    #[schemars(description = "Optional contractor, technician, or 'DIY'.")]
    pub provider: Option<String>,
    #[schemars(description = "Optional detailed service notes.")]
    pub notes: Option<String>,
    #[schemars(description = "Optional cost in cents.")]
    pub cost_cents: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseResolveQuestionArgs {
    #[schemars(description = "Verification question ID to resolve or update.")]
    pub question_id: String,
    #[schemars(
        description = "New status: 'resolved', 'in_progress', or 'open'. Defaults to 'resolved'."
    )]
    pub status: Option<String>,
    #[schemars(description = "Factual answer or finding observed.")]
    pub resolution_answer: String,
    #[schemars(
        description = "Evidence reference supporting the resolution (photo ID, document/page, nameplate reading, measurement)."
    )]
    pub resolution_evidence_ref: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseUpdateAssetArgs {
    #[schemars(description = "House asset ID to update.")]
    pub asset_id: String,
    #[schemars(description = "Updated component name.")]
    pub name: Option<String>,
    #[schemars(description = "Updated purpose description.")]
    pub purpose: Option<String>,
    #[schemars(description = "Updated location text.")]
    pub location_text: Option<String>,
    #[schemars(description = "Updated manufacturer.")]
    pub manufacturer: Option<String>,
    #[schemars(description = "Confirmed installed model (leave unset if unverified).")]
    pub model: Option<String>,
    #[schemars(description = "Candidate model or family.")]
    pub candidate_model: Option<String>,
    #[schemars(description = "Serial number.")]
    pub serial: Option<String>,
    #[schemars(description = "Confirmed install date (never populate from manufacture date).")]
    pub install_date: Option<String>,
    #[schemars(
        description = "Equipment status: documented, needs_verification, in_service, out_of_service."
    )]
    pub equipment_status: Option<String>,
    #[schemars(
        description = "Identification status: observed, label_reported, user_reported, tentative, unknown."
    )]
    pub identification_status: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseUpsertSpecArgs {
    #[schemars(description = "House asset ID.")]
    pub asset_id: String,
    #[schemars(description = "Specification key (e.g. bus_rating_amps, aux_heat_kw).")]
    pub spec_key: String,
    #[schemars(description = "JSON value (string, number, boolean, or null when unknown).")]
    pub value: Value,
    #[schemars(description = "Optional engineering unit (kW, A, V, gal, psi).")]
    pub unit: Option<String>,
    #[schemars(description = "Evidence status: observed, user_reported, label_reported, unknown.")]
    pub evidence_status: String,
    #[schemars(description = "Optional source citation (photo filename, manual/page).")]
    pub source_ref: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunbookSearchArgs {
    #[schemars(
        description = "Search query matched against titles, tags, summaries, and Markdown body."
    )]
    pub query: String,
    #[schemars(
        description = "Optional category filter (e.g. 'Networking', 'Security', 'Storage')."
    )]
    pub category: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunbookReadArgs {
    #[schemars(
        description = "Runbook page slug (e.g. 'home', 'network-and-vlans') or filename (e.g. 'README.md')."
    )]
    pub slug: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunbookUpsertArgs {
    #[schemars(description = "Target page slug (e.g. 'home' or 'proxmox-cluster').")]
    pub slug: Option<String>,
    #[schemars(
        description = "Optional explicit .md filename inside the runbook root (e.g. '09-backups.md')."
    )]
    pub filename: Option<String>,
    #[schemars(description = "Page display title in YAML frontmatter.")]
    pub title: Option<String>,
    #[schemars(
        description = "Category (e.g. Overview, Networking, Security, Storage, Compute, Media, Operations, Planning)."
    )]
    pub category: Option<String>,
    #[schemars(description = "Numeric sort order within category (0 for home/README).")]
    pub order: Option<i32>,
    #[schemars(description = "Short 1-line summary for sidebar and search previews.")]
    pub summary: Option<String>,
    #[schemars(description = "List of tags for filtering and search.")]
    pub tags: Option<Vec<String>>,
    #[schemars(
        description = "Markdown body content (without YAML frontmatter; frontmatter is generated/updated automatically with today's updated date)."
    )]
    pub body: Option<String>,
    #[schemars(
        description = "Alternative full raw Markdown including YAML frontmatter (updated date is still refreshed automatically)."
    )]
    pub markdown: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunbookUploadAssetArgs {
    #[schemars(
        description = "Filename with allowed extension (.png, .jpg, .jpeg, .webp, .svg, .pdf)."
    )]
    pub filename: String,
    #[schemars(
        description = "Base64-encoded binary content of the asset (standard base64, no data: prefix required)."
    )]
    pub content_base64: String,
    #[schemars(description = "Optional MIME type hint (e.g. 'image/png', 'application/pdf').")]
    pub mime_type: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunbookDeleteArgs {
    #[schemars(description = "Runbook page slug or filename to delete.")]
    pub slug: String,
    #[schemars(description = "Must be true to delete the home/README.md page; defaults to false.")]
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseRecordObservationArgs {
    #[schemars(description = "House asset ID to attach this read-only observation to.")]
    pub asset_id: String,
    #[schemars(description = "Metric name (e.g. current_amps, tank_temp_f, ups_load_pct).")]
    pub metric: String,
    #[schemars(description = "Observed metric value.")]
    pub value: Value,
    #[schemars(description = "Optional unit (A, W, F, %, psi).")]
    pub unit: Option<String>,
    #[schemars(
        description = "Telemetry source identifier (e.g. emporia-vue, nut-ups, homekit-sensor)."
    )]
    pub source: String,
    #[schemars(description = "Optional quality indicator (good, estimated, degraded).")]
    pub quality: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CameraTimelineArgs {
    #[schemars(description = "Camera or doorbell resource UUID.")]
    pub resource_id: String,
    #[schemars(
        description = "How many hours back from now to fetch recorded events (default 6, max 168)."
    )]
    pub hours: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HouseReadManualPagesArgs {
    #[schemars(
        description = "House manual document ID (from house_list_manuals or house_search_manuals)."
    )]
    pub document_id: String,
    #[schemars(description = "Optional 1-based start page (inclusive).")]
    pub start_page: Option<i32>,
    #[schemars(description = "Optional 1-based end page (inclusive).")]
    pub end_page: Option<i32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListResourcesArgs {
    #[schemars(
        description = "Optional substring filter matched against resource name, model, or kind."
    )]
    pub query: Option<String>,
    #[schemars(
        description = "Optional resource kind filter (e.g. camera, doorbell, floodlight, sensor, virtual_machine)."
    )]
    pub kind: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct InspectResourceArgs {
    #[schemars(description = "UUID of the household resource to inspect.")]
    pub resource_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ExecuteCommandArgs {
    #[schemars(
        description = "Canonical command name from list_commands (e.g. switch.set_state, light.set_brightness)."
    )]
    pub command_name: String,
    #[schemars(description = "Optional target resource UUID.")]
    pub resource_id: Option<String>,
    #[schemars(description = "Typed JSON arguments matching the command's input_schema.")]
    #[serde(default)]
    pub input: Value,
    #[schemars(description = "Optional idempotency key for safe retries.")]
    pub idempotency_key: Option<String>,
    #[schemars(
        description = "Confirmation token returned by a previous call when executing privileged commands."
    )]
    pub confirmation_token: Option<String>,
}

#[derive(Clone)]
pub struct SentinelMcpServer {
    app: AppService,
    actor: ActorContext,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
}

#[tool_router]
impl SentinelMcpServer {
    #[must_use]
    pub fn new(app: AppService, actor: ActorContext) -> Self {
        Self {
            app,
            actor,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(
        description = "List devices automatically discovered on the local household LAN (Ecobee thermostats, Philips Hue Bridges, UniFi OS consoles, Kasa/Shelly smart outlets, Matter/HomeKit accessories)."
    )]
    async fn list_discovered_devices(&self) -> Result<CallToolResult, McpError> {
        let devices = self
            .app
            .list_discovered_devices(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&devices)
    }

    #[tool(
        description = "Discover household resources (cameras, doorbells, thermostats, lights, appliances, outlets, network devices, sensors, infrastructure, services) with capabilities, health, and Apple Home status."
    )]
    async fn list_resources(
        &self,
        Parameters(args): Parameters<ListResourcesArgs>,
    ) -> Result<CallToolResult, McpError> {
        let mut resources = self
            .app
            .list_resources(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        if let Some(q) = args.query.as_deref() {
            let ql = q.to_ascii_lowercase();
            resources.retain(|r| {
                r.name.to_ascii_lowercase().contains(&ql)
                    || r.model
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&ql)
            });
        }
        if let Some(k) = args.kind.as_deref() {
            let kl = k.to_ascii_lowercase();
            resources.retain(|r| {
                serde_json::to_value(r.kind)
                    .ok()
                    .and_then(|v| v.as_str().map(|s| s.eq_ignore_ascii_case(&kl)))
                    .unwrap_or(false)
            });
        }
        json_tool_result(&resources)
    }

    #[tool(
        description = "Inspect a specific resource's current state, capabilities, relationships, and recent events."
    )]
    async fn inspect_resource(
        &self,
        Parameters(args): Parameters<InspectResourceArgs>,
    ) -> Result<CallToolResult, McpError> {
        let rid: ResourceId = args
            .resource_id
            .parse()
            .map_err(|_| McpError::invalid_params("invalid resource_id UUID", None))?;
        let resource = self
            .app
            .get_resource(&self.actor, rid)
            .await
            .map_err(domain_to_mcp)?;
        let rels = self
            .app
            .list_relationships(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let rid_str = rid.to_string();
        let related: Vec<_> = rels
            .into_iter()
            .filter(|r| r.source_id == rid_str || r.target_id == rid_str)
            .collect();
        let events = self
            .app
            .list_events(&self.actor, Some(rid), None, 20)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&json!({
            "resource": resource,
            "relationships": related,
            "recent_events": events,
        }))
    }

    #[tool(
        description = "List organizational spaces (buildings, floors, rooms, networks, groups) and resource relationships."
    )]
    async fn list_spaces_and_relationships(&self) -> Result<CallToolResult, McpError> {
        let spaces = self
            .app
            .list_spaces(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let relationships = self
            .app
            .list_relationships(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&json!({
            "spaces": spaces,
            "relationships": relationships,
        }))
    }

    #[tool(
        description = "List configured integrations, sync health, and Apple Home / local execution compatibility profiles."
    )]
    async fn list_integrations(&self) -> Result<CallToolResult, McpError> {
        let instances = self
            .app
            .list_integrations(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let descriptors = self.app.list_integration_descriptors();
        json_tool_result(&json!({
            "instances": instances,
            "providers": descriptors,
        }))
    }

    #[tool(
        description = "Discover all canonical Sentinel commands with their required permission scopes, capabilities, schemas, and confirmation policies."
    )]
    async fn list_commands(&self) -> Result<CallToolResult, McpError> {
        let commands = self.app.list_command_descriptors();
        json_tool_result(&commands)
    }

    #[tool(
        description = "Execute an authorized canonical command through Sentinel's CommandBus. Privileged commands return a confirmation_token challenge on first invocation."
    )]
    async fn execute_command(
        &self,
        Parameters(args): Parameters<ExecuteCommandArgs>,
    ) -> Result<CallToolResult, McpError> {
        let resource_id = args
            .resource_id
            .as_deref()
            .map(|s| {
                s.parse::<ResourceId>()
                    .map_err(|_| McpError::invalid_params("invalid resource_id UUID", None))
            })
            .transpose()?;

        let req = CommandRequest {
            command_name: args.command_name,
            resource_id,
            input: if args.input.is_null() {
                json!({})
            } else {
                args.input
            },
            idempotency_key: args.idempotency_key,
            correlation_id: CorrelationId::new(),
            deadline_ms: None,
            confirmation_token: args.confirmation_token,
        };

        match self.app.execute_command(&self.actor, req).await {
            Ok(exec) => json_tool_result(&exec),
            Err(DomainError::ConfirmationRequired {
                command,
                confirmation_token,
                reason,
            }) => json_tool_result(&json!({
                "status": "confirmation_required",
                "command": command,
                "confirmation_token": confirmation_token,
                "reason": reason,
            })),
            Err(err) => Err(domain_to_mcp(err)),
        }
    }

    #[tool(description = "Inspect automation definitions and recent automation execution history.")]
    async fn list_automations(&self) -> Result<CallToolResult, McpError> {
        let defs = self
            .app
            .list_automations(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let runs = self
            .app
            .list_automation_runs(&self.actor, 25)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&json!({
            "automations": defs,
            "recent_runs": runs,
        }))
    }

    #[tool(
        description = "Inspect Sentinel platform health, live runtime tasks, latency distributions, queue depth, SQLite diagnostics, HomeKit bridge status, and recent activity."
    )]
    async fn diagnose_platform(&self) -> Result<CallToolResult, McpError> {
        let diagnostics = self
            .app
            .system_diagnostics(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let runtime = self
            .app
            .runtime_introspection(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let homekit = self
            .app
            .homekit_status(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let recent_events = self
            .app
            .list_events(&self.actor, None, None, 20)
            .await
            .map_err(domain_to_mcp)?;
        let recent_commands = self
            .app
            .list_command_executions(&self.actor, 15)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&json!({
            "system": diagnostics,
            "runtime": runtime,
            "homekit": homekit,
            "recent_events": recent_events,
            "recent_commands": recent_commands,
        }))
    }

    #[tool(
        description = "Inspect live in-memory resource state (observed vs desired state, pending commands, freshness) without waiting on database polling."
    )]
    async fn inspect_live_state(&self) -> Result<CallToolResult, McpError> {
        let states = self
            .app
            .list_live_states(&self.actor, &[])
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&states)
    }

    #[tool(
        description = "List all personal launcher workspaces, their sections, widgets, and active theme overrides."
    )]
    async fn list_workspaces(&self) -> Result<CallToolResult, McpError> {
        let items = self
            .app
            .list_workspaces(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&items)
    }

    #[tool(
        description = "Create or update a Sentinel personal workspace with optimistic concurrency protection."
    )]
    async fn upsert_workspace(
        &self,
        Parameters(args): Parameters<UpsertWorkspaceArgs>,
    ) -> Result<CallToolResult, McpError> {
        let saved = self
            .app
            .upsert_workspace(&self.actor, args.workspace, args.expected_revision)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&saved)
    }

    #[tool(
        description = "List all registered launcher applications and bookmarks, including favorites, groups, icons, and health status."
    )]
    async fn list_launcher_apps(&self) -> Result<CallToolResult, McpError> {
        let apps = self
            .app
            .list_launcher_apps(&self.actor, false)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&apps)
    }

    #[tool(description = "Create or update a launcher application or bookmark.")]
    async fn upsert_launcher_app(
        &self,
        Parameters(args): Parameters<UpsertLauncherAppArgs>,
    ) -> Result<CallToolResult, McpError> {
        let saved = self
            .app
            .upsert_launcher_app(&self.actor, args.app)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&saved)
    }

    #[tool(description = "List all subscribed RSS/Atom feeds with unread counts and sync status.")]
    async fn list_feeds(&self) -> Result<CallToolResult, McpError> {
        let feeds = self
            .app
            .list_feeds(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&feeds)
    }

    #[tool(
        description = "Subscribe to an RSS or Atom feed (with automatic feed discovery from site URLs)."
    )]
    async fn subscribe_feed(
        &self,
        Parameters(args): Parameters<SubscribeFeedArgs>,
    ) -> Result<CallToolResult, McpError> {
        let sub = self
            .app
            .subscribe_feed(
                &self.actor,
                args.url,
                args.title,
                args.category,
                args.collection,
                None,
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&sub)
    }

    #[tool(description = "Search or filter aggregated RSS/Atom articles across subscribed feeds.")]
    async fn search_articles(
        &self,
        Parameters(args): Parameters<SearchArticlesArgs>,
    ) -> Result<CallToolResult, McpError> {
        let articles = self
            .app
            .list_feed_articles(
                &self.actor,
                args.feed_id,
                args.unread_only,
                args.saved_only,
                args.query,
                args.limit.unwrap_or(40).clamp(1, 200),
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&articles)
    }

    #[tool(
        description = "List or manage custom IDE themes and active appearance preferences (default Gruvbox Dark)."
    )]
    async fn manage_themes(
        &self,
        Parameters(args): Parameters<ManageThemesArgs>,
    ) -> Result<CallToolResult, McpError> {
        match args.action.as_str() {
            "list" => {
                let custom = self
                    .app
                    .list_custom_themes(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?;
                let appearance = self
                    .app
                    .get_preference_or_default(&self.actor, "appearance")
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&json!({
                    "appearance": appearance,
                    "custom_themes": custom,
                }))
            }
            "upsert" => {
                let theme = args
                    .theme
                    .ok_or_else(|| McpError::invalid_params("missing theme payload", None))?;
                let saved = self
                    .app
                    .upsert_custom_theme(&self.actor, theme)
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&saved)
            }
            "delete" => {
                let id = args
                    .theme_id
                    .ok_or_else(|| McpError::invalid_params("missing theme_id", None))?;
                self.app
                    .delete_custom_theme(&self.actor, &id)
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&json!({"deleted": id}))
            }
            "set_appearance" => {
                let val = args
                    .appearance
                    .ok_or_else(|| McpError::invalid_params("missing appearance payload", None))?;
                let saved = self
                    .app
                    .set_launcher_preference(&self.actor, "appearance", val)
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&saved)
            }
            other => Err(McpError::invalid_params(
                format!("unsupported action '{other}'"),
                None,
            )),
        }
    }

    #[tool(description = "Read or update persisted keyboard shortcut overrides.")]
    async fn manage_shortcuts(
        &self,
        Parameters(args): Parameters<ManageShortcutsArgs>,
    ) -> Result<CallToolResult, McpError> {
        match args.action.as_str() {
            "get" => {
                let val = self
                    .app
                    .get_preference_or_default(&self.actor, "shortcuts")
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&val)
            }
            "set" => {
                let val = args
                    .shortcuts
                    .ok_or_else(|| McpError::invalid_params("missing shortcuts payload", None))?;
                let saved = self
                    .app
                    .set_launcher_preference(&self.actor, "shortcuts", val)
                    .await
                    .map_err(domain_to_mcp)?;
                json_tool_result(&saved)
            }
            other => Err(McpError::invalid_params(
                format!("unsupported action '{other}'"),
                None,
            )),
        }
    }

    #[tool(
        description = "Export a sanitized, secret-free JSON bundle of all workspaces, launcher apps, custom themes, RSS feeds, and appearance preferences."
    )]
    async fn export_workspace_config(&self) -> Result<CallToolResult, McpError> {
        let bundle = self
            .app
            .export_config_bundle(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&bundle)
    }

    #[tool(
        description = "Read-only summary of the House equipment registry across Electrical, HVAC, Water, Septic, and Network systems, including storage root availability, documentation completeness, open verification questions, calculations, and recent maintenance."
    )]
    async fn house_overview(&self) -> Result<CallToolResult, McpError> {
        let overview = self
            .app
            .get_house_overview(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&overview)
    }

    #[tool(
        description = "Search House equipment, electrical circuits, manuals, and extracted PDF manual pages. Preserves evidence status, uncertainty, and page numbers."
    )]
    async fn house_search(
        &self,
        Parameters(args): Parameters<HouseSearchArgs>,
    ) -> Result<CallToolResult, McpError> {
        let result = self
            .app
            .search_house(&self.actor, &args.query)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&result)
    }

    #[tool(
        description = "Inspect a specific House equipment asset including specifications with units and evidence status, photos, manuals with revisions and match scope, circuits, typed relationships with verification status, read-only observations with timestamps, maintenance history, and open verification questions."
    )]
    async fn house_get_asset(
        &self,
        Parameters(args): Parameters<HouseAssetArgs>,
    ) -> Result<CallToolResult, McpError> {
        let detail = self
            .app
            .get_house_asset_detail(&self.actor, &args.asset_id)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&detail)
    }

    #[tool(
        description = "List electrical panel circuits preserving original labels, two-pole positions, breaker ratings, and untraced directory verification status."
    )]
    async fn house_list_circuits(
        &self,
        Parameters(args): Parameters<HouseCircuitsArgs>,
    ) -> Result<CallToolResult, McpError> {
        let circuits = self
            .app
            .list_house_circuits(&self.actor, args.panel_asset_id)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&circuits)
    }

    #[tool(
        description = "List all archived PDF manuals and reference documents in the House Manuals Vault with IDs, linked equipment, page counts, covered models, and indexing status."
    )]
    async fn house_list_manuals(&self) -> Result<CallToolResult, McpError> {
        let docs = self
            .app
            .list_house_documents(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&docs)
    }

    #[tool(
        description = "Search extracted text inside archived manufacturer PDF manuals (supports multi-word queries), returning document title, revision, and exact 1-based page number citations."
    )]
    async fn house_search_manuals(
        &self,
        Parameters(args): Parameters<HouseManualSearchArgs>,
    ) -> Result<CallToolResult, McpError> {
        let hits = self
            .app
            .search_house_manual_pages(&self.actor, &args.query, args.document_id)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&hits)
    }

    #[tool(
        description = "Read the full extracted text of specific pages (or the whole document) from an archived House PDF manual, formatted with exact page numbers for technical troubleshooting."
    )]
    async fn house_read_manual_pages(
        &self,
        Parameters(args): Parameters<HouseReadManualPagesArgs>,
    ) -> Result<CallToolResult, McpError> {
        let data = self
            .app
            .get_house_document_pages(
                &self.actor,
                &args.document_id,
                args.start_page,
                args.end_page,
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&data)
    }

    #[tool(
        description = "Record a new service or maintenance log entry for a House asset (requires Control scope; never modifies live autonomous house equipment)."
    )]
    async fn house_record_maintenance(
        &self,
        Parameters(args): Parameters<HouseRecordMaintenanceArgs>,
    ) -> Result<CallToolResult, McpError> {
        let entry = self
            .app
            .create_house_maintenance_entry(
                &self.actor,
                CreateMaintenanceEntryInput {
                    asset_id: args.asset_id,
                    service_date: args.service_date,
                    work_performed: args.work_performed,
                    provider: args.provider,
                    notes: args.notes,
                    cost_cents: args.cost_cents,
                    attachment_ids: Vec::new(),
                },
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&entry)
    }

    #[tool(
        description = "Resolve or update an open House verification question with factual findings and supporting evidence (requires Control scope)."
    )]
    async fn house_resolve_question(
        &self,
        Parameters(args): Parameters<HouseResolveQuestionArgs>,
    ) -> Result<CallToolResult, McpError> {
        let q = self
            .app
            .resolve_house_question(
                &self.actor,
                &args.question_id,
                ResolveQuestionInput {
                    status: args.status.unwrap_or_else(|| "resolved".to_string()),
                    resolution_answer: Some(args.resolution_answer),
                    resolution_evidence_ref: args.resolution_evidence_ref,
                },
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&q)
    }

    #[tool(
        description = "Update verified metadata on a House equipment asset (marks updated fields as user_modified so future imports preserve them; requires Control scope)."
    )]
    async fn house_update_asset(
        &self,
        Parameters(args): Parameters<HouseUpdateAssetArgs>,
    ) -> Result<CallToolResult, McpError> {
        let updated = self
            .app
            .update_house_asset(
                &self.actor,
                &args.asset_id,
                UpdateHouseAssetInput {
                    name: args.name,
                    purpose: args.purpose,
                    location_text: args.location_text,
                    manufacturer: args.manufacturer,
                    model: args.model,
                    candidate_model: args.candidate_model,
                    serial: args.serial,
                    identification_status: args.identification_status,
                    equipment_status: args.equipment_status,
                    connectivity_status: None,
                    linked_resource_id: None,
                    install_date: args.install_date,
                    sentinel_notes: None,
                    clear_conflicts: false,
                },
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&updated)
    }

    #[tool(
        description = "Add or update a unit-bearing specification with evidence status and source citation on a House asset (requires Control scope)."
    )]
    async fn house_upsert_spec(
        &self,
        Parameters(args): Parameters<HouseUpsertSpecArgs>,
    ) -> Result<CallToolResult, McpError> {
        let spec = self
            .app
            .upsert_house_asset_spec(
                &self.actor,
                &args.asset_id,
                UpsertHouseSpecInput {
                    spec_key: args.spec_key,
                    value: args.value,
                    unit: args.unit,
                    evidence_status: args.evidence_status,
                    source_ref: args.source_ref,
                },
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&spec)
    }

    #[tool(
        description = "Ingest a read-only timestamped telemetry observation linked to a House asset (keeps observations distinct from nameplate specs; requires Control scope)."
    )]
    async fn house_record_observation(
        &self,
        Parameters(args): Parameters<HouseRecordObservationArgs>,
    ) -> Result<CallToolResult, McpError> {
        let obs = self
            .app
            .record_house_observation(
                &self.actor,
                &args.asset_id,
                RecordObservationInput {
                    metric: args.metric,
                    value: args.value,
                    unit: args.unit,
                    source: args.source,
                    quality: args.quality,
                    metadata: None,
                },
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&obs)
    }

    #[tool(
        description = "List recorded motion, person, vehicle, animal, and doorbell events on a camera's UniFi Protect NVR timeline (requires Security scope)."
    )]
    async fn camera_timeline(
        &self,
        Parameters(args): Parameters<CameraTimelineArgs>,
    ) -> Result<CallToolResult, McpError> {
        let rid: ResourceId = args
            .resource_id
            .parse()
            .map_err(|_| McpError::invalid_params("invalid resource_id UUID", None))?;
        let hours = args.hours.unwrap_or(6).clamp(1, 168);
        let end_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let start_ms = end_ms - hours * 3_600 * 1000;
        let events = self
            .app
            .list_camera_timeline(&self.actor, rid, start_ms, end_ms)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&events)
    }

    #[tool(
        description = "Generate a 'While You Were Out' daily household briefing summarizing doorbell rings, smart detections (person/package/vehicle/animal), saved camera bookmarks, offline devices, climate status, and upcoming House maintenance."
    )]
    async fn get_daily_home_briefing(
        &self,
        Parameters(args): Parameters<DailyBriefingArgs>,
    ) -> Result<CallToolResult, McpError> {
        let hours = args.hours.unwrap_or(24).clamp(1, 168);
        let cutoff = chrono::Utc::now() - chrono::Duration::hours(hours);
        let resources = self
            .app
            .list_resources(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        let events = self
            .app
            .list_events(&self.actor, None, None, 250)
            .await
            .map_err(domain_to_mcp)?;
        let bookmarks = self
            .app
            .store()
            .list_camera_bookmarks(None, 25)
            .await
            .unwrap_or_default();
        let tasks = self
            .app
            .store()
            .list_house_maintenance_tasks(None)
            .await
            .unwrap_or_default();

        let names: std::collections::HashMap<ResourceId, String> =
            resources.iter().map(|r| (r.id, r.name.clone())).collect();
        let mut doorbell_rings = 0usize;
        let mut detections: std::collections::BTreeMap<String, usize> =
            std::collections::BTreeMap::new();
        let mut highlights = Vec::new();

        for ev in &events {
            if ev.timestamp < cutoff {
                continue;
            }
            let cam = ev
                .resource_id
                .and_then(|id| names.get(&id))
                .cloned()
                .unwrap_or_else(|| "Device".into());
            if ev.event_type == "doorbell.ring" {
                doorbell_rings += 1;
                if highlights.len() < 12 {
                    highlights.push(json!({
                        "kind": "doorbell",
                        "camera": cam,
                        "timestamp": ev.timestamp,
                    }));
                }
            } else if ev.event_type == "smart.detected" {
                let kind = ev
                    .payload
                    .get("smart_type")
                    .or_else(|| ev.payload.get("object_type"))
                    .and_then(Value::as_str)
                    .unwrap_or("motion")
                    .to_ascii_lowercase();
                *detections.entry(kind.clone()).or_insert(0) += 1;
                if highlights.len() < 12 {
                    highlights.push(json!({
                        "kind": kind,
                        "camera": cam,
                        "timestamp": ev.timestamp,
                    }));
                }
            }
        }

        let offline: Vec<Value> = resources
            .iter()
            .filter(|r| {
                r.health == ResourceHealth::Unreachable
                    || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
            })
            .map(|r| json!({ "id": r.id, "name": r.name, "kind": r.kind, "health": r.health }))
            .collect();

        let due_tasks: Vec<Value> = tasks
            .into_iter()
            .filter(|t| {
                !t.status.eq_ignore_ascii_case("completed")
                    && t.next_due_at
                        .is_some_and(|d| d <= chrono::Utc::now() + chrono::Duration::days(14))
            })
            .map(|t| {
                json!({
                    "title": t.title,
                    "asset": t.asset_name,
                    "next_due_at": t.next_due_at,
                })
            })
            .collect();

        json_tool_result(&json!({
            "window_hours": hours,
            "doorbell_rings": doorbell_rings,
            "smart_detections": detections,
            "recent_highlights": highlights,
            "bookmarks": bookmarks.into_iter().take(10).collect::<Vec<_>>(),
            "offline_devices": offline,
            "maintenance_due_within_14d": due_tasks,
        }))
    }

    #[tool(
        description = "List, create, or delete saved camera timeline bookmarks / incident notes (Delivery, Package, Contractor, Animal, Visitor, Security)."
    )]
    async fn manage_camera_bookmarks(
        &self,
        Parameters(args): Parameters<CameraBookmarkArgs>,
    ) -> Result<CallToolResult, McpError> {
        let action = args
            .action
            .as_deref()
            .unwrap_or("list")
            .trim()
            .to_ascii_lowercase();
        match action.as_str() {
            "list" => {
                let rid = match args.resource_id.as_deref() {
                    Some(raw) if !raw.trim().is_empty() => Some(
                        raw.parse::<ResourceId>()
                            .map_err(|_| McpError::invalid_params("invalid resource_id", None))?,
                    ),
                    _ => None,
                };
                let items = self
                    .app
                    .store()
                    .list_camera_bookmarks(rid, 50)
                    .await
                    .map_err(|e| McpError::internal_error(e.to_string(), None))?;
                json_tool_result(&items)
            }
            "create" => {
                let rid: ResourceId = args
                    .resource_id
                    .as_deref()
                    .ok_or_else(|| McpError::invalid_params("resource_id is required", None))?
                    .parse()
                    .map_err(|_| McpError::invalid_params("invalid resource_id UUID", None))?;
                let ts = args
                    .timestamp_ms
                    .ok_or_else(|| McpError::invalid_params("timestamp_ms is required", None))?;
                let title = args
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| McpError::invalid_params("title is required", None))?;
                let created = self
                    .app
                    .store()
                    .create_camera_bookmark(NewCameraBookmarkRecord {
                        resource_id: rid,
                        timestamp_ms: ts,
                        clip_start_ms: (ts - 10_000).max(0),
                        clip_end_ms: ts + 20_000,
                        tag: args.tag.unwrap_or_else(|| "note".into()),
                        title: title.to_string(),
                        note: args.note.unwrap_or_default(),
                        event_id: None,
                        created_by: self.actor.label.clone(),
                    })
                    .await
                    .map_err(|e| McpError::internal_error(e.to_string(), None))?;
                json_tool_result(&created)
            }
            "delete" => {
                let bid = args
                    .bookmark_id
                    .ok_or_else(|| McpError::invalid_params("bookmark_id is required", None))?;
                let ok = self
                    .app
                    .store()
                    .delete_camera_bookmark(bid)
                    .await
                    .map_err(|e| McpError::internal_error(e.to_string(), None))?;
                json_tool_result(&json!({ "deleted": ok }))
            }
            _ => Err(McpError::invalid_params(
                "action must be 'list', 'create', or 'delete'",
                None,
            )),
        }
    }

    #[tool(
        description = "Dry-run safety preview for any Sentinel command: classifies its safety tier (read_only, comfort, security_critical), checks actor permissions, and lists every resource or room member it will touch without making changes."
    )]
    async fn preview_command_safety(
        &self,
        Parameters(args): Parameters<PreviewCommandSafetyArgs>,
    ) -> Result<CallToolResult, McpError> {
        let cmd = args.command_name.trim();
        let (tier, required_scope, requires_confirmation) = match cmd {
            "integration.sync" | "discovery.scan" => ("read_only", "observe", false),
            "switch.set_state"
            | "light.set_brightness"
            | "light.set_color"
            | "light.set_color_temp"
            | "scene.activate"
            | "climate.set_target"
            | "climate.set_target_temperature"
            | "climate.set_mode"
            | "climate.set_comfort_mode"
            | "climate.resume_schedule"
            | "fan.set_speed"
            | "dehumidifier.set_humidity"
            | "camera.set_lcd_message" => ("comfort", "control", false),
            _ => ("security_critical", "admin", true),
        };
        let allowed = match required_scope {
            "observe" => true,
            "control" => {
                self.actor.has_scope(PermissionScope::Control)
                    || self.actor.has_scope(PermissionScope::Admin)
            }
            _ => self.actor.has_scope(PermissionScope::Admin),
        };
        let mut affected = Vec::new();
        let mut warnings = Vec::new();
        if let Some(raw_id) = args.resource_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let rid: ResourceId = raw_id
                .parse()
                .map_err(|_| McpError::invalid_params("invalid resource_id UUID", None))?;
            let resources = self
                .app
                .list_resources(&self.actor)
                .await
                .map_err(domain_to_mcp)?;
            if let Some(target) = resources.iter().find(|r| r.id == rid) {
                let reachable = target.health != ResourceHealth::Unreachable
                    && target.state.get("reachable").and_then(Value::as_bool) != Some(false);
                if !reachable {
                    warnings.push(format!("'{}' is currently unreachable.", target.name));
                }
                affected.push(json!({
                    "id": target.id,
                    "name": target.name,
                    "kind": target.kind,
                    "reachable": reachable,
                }));
                if let Some(ext_ids) = target
                    .metadata
                    .get("member_light_external_ids")
                    .and_then(Value::as_array)
                {
                    let exts: Vec<&str> = ext_ids.iter().filter_map(Value::as_str).collect();
                    for m in resources
                        .iter()
                        .filter(|r| exts.contains(&r.external_id.as_str()))
                    {
                        affected.push(json!({
                            "id": m.id,
                            "name": m.name,
                            "kind": m.kind,
                            "via_group": target.name,
                        }));
                    }
                }
            } else {
                warnings.push(format!("Resource '{rid}' not found."));
            }
        }
        if !allowed {
            warnings.push(format!("Actor lacks required '{required_scope}' scope."));
        }
        json_tool_result(&json!({
            "command_name": cmd,
            "safety_tier": tier,
            "required_scope": required_scope,
            "requires_confirmation": requires_confirmation,
            "allowed_for_actor": allowed,
            "input": args.input.unwrap_or_else(|| json!({})),
            "affected_resources": affected,
            "warnings": warnings,
        }))
    }

    #[tool(
        name = "telemetry_summary",
        description = "Get live Prometheus observability telemetry snapshot: host CPU/RAM/disk/load/network, UniFi gateway WAN throughput & latency, Wi-Fi AP clients/utilization/retries, switch PoE draw, NUT UPS battery/runtime/voltage/load, and Prometheus scraper target health."
    )]
    async fn telemetry_summary(&self) -> Result<CallToolResult, McpError> {
        let res = self
            .app
            .telemetry_summary_json(&self.actor)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&res)
    }

    #[tool(
        name = "runbook_list",
        description = "List all live Markdown infrastructure runbook pages grouped by category and sorted by order (with README/home pinned first)."
    )]
    async fn runbook_list(&self) -> Result<CallToolResult, McpError> {
        let res = self
            .app
            .runbook_list_pages(&self.actor, None, None)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&res)
    }

    #[tool(
        name = "runbook_search",
        description = "Search across infrastructure runbook titles, tags, summaries, and full Markdown content."
    )]
    async fn runbook_search(
        &self,
        Parameters(args): Parameters<RunbookSearchArgs>,
    ) -> Result<CallToolResult, McpError> {
        let res = self
            .app
            .runbook_list_pages(&self.actor, Some(&args.query), args.category.as_deref())
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&res)
    }

    #[tool(
        name = "runbook_read",
        description = "Read a specific infrastructure runbook page by slug or filename, returning parsed YAML frontmatter, headings, and full Markdown content."
    )]
    async fn runbook_read(
        &self,
        Parameters(args): Parameters<RunbookReadArgs>,
    ) -> Result<CallToolResult, McpError> {
        let page = self
            .app
            .runbook_get_page(&self.actor, &args.slug)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&page)
    }

    #[tool(
        name = "runbook_upsert",
        description = "Create or update a Markdown infrastructure runbook page atomically on the NAS, automatically stamping updated: YYYY-MM-DD in YAML frontmatter."
    )]
    async fn runbook_upsert(
        &self,
        Parameters(args): Parameters<RunbookUpsertArgs>,
    ) -> Result<CallToolResult, McpError> {
        let req = UpsertRunbookPageRequest {
            slug: args.slug.clone(),
            filename: args.filename,
            title: args.title,
            category: args.category,
            order: args.order,
            summary: args.summary,
            tags: args.tags,
            body: args.body,
            raw_markdown: args.markdown,
        };
        let page = self
            .app
            .runbook_upsert_page(&self.actor, args.slug.as_deref(), req)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&page)
    }

    #[tool(
        name = "runbook_upload_asset",
        description = "Upload an image, diagram, or PDF (.png, .jpg, .jpeg, .webp, .svg, .pdf) as base64 into the runbook _assets directory and return its /api/runbook/assets/<filename> URL and Markdown embed syntax."
    )]
    async fn runbook_upload_asset(
        &self,
        Parameters(args): Parameters<RunbookUploadAssetArgs>,
    ) -> Result<CallToolResult, McpError> {
        let raw_b64 = args
            .content_base64
            .trim()
            .split_once(";base64,")
            .map_or(args.content_base64.trim(), |(_, rest)| rest);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64)
            .map_err(|e| McpError::invalid_params(format!("invalid base64 payload: {e}"), None))?;
        let uploaded = self
            .app
            .runbook_upload_asset(
                &self.actor,
                &args.filename,
                bytes,
                args.mime_type.as_deref(),
            )
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&uploaded)
    }

    #[tool(
        name = "runbook_delete",
        description = "Delete an infrastructure runbook page by slug. Refuses to delete home/README.md unless force=true."
    )]
    async fn runbook_delete(
        &self,
        Parameters(args): Parameters<RunbookDeleteArgs>,
    ) -> Result<CallToolResult, McpError> {
        let filename = self
            .app
            .runbook_delete_page(&self.actor, &args.slug, args.force)
            .await
            .map_err(domain_to_mcp)?;
        json_tool_result(&json!({
            "deleted": true,
            "slug": args.slug,
            "filename": filename,
        }))
    }
}

#[tool_handler]
impl ServerHandler for SentinelMcpServer {
    fn get_info(&self) -> ServerConfig {
        let mut cfg = ServerConfig::default();
        cfg.capabilities = ServerCapabilities::builder()
            .enable_tools()
            .enable_resources()
            .build();
        cfg.instructions = Some(
            "Sentinel household control plane MCP server. Discover resources and commands first; respect permission scopes and confirmation tokens for privileged operations."
                .into(),
        );
        cfg
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        let items = vec![
            McpResource::new("sentinel://health", "Platform Health")
                .with_description("Current database, runtime, and integration health summary.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://resources", "Household Resources")
                .with_description("All discovered resources with capabilities, trust states, and Apple Home status.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://commands", "Command Registry")
                .with_description("All available Sentinel commands with schemas and permission scopes.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://runtime", "Runtime Introspection")
                .with_description("Live Tokio tasks, WebSocket connections, queues, and command latency percentiles.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://workspaces", "Personal Workspaces")
                .with_description("Configured personal workspaces, sections, widgets, and per-workspace theme overrides.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://apps", "Launcher Applications & Bookmarks")
                .with_description("Registered applications, bookmarks, groups, icons, and opt-in health statuses.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://feeds", "RSS & Atom Subscriptions")
                .with_description("Subscribed RSS/Atom feeds with unread counts and sync status.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://house", "House Equipment Registry")
                .with_description("House overview across Electrical, HVAC, Water, Septic, and Network systems with open questions and storage root status.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://house/assets", "House Equipment Assets")
                .with_description("Full list of all documented House equipment assets with provenance and statuses.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://house/circuits", "House Electrical Circuits")
                .with_description("All electrical panel circuits preserving verbatim labels, two-pole positions, and breaker ratings.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://house/documents", "House Manuals & References")
                .with_description("All archived PDF manuals and external reference links with revision and applicability metadata.")
                .with_mime_type("application/json"),
            McpResource::new("sentinel://runbook", "Infrastructure Runbook Index")
                .with_description("Live Markdown infrastructure runbook pages grouped by category and sorted by order.")
                .with_mime_type("application/json"),
        ];
        Ok(ListResourcesResult {
            resources: items,
            ..Default::default()
        })
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        let data = match request.uri.as_str() {
            "sentinel://health" => serde_json::to_string_pretty(
                &self
                    .app
                    .system_diagnostics(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://resources" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_resources(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://commands" => {
                serde_json::to_string_pretty(&self.app.list_command_descriptors())
            }
            "sentinel://runtime" => serde_json::to_string_pretty(
                &self
                    .app
                    .runtime_introspection(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://workspaces" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_workspaces(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://apps" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_launcher_apps(&self.actor, false)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://feeds" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_feeds(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://house" => serde_json::to_string_pretty(
                &self
                    .app
                    .get_house_overview(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://house/assets" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_house_assets(&self.actor, None, None)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://house/circuits" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_house_circuits(&self.actor, None)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://house/documents" => serde_json::to_string_pretty(
                &self
                    .app
                    .list_house_documents(&self.actor)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            "sentinel://runbook" => serde_json::to_string_pretty(
                &self
                    .app
                    .runbook_list_pages(&self.actor, None, None)
                    .await
                    .map_err(domain_to_mcp)?,
            ),
            other => {
                return Err(McpError::resource_not_found(
                    format!("unknown resource URI: {other}"),
                    None,
                ));
            }
        }
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;

        Ok(ReadResourceResponse::Complete(ReadResourceResult::new(
            vec![ResourceContents::text(data, request.uri)],
        )))
    }
}

/// Runs Sentinel's MCP server over local stdio using an explicitly authenticated scoped actor.
pub async fn run_stdio_server(app: AppService, actor: ActorContext) -> anyhow::Result<()> {
    let server = SentinelMcpServer::new(app, actor);
    let service = server.serve(stdio()).await?;
    let _ = service.waiting().await?;
    Ok(())
}

/// Builds an authenticated Axum Streamable HTTP MCP handler (`rmcp::transport::streamable_http_server`).
/// Every HTTP request MUST carry `Authorization: Bearer snt_tok_...` and executes under that token's exact scopes.
pub fn build_streamable_http_handler(app: AppService) -> axum::Router {
    use axum::body::Body;
    use axum::http::{Request, Response, StatusCode};
    use axum::routing::any;
    use rmcp::transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    };
    use sentinel_core::TransportKind;
    use tower::ServiceExt;

    let session_manager = Arc::new(LocalSessionManager::default());

    axum::Router::new().route(
        "/mcp",
        any(move |req: Request<Body>| {
            let app = app.clone();
            let sm = session_manager.clone();
            async move {
                let auth_header = req
                    .headers()
                    .get(http::header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.strip_prefix("Bearer "));

                let Some(raw_tok) = auth_header else {
                    return Response::builder()
                        .status(StatusCode::UNAUTHORIZED)
                        .header(http::header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            r#"{"error":"Missing Bearer agent token for MCP Streamable HTTP"}"#,
                        ))
                        .unwrap_or_else(|_| Response::new(Body::empty()));
                };

                let actor = match app
                    .authenticate_bearer(raw_tok, TransportKind::McpHttp)
                    .await
                {
                    Ok(a) => a,
                    Err(_) => {
                        return Response::builder()
                            .status(StatusCode::UNAUTHORIZED)
                            .header(http::header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                r#"{"error":"Invalid or revoked MCP agent token"}"#,
                            ))
                            .unwrap_or_else(|_| Response::new(Body::empty()));
                    }
                };

                let mut cfg = StreamableHttpServerConfig::default();
                let mut allowed_hosts = vec![
                    "localhost".to_string(),
                    "127.0.0.1".to_string(),
                    "[::1]".to_string(),
                ];
                for env_key in ["SENTINEL_MCP_ALLOWED_HOSTS", "SENTINEL_MEMORY_ALLOWED_HOSTS"] {
                    if let Ok(raw) = std::env::var(env_key) {
                        for item in raw.split(',') {
                            let clean = item.trim();
                            if !clean.is_empty()
                                && !allowed_hosts.iter().any(|h| h.eq_ignore_ascii_case(clean))
                            {
                                allowed_hosts.push(clean.to_string());
                            }
                        }
                    }
                }
                if let Ok(subject) = std::env::var("SENTINEL_VAPID_SUBJECT") {
                    let stripped = subject
                        .trim()
                        .trim_start_matches("https://")
                        .trim_start_matches("http://")
                        .split('/')
                        .next()
                        .unwrap_or("")
                        .trim();
                    if !stripped.is_empty()
                        && !allowed_hosts.iter().any(|h| h.eq_ignore_ascii_case(stripped))
                    {
                        allowed_hosts.push(stripped.to_string());
                    }
                }
                cfg.allowed_hosts = allowed_hosts;
                cfg.json_response = true;

                let service = StreamableHttpService::new(
                    move || Ok(SentinelMcpServer::new(app.clone(), actor.clone())),
                    sm,
                    cfg,
                );
                match service.oneshot(req).await {
                    Ok(resp) => resp.map(Body::new),
                    Err(e) => Response::builder()
                        .status(StatusCode::INTERNAL_SERVER_ERROR)
                        .body(Body::from(format!("MCP error: {e}")))
                        .unwrap_or_else(|_| Response::new(Body::empty())),
                }
            }
        }),
    )
}

fn json_tool_result<T: serde::Serialize>(value: &T) -> Result<CallToolResult, McpError> {
    let text = serde_json::to_string_pretty(value)
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;
    Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
}

fn domain_to_mcp(err: DomainError) -> McpError {
    match err {
        DomainError::Validation(m) | DomainError::CapabilityMissing(m) => {
            McpError::invalid_params(m, None)
        }
        DomainError::NotFound(m) => McpError::resource_not_found(m, None),
        DomainError::Unauthorized(m) | DomainError::Forbidden(m) => {
            McpError::invalid_request(format!("authorization denied: {m}"), None)
        }
        other => McpError::internal_error(other.to_string(), None),
    }
}
