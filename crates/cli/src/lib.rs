pub mod client;
pub mod skill;

use std::path::PathBuf;

use anyhow::{Context, bail};
use clap::{Parser, Subcommand, ValueEnum};
use reqwest::Method;
use serde_json::{Value, json};

pub use client::{
    CliProfile, SentinelClient, cli_profile_path, delete_cli_profile, load_cli_profile,
    save_cli_profile,
};
pub use reqwest::Method as HttpMethod;
pub use skill::{SENTINEL_SKILL_MD, SkillTarget, install_skill};

#[derive(Debug, Parser)]
#[command(
    name = "sentinel",
    version,
    about = "Sentinel — Self-hosted household control plane, smart-home CLI, and MCP hub",
    long_about = "Operate a local or remote Sentinel household hub from the terminal or AI agents.\n\nSet connection defaults once with `sentinel auth login --url http://<host>:8443 --token <TOKEN>`, or pass SENTINEL_URL / SENTINEL_TOKEN."
)]
pub struct Cli {
    /// Path to Sentinel TOML configuration file (for local daemon/admin commands).
    #[arg(long, env = "SENTINEL_CONFIG", global = true)]
    pub config: Option<PathBuf>,

    /// Data directory for SQLite database, master key, backups, and drop-in skins.
    #[arg(long, env = "SENTINEL_DATA_DIR", global = true)]
    pub data_dir: Option<PathBuf>,

    /// Remote Sentinel server URL (overrides SENTINEL_URL and saved CLI profile).
    #[arg(long, global = true)]
    pub url: Option<String>,

    /// Scoped Sentinel bearer API token (overrides SENTINEL_TOKEN and saved CLI profile).
    #[arg(long, global = true)]
    pub token: Option<String>,

    /// Output compact single-line JSON (ideal for scripts and AI agents).
    #[arg(long, global = true)]
    pub compact: bool,

    #[command(subcommand)]
    pub command: CliCommand,
}

#[derive(Debug, Subcommand)]
pub enum CliCommand {
    /// Run the Sentinel daemon (HTTP API, embedded dashboard, HomeKit bridge, runtime supervisor, MCP HTTP).
    Serve {
        /// Override full HTTP bind address (e.g. 0.0.0.0:8443 or 127.0.0.1:9000).
        #[arg(long, env = "SENTINEL_BIND")]
        bind: Option<String>,
        /// Override just the HTTP/UI port while keeping the configured bind host (e.g. --port 9000).
        #[arg(short = 'p', long, env = "SENTINEL_PORT")]
        port: Option<u16>,
        /// Optional dedicated isolated Guest Portal port (serves ONLY /guest and /api/v1/guest/*; ideal for UniFi Guest VLANs).
        #[arg(long, env = "SENTINEL_GUEST_PORT")]
        guest_port: Option<u16>,
        /// Seed deterministic mock household spaces, infrastructure, and devices for local development.
        #[arg(long)]
        dev_seed: bool,
        /// Optional initial dev admin password (used only with --dev-seed when no admin exists).
        #[arg(long, default_value = "sentinel-dev")]
        dev_admin_password: String,
        /// Boot in strictly sandboxed public Demo Mode seeded with Alder Ridge House (`SENTINEL_DEMO_MODE=1`).
        #[arg(
            long,
            env = "SENTINEL_DEMO_MODE",
            default_value_t = false,
            value_parser = clap::builder::BoolishValueParser::new()
        )]
        demo_mode: bool,
        /// Optional path to `alder_ridge_demo.stwin` directory when running in Demo Mode.
        #[arg(long, env = "SENTINEL_DEMO_STWIN_DIR")]
        demo_stwin_dir: Option<PathBuf>,
    },
    /// Generate a clean Sentinel TOML configuration file (great for scripted & AI-agent setups).
    Init {
        /// Output path for the generated config.toml (use '-' to print to stdout).
        #[arg(short = 'o', long, default_value = "sentinel.toml")]
        output: PathBuf,
        /// Bind host IP (use 0.0.0.0 for LAN/Docker, or 127.0.0.1 for local-only / reverse proxy).
        #[arg(long, env = "SENTINEL_BIND_HOST", default_value = "0.0.0.0")]
        bind_host: String,
        /// HTTP & dashboard port.
        #[arg(short = 'p', long, env = "SENTINEL_PORT", default_value_t = 8443)]
        port: u16,
        /// HomeKit HAP-IP bridge port.
        #[arg(long, env = "SENTINEL_HOMEKIT_PORT", default_value_t = 51827)]
        homekit_port: u16,
        /// HomeKit bridge display name shown in Apple Home.
        #[arg(
            long,
            env = "SENTINEL_HOMEKIT_BRIDGE_NAME",
            default_value = "Sentinel Bridge"
        )]
        homekit_bridge_name: String,
        /// Disable the built-in Apple HomeKit bridge.
        #[arg(long)]
        disable_homekit: bool,
        /// Overwrite existing config file if present.
        #[arg(long)]
        force: bool,
    },
    /// Authenticate and manage saved CLI connection profiles (~/.config/sentinel/cli.toml).
    Auth {
        #[command(subcommand)]
        action: AuthSubcommand,
    },
    /// Check Sentinel server health, readiness, and auth/setup status.
    Status,
    /// Install or print the official Sentinel Agent Skill (`SKILL.md`) for Claude, Codex, Cursor, Antigravity, etc.
    Skill {
        #[command(subcommand)]
        action: SkillSubcommand,
    },
    /// Inspect and manage smart-home resources (devices, cameras, lights, thermostats, sensors).
    Resources {
        #[command(subcommand)]
        action: ResourcesSubcommand,
    },
    /// List and organize household rooms and spaces.
    Spaces {
        #[command(subcommand)]
        action: SpacesSubcommand,
    },
    /// List, discover, sync, and toggle smart-home integrations (Hue, Ecobee, UniFi, Appliances).
    Integrations {
        #[command(subcommand)]
        action: IntegrationsSubcommand,
    },
    /// Discover and execute any canonical Sentinel command by name.
    Commands {
        #[command(subcommand)]
        action: CommandsSubcommand,
    },
    /// Control smart lights, dimmers, color temperature, colors, and scenes.
    Lights {
        #[command(subcommand)]
        action: LightsSubcommand,
    },
    /// Inspect and control thermostats (target temperature, HVAC mode, comfort presets, resume schedule).
    Climate {
        #[command(subcommand)]
        action: ClimateSubcommand,
    },
    /// Control security cameras, doorbells, snapshots, OLED LCD messages, TTS announcements, IR, HDR, and privacy.
    Cameras {
        #[command(subcommand)]
        action: CamerasSubcommand,
    },
    /// Inspect and control smart appliances (air purifiers, dehumidifiers, washers, etc.).
    Appliances {
        #[command(subcommand)]
        action: AppliancesSubcommand,
    },
    /// Inspect UniFi network gateways and manage Guest Wi-Fi SSIDs/passphrases.
    Network {
        #[command(subcommand)]
        action: NetworkSubcommand,
    },
    /// Inspect, dry-run, and manage household automations.
    Automations {
        #[command(subcommand)]
        action: AutomationsSubcommand,
    },
    /// View recent household events and audit logs.
    Events {
        #[command(subcommand)]
        action: EventsSubcommand,
    },
    /// View recent security & command audit records.
    Audit {
        /// Maximum number of audit entries to return.
        #[arg(long, default_value_t = 25)]
        limit: usize,
    },
    /// Query the House Operations Registry (panels, circuits, equipment, manuals) or run local imports.
    House {
        #[command(subcommand)]
        action: HouseSubcommand,
    },
    /// Manage Winamp-style full-layout community skins.
    Skins {
        #[command(subcommand)]
        action: SkinsSubcommand,
    },
    /// Inspect live Sentinel runtime tasks, latency, queues, and connections.
    Runtime,
    /// Make an authenticated raw HTTP request to any Sentinel `/api/v1/...` endpoint (like `gh api`).
    Api {
        /// HTTP method: GET, POST, PUT, PATCH, DELETE.
        method: String,
        /// API path (e.g. /api/v1/security/posture or /api/v1/homekit/status).
        path: String,
        /// Optional JSON request body string.
        #[arg(long)]
        body: Option<String>,
    },
    /// Run Sentinel's Model Context Protocol server.
    Mcp {
        #[command(subcommand)]
        transport: McpSubcommand,
    },
    /// Export the canonical OpenAPI 3.1 contract JSON.
    Openapi {
        /// Output file path (prints to stdout when omitted).
        #[arg(long)]
        output: Option<PathBuf>,
    },
    /// Validate Sentinel configuration without starting services.
    Config {
        #[command(subcommand)]
        action: ConfigSubcommand,
    },
    /// Manage live SQLite backups and restoration.
    Backup {
        #[command(subcommand)]
        action: BackupSubcommand,
    },
    /// Manage revocable scoped API / MCP agent tokens (locally against DB or remotely via API).
    Tokens {
        #[command(subcommand)]
        action: TokensSubcommand,
    },
    /// Seed or manage the self-contained Alder Ridge House public demo sandbox.
    Demo {
        #[command(subcommand)]
        action: DemoSubcommand,
    },
}

#[derive(Debug, Subcommand)]
pub enum DemoSubcommand {
    /// Seed Alder Ridge House (`.stwin` v1.2.0 digital twin, 21 simulated smart-home devices, 32-circuit SPAN panel, maintenance tasks & automations) into the configured data directory.
    Seed {
        /// Optional path to `alder_ridge_demo.stwin` bundle directory.
        #[arg(long, env = "SENTINEL_DEMO_STWIN_DIR")]
        stwin_dir: Option<PathBuf>,
    },
}

// ── Auth & Skill Subcommands ─────────────────────────────────────────────────

#[derive(Debug, Subcommand)]
pub enum AuthSubcommand {
    /// Save a Sentinel server URL and scoped bearer token into ~/.config/sentinel/cli.toml.
    Login {
        /// Sentinel base URL (e.g. http://192.168.1.20:8443 or https://home.ts.net).
        #[arg(long)]
        url: String,
        /// Scoped Sentinel bearer token (`snt_tok_...`).
        #[arg(long)]
        token: String,
    },
    /// Show the currently active CLI target URL, profile path, and verify connectivity.
    Status,
    /// Remove the saved CLI connection profile.
    Logout,
}

#[derive(Debug, Subcommand)]
pub enum SkillSubcommand {
    /// Install Sentinel's official `SKILL.md` so AI coding agents can immediately operate Sentinel via CLI.
    Install {
        /// Which agent skill directories to install into.
        #[arg(long, value_enum, default_value_t = SkillTarget::Auto)]
        target: SkillTarget,
        /// Optional custom skills root directory (installs to <dir>/sentinel/SKILL.md).
        #[arg(long)]
        dir: Option<PathBuf>,
    },
    /// Print the embedded `SKILL.md` contents to stdout.
    Print,
}

// ── Resources, Spaces & Integrations ─────────────────────────────────────────

#[derive(Debug, Subcommand)]
pub enum ResourcesSubcommand {
    /// List discovered household resources with optional filters.
    List {
        /// Filter by resource kind (e.g. light, thermostat, camera, doorbell, floodlight, outlet, appliance).
        #[arg(long)]
        kind: Option<String>,
        /// Filter by case-insensitive substring in resource name or external ID.
        #[arg(long)]
        search: Option<String>,
    },
    /// Fetch full details and live state for a resource (by UUID or name).
    Get {
        /// Resource UUID or case-insensitive display name.
        resource: String,
    },
    /// Update a resource's trust state (trusted, restricted, quarantined).
    Trust {
        /// Resource UUID or display name.
        resource: String,
        /// Trust state: trusted | restricted | quarantined.
        state: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum SpacesSubcommand {
    /// List all household rooms and spaces.
    List,
    /// Create a new household room/space.
    Create {
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "room")]
        kind: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum IntegrationsSubcommand {
    /// List configured smart-home integrations.
    List,
    /// List all supported integration provider descriptors and capabilities.
    Descriptors,
    /// Trigger an immediate LAN mDNS/SSDP discovery scan for local hubs and devices.
    Discover,
    /// Reconcile / sync an integration instance immediately by UUID.
    Sync { integration_id: String },
    /// Enable or disable an integration instance by UUID.
    Toggle {
        integration_id: String,
        #[arg(long)]
        enabled: bool,
    },
}

// ── Canonical Commands & Domain Shortcuts ────────────────────────────────────

#[derive(Debug, Subcommand)]
pub enum CommandsSubcommand {
    /// List all canonical commands, required scopes, and JSON input schemas.
    List,
    /// List recent command executions.
    Executions {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Execute any canonical command against an optional target resource (UUID or name).
    Run {
        command_name: String,
        /// Resource UUID or case-insensitive display name.
        #[arg(long)]
        resource: Option<String>,
        /// JSON object input matching the command's input_schema.
        #[arg(long, default_value = "{}")]
        input: String,
        /// Optional confirmation token returned by a previous privileged command call.
        #[arg(long)]
        confirm_token: Option<String>,
        /// Automatically confirm privileged two-phase commands when explicitly authorized.
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
pub enum LightsSubcommand {
    /// List all lights, floodlights, and switchable outlets.
    List,
    /// Turn a light or switch on (and optionally set brightness 0-100).
    On {
        resource: String,
        #[arg(long)]
        brightness: Option<u8>,
    },
    /// Turn a light or switch off.
    Off { resource: String },
    /// Set brightness percentage (0-100) on a dimmable light.
    Brightness { resource: String, brightness: u8 },
    /// Set color temperature in Kelvin (2000-6500K) and optional brightness.
    ColorTemp {
        resource: String,
        kelvin: u16,
        #[arg(long)]
        brightness: Option<u8>,
    },
    /// Set hue (0-360) and saturation (0-100) on a color light.
    Color {
        resource: String,
        #[arg(long)]
        hue: f64,
        #[arg(long)]
        saturation: f64,
        #[arg(long)]
        brightness: Option<u8>,
    },
    /// Activate a lighting scene by ID on a room/zone controller.
    Scene { resource: String, scene_id: String },
}

#[derive(Debug, Subcommand)]
pub enum ClimateSubcommand {
    /// List all thermostats and climate sensors with live temperatures and setpoints.
    List,
    /// Set HVAC mode (off, heat, cool, auto).
    Mode { resource: String, mode: String },
    /// Set target temperature (°F or °C) or heat/cool band setpoints.
    Set {
        resource: String,
        #[arg(long)]
        temp_f: Option<f64>,
        #[arg(long)]
        temp_c: Option<f64>,
        #[arg(long)]
        heat_f: Option<f64>,
        #[arg(long)]
        cool_f: Option<f64>,
        #[arg(long)]
        mode: Option<String>,
    },
    /// Switch an Ecobee thermostat's native comfort preset (home, sleep, away).
    Comfort { resource: String, preset: String },
    /// Clear manual hold on a thermostat and resume its active schedule.
    Resume { resource: String },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum OnOff {
    On,
    Off,
}

#[derive(Debug, Subcommand)]
pub enum CamerasSubcommand {
    /// List all cameras and doorbells with live status.
    List,
    /// Download a live JPEG snapshot from a camera or doorbell to a local file.
    Snapshot {
        resource: String,
        /// Destination file path for the JPEG snapshot.
        #[arg(short = 'o', long)]
        out: PathBuf,
    },
    /// Display a custom or preset message on a doorbell OLED LCD screen.
    Lcd {
        resource: String,
        /// Custom text message (up to 30 characters).
        #[arg(long)]
        text: Option<String>,
        /// Preset message type: CUSTOM_MESSAGE, LEAVE_PACKAGE_AT_DOOR, DO_NOT_DISTURB, WELCOME, RESET.
        #[arg(long)]
        preset: Option<String>,
        /// Optional auto-reset duration in minutes (0 = persistent).
        #[arg(long, default_value_t = 0)]
        duration_minutes: u32,
    },
    /// Play a spoken TTS announcement through a camera or doorbell speaker.
    Speak {
        resource: String,
        text: String,
        #[arg(long)]
        volume: Option<u8>,
        #[arg(long)]
        voice: Option<String>,
    },
    /// Set night vision infrared mode (auto, on, off, autoFilterOnly).
    Ir { resource: String, mode: String },
    /// Set HDR mode (auto, normal, off).
    Hdr { resource: String, mode: String },
    /// Toggle the physical status LED on a camera (on or off).
    Led {
        resource: String,
        #[arg(value_enum)]
        state: OnOff,
    },
    /// Set camera or doorbell speaker volume (0-100).
    Volume { resource: String, volume: u8 },
    /// Toggle camera privacy masking (privileged; pass --yes to auto-confirm).
    Privacy {
        resource: String,
        #[arg(value_enum)]
        state: OnOff,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
pub enum AppliancesSubcommand {
    /// List all smart appliances (air purifiers, dehumidifiers, washers, etc.).
    List,
    /// Send a control action to a smart appliance (start, stop, pause, power_on, power_off, set_percentage, set_humidity, set_mode, set_preset_mode).
    Control {
        resource: String,
        action: String,
        #[arg(long)]
        mode: Option<String>,
        #[arg(long)]
        program: Option<String>,
        #[arg(long)]
        percentage: Option<f64>,
        #[arg(long)]
        humidity: Option<f64>,
    },
}

#[derive(Debug, Subcommand)]
pub enum NetworkSubcommand {
    /// List UniFi gateways, switches, APs, and network resources.
    List,
    /// Live-fetch UniFi Wi-Fi networks & Guest Wi-Fi info.
    GuestWifi { resource: String },
    /// Enable or disable a UniFi Wi-Fi SSID (e.g. Guest Wi-Fi).
    ToggleWlan {
        resource: String,
        #[arg(long)]
        wlan_id: String,
        #[arg(long)]
        enabled: bool,
    },
    /// Update a UniFi Wi-Fi SSID passphrase (8-63 characters).
    SetPassphrase {
        resource: String,
        #[arg(long)]
        wlan_id: String,
        #[arg(long)]
        passphrase: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum AutomationsSubcommand {
    /// List configured household automations.
    List,
    /// List recent automation execution runs.
    Runs {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Dry-run an automation definition by ID.
    DryRun { automation_id: String },
    /// Delete an automation by ID.
    Delete { automation_id: String },
}

#[derive(Debug, Subcommand)]
pub enum EventsSubcommand {
    /// List recent canonical household events.
    List {
        #[arg(long, default_value_t = 25)]
        limit: usize,
    },
}

#[derive(Debug, Subcommand)]
pub enum SkinsSubcommand {
    /// List installed custom & disk drop-in layout skins.
    List,
    /// Install a `.sentinel-skin.json` from a local file path or `https://` URL.
    Install { file_or_url: String },
    /// Uninstall an installed community skin by ID.
    Delete { id: String },
}

// ── Existing Local / Admin Subcommands ───────────────────────────────────────

#[derive(Debug, Subcommand)]
pub enum McpSubcommand {
    /// Run MCP server over local stdio (requires a valid scoped revocable agent token).
    Stdio {
        #[arg(long, env = "SENTINEL_AGENT_TOKEN")]
        token: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum ConfigSubcommand {
    /// Parse and validate configuration paths and security defaults.
    Validate,
}

#[derive(Debug, Subcommand)]
pub enum BackupSubcommand {
    /// Create a consistent online SQLite backup using VACUUM INTO.
    Create {
        #[arg(long)]
        output: PathBuf,
    },
    /// Restore a SQLite backup file while Sentinel is stopped.
    Restore {
        #[arg(long)]
        input: PathBuf,
    },
}

#[derive(Debug, Subcommand)]
pub enum TokensSubcommand {
    /// Mint a new revocable scoped agent or CLI token (local SQLite by default, or pass --remote).
    Create {
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "cli")]
        agent_type: String,
        /// Comma-separated scopes: observe,control,security,admin
        #[arg(long, default_value = "observe")]
        scopes: String,
        /// Create the token via the remote HTTP API instead of opening local SQLite.
        #[arg(long)]
        remote: bool,
    },
    /// List active API / agent tokens on a running Sentinel server.
    List,
    /// Revoke an API / agent token by ID on a running Sentinel server.
    Revoke { token_id: String },
}

#[derive(Debug, Subcommand)]
pub enum HouseSubcommand {
    /// Query House Operations Registry overview via the running Sentinel API.
    Overview,
    /// List House equipment assets via the running Sentinel API.
    Assets {
        /// Optional system filter: electrical, hvac, water, septic, network.
        #[arg(long)]
        system: Option<String>,
    },
    /// List electrical panel circuits via the running Sentinel API.
    Circuits,
    /// List indexed equipment manuals and documents via the running Sentinel API.
    Documents,
    /// Search across House assets, circuits, questions, and indexed PDF manual pages.
    Search { query: String },
    /// Import a Sentinel House ZIP bundle or JSON inventory file locally into SQLite.
    Import {
        /// Path to `.zip` bundle or `.json` inventory file.
        #[arg(long)]
        path: PathBuf,
        /// Stage only (preview without committing to the live House registry).
        #[arg(long)]
        stage_only: bool,
    },
    /// Re-scan the configured NAS photo folder against existing House photo references.
    RescanNas,
}

// ── Remote Command Execution Dispatcher ──────────────────────────────────────

pub async fn run_auth_command(
    action: AuthSubcommand,
    url_opt: Option<&str>,
    token_opt: Option<&str>,
    compact: bool,
) -> anyhow::Result<()> {
    match action {
        AuthSubcommand::Login { url, token } => {
            let client = SentinelClient::resolve(Some(&url), Some(&token), compact)?;
            // Verify connectivity & token validity before saving
            let health = client.get_public("/api/v1/health").await?;
            let _ = client
                .request_json(Method::GET, "/api/v1/commands", None)
                .await
                .context("token verification failed against /api/v1/commands")?;
            let path = save_cli_profile(&url, &token)?;
            client.print_json(&json!({
                "authenticated": true,
                "url": client.base_url(),
                "profile_path": path.display().to_string(),
                "server_version": health.get("version"),
            }))?;
        }
        AuthSubcommand::Status => {
            let client = SentinelClient::resolve(url_opt, token_opt, compact)?;
            let profile_path = cli_profile_path()
                .map(|p| p.display().to_string())
                .unwrap_or_default();
            let health = client.get_public("/api/v1/health").await.ok();
            let token_valid = if client.has_token() {
                client
                    .request_json(Method::GET, "/api/v1/commands", None)
                    .await
                    .is_ok()
            } else {
                false
            };
            client.print_json(&json!({
                "url": client.base_url(),
                "profile_path": profile_path,
                "has_token": client.has_token(),
                "reachable": health.is_some(),
                "token_valid": token_valid,
                "health": health,
            }))?;
        }
        AuthSubcommand::Logout => {
            let removed = delete_cli_profile()?;
            let out = json!({ "logged_out": removed });
            if compact {
                println!("{}", serde_json::to_string(&out)?);
            } else {
                println!("{}", serde_json::to_string_pretty(&out)?);
            }
        }
    }
    Ok(())
}

pub async fn run_status(client: &SentinelClient) -> anyhow::Result<()> {
    let health = client.get_public("/api/v1/health").await?;
    let ready = client.get_public("/api/v1/ready").await.ok();
    let auth = client.get_public("/api/v1/auth/status").await.ok();
    client.print_json(&json!({
        "url": client.base_url(),
        "health": health,
        "ready": ready,
        "auth": auth,
    }))
}

pub async fn run_resources(
    client: &SentinelClient,
    action: ResourcesSubcommand,
) -> anyhow::Result<()> {
    match action {
        ResourcesSubcommand::List { kind, search } => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let filtered = filter_resources(val, kind.as_deref(), search.as_deref());
            client.print_json(&filtered)
        }
        ResourcesSubcommand::Get { resource } => {
            let id = client.resolve_resource_id(&resource).await?;
            let val = client
                .request_json(Method::GET, &format!("/api/v1/resources/{id}"), None)
                .await?;
            client.print_json(&val)
        }
        ResourcesSubcommand::Trust { resource, state } => {
            let id = client.resolve_resource_id(&resource).await?;
            let val = client
                .request_json(
                    Method::POST,
                    &format!("/api/v1/resources/{id}/trust"),
                    Some(json!({ "trust_state": state })),
                )
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_spaces(client: &SentinelClient, action: SpacesSubcommand) -> anyhow::Result<()> {
    match action {
        SpacesSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/spaces", None)
                .await?;
            client.print_json(&val)
        }
        SpacesSubcommand::Create { name, kind } => {
            let val = client
                .request_json(
                    Method::POST,
                    "/api/v1/spaces",
                    Some(json!({ "name": name, "kind": kind })),
                )
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_integrations(
    client: &SentinelClient,
    action: IntegrationsSubcommand,
) -> anyhow::Result<()> {
    match action {
        IntegrationsSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/integrations", None)
                .await?;
            client.print_json(&val)
        }
        IntegrationsSubcommand::Descriptors => {
            let val = client
                .request_json(Method::GET, "/api/v1/integrations/descriptors", None)
                .await?;
            client.print_json(&val)
        }
        IntegrationsSubcommand::Discover => {
            let val = client
                .request_json(Method::POST, "/api/v1/discovery/scan", Some(json!({})))
                .await?;
            client.print_json(&val)
        }
        IntegrationsSubcommand::Sync { integration_id } => {
            let val = client
                .execute_command(
                    "integration.sync",
                    None,
                    json!({ "integration_id": integration_id }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&val)
        }
        IntegrationsSubcommand::Toggle {
            integration_id,
            enabled,
        } => {
            let val = client
                .request_json(
                    Method::POST,
                    &format!("/api/v1/integrations/{integration_id}/toggle"),
                    Some(json!({ "enabled": enabled })),
                )
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_commands(
    client: &SentinelClient,
    action: CommandsSubcommand,
) -> anyhow::Result<()> {
    match action {
        CommandsSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/commands", None)
                .await?;
            client.print_json(&val)
        }
        CommandsSubcommand::Executions { limit } => {
            let val = client
                .request_json(
                    Method::GET,
                    &format!("/api/v1/commands/executions?limit={limit}"),
                    None,
                )
                .await?;
            client.print_json(&val)
        }
        CommandsSubcommand::Run {
            command_name,
            resource,
            input,
            confirm_token,
            yes,
        } => {
            let input_val: Value =
                serde_json::from_str(&input).context("invalid JSON for --input")?;
            let val = client
                .execute_command(
                    &command_name,
                    resource.as_deref(),
                    input_val,
                    confirm_token.as_deref(),
                    yes,
                )
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_lights(client: &SentinelClient, action: LightsSubcommand) -> anyhow::Result<()> {
    match action {
        LightsSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let list = filter_by_kinds(val, &["light", "floodlight", "switch", "outlet"]);
            client.print_json(&list)
        }
        LightsSubcommand::On {
            resource,
            brightness,
        } => {
            let res = if let Some(pct) = brightness {
                client
                    .execute_command(
                        "light.set_brightness",
                        Some(&resource),
                        json!({ "brightness": pct.min(100) }),
                        None,
                        false,
                    )
                    .await?
            } else {
                client
                    .execute_command(
                        "switch.set_state",
                        Some(&resource),
                        json!({ "on": true }),
                        None,
                        false,
                    )
                    .await?
            };
            client.print_json(&res)
        }
        LightsSubcommand::Off { resource } => {
            let res = client
                .execute_command(
                    "switch.set_state",
                    Some(&resource),
                    json!({ "on": false }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        LightsSubcommand::Brightness {
            resource,
            brightness,
        } => {
            let res = client
                .execute_command(
                    "light.set_brightness",
                    Some(&resource),
                    json!({ "brightness": brightness.min(100) }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        LightsSubcommand::ColorTemp {
            resource,
            kelvin,
            brightness,
        } => {
            let mut input = json!({ "color_temp_k": kelvin.clamp(2000, 6500) });
            if let Some(b) = brightness {
                input["brightness"] = json!(b.min(100));
            }
            let res = client
                .execute_command("light.set_color_temp", Some(&resource), input, None, false)
                .await?;
            client.print_json(&res)
        }
        LightsSubcommand::Color {
            resource,
            hue,
            saturation,
            brightness,
        } => {
            let mut input = json!({ "hue": hue, "saturation": saturation });
            if let Some(b) = brightness {
                input["brightness"] = json!(b.min(100));
            }
            let res = client
                .execute_command("light.set_color", Some(&resource), input, None, false)
                .await?;
            client.print_json(&res)
        }
        LightsSubcommand::Scene { resource, scene_id } => {
            let res = client
                .execute_command(
                    "scene.activate",
                    Some(&resource),
                    json!({ "scene_id": scene_id }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
    }
}

pub async fn run_climate(client: &SentinelClient, action: ClimateSubcommand) -> anyhow::Result<()> {
    match action {
        ClimateSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let list = filter_by_kinds(val, &["thermostat", "climate", "sensor"]);
            client.print_json(&list)
        }
        ClimateSubcommand::Mode { resource, mode } => {
            let res = client
                .execute_command(
                    "climate.set_mode",
                    Some(&resource),
                    json!({ "mode": mode }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        ClimateSubcommand::Set {
            resource,
            temp_f,
            temp_c,
            heat_f,
            cool_f,
            mode,
        } => {
            let mut obj = serde_json::Map::new();
            if let Some(v) = temp_f {
                obj.insert("target_temp_f".into(), json!(v));
            }
            if let Some(v) = temp_c {
                obj.insert("target_temp_c".into(), json!(v));
            }
            if let Some(v) = heat_f {
                obj.insert("heat_setpoint_f".into(), json!(v));
            }
            if let Some(v) = cool_f {
                obj.insert("cool_setpoint_f".into(), json!(v));
            }
            if let Some(m) = mode {
                obj.insert("mode".into(), json!(m));
            }
            if obj.is_empty() {
                bail!("provide at least one of --temp-f, --temp-c, --heat-f, --cool-f, or --mode");
            }
            let res = client
                .execute_command(
                    "climate.set_target_temperature",
                    Some(&resource),
                    Value::Object(obj),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        ClimateSubcommand::Comfort { resource, preset } => {
            let res = client
                .execute_command(
                    "climate.set_comfort_mode",
                    Some(&resource),
                    json!({ "comfort_mode": preset }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        ClimateSubcommand::Resume { resource } => {
            let res = client
                .execute_command(
                    "climate.resume_schedule",
                    Some(&resource),
                    json!({}),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
    }
}

pub async fn run_cameras(client: &SentinelClient, action: CamerasSubcommand) -> anyhow::Result<()> {
    match action {
        CamerasSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let list = filter_by_kinds(val, &["camera", "doorbell", "floodlight", "chime"]);
            client.print_json(&list)
        }
        CamerasSubcommand::Snapshot { resource, out } => {
            let id = client.resolve_resource_id(&resource).await?;
            let (content_type, bytes) = client
                .get_bytes(&format!("/api/v1/resources/{id}/snapshot"))
                .await?;
            if let Some(parent) = out.parent()
                && !parent.as_os_str().is_empty()
            {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&out, &bytes)?;
            client.print_json(&json!({
                "resource_id": id,
                "path": out.display().to_string(),
                "bytes": bytes.len(),
                "content_type": content_type,
            }))
        }
        CamerasSubcommand::Lcd {
            resource,
            text,
            preset,
            duration_minutes,
        } => {
            let mut obj = serde_json::Map::new();
            let msg_type = preset.unwrap_or_else(|| {
                if text.is_some() {
                    "CUSTOM_MESSAGE".to_string()
                } else {
                    "RESET".to_string()
                }
            });
            obj.insert("message_type".into(), json!(msg_type));
            if let Some(t) = text {
                obj.insert("text".into(), json!(t));
            }
            if duration_minutes > 0 {
                obj.insert("duration_minutes".into(), json!(duration_minutes));
            }
            let res = client
                .execute_command(
                    "camera.set_lcd_message",
                    Some(&resource),
                    Value::Object(obj),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Speak {
            resource,
            text,
            volume,
            voice,
        } => {
            let mut obj = serde_json::Map::new();
            obj.insert("text".into(), json!(text));
            if let Some(v) = volume {
                obj.insert("volume".into(), json!(v.min(100)));
            }
            if let Some(vc) = voice {
                obj.insert("voice".into(), json!(vc));
            }
            let res = client
                .execute_command(
                    "camera.speak",
                    Some(&resource),
                    Value::Object(obj),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Ir { resource, mode } => {
            let res = client
                .execute_command(
                    "camera.set_ir_mode",
                    Some(&resource),
                    json!({ "mode": mode }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Hdr { resource, mode } => {
            let res = client
                .execute_command(
                    "camera.set_hdr",
                    Some(&resource),
                    json!({ "mode": mode }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Led { resource, state } => {
            let enabled = matches!(state, OnOff::On);
            let res = client
                .execute_command(
                    "camera.set_status_led",
                    Some(&resource),
                    json!({ "enabled": enabled }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Volume { resource, volume } => {
            let res = client
                .execute_command(
                    "camera.set_speaker_volume",
                    Some(&resource),
                    json!({ "volume": volume.min(100) }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        CamerasSubcommand::Privacy {
            resource,
            state,
            yes,
        } => {
            let enabled = matches!(state, OnOff::On);
            let res = client
                .execute_command(
                    "camera.set_privacy",
                    Some(&resource),
                    json!({ "enabled": enabled }),
                    None,
                    yes,
                )
                .await?;
            client.print_json(&res)
        }
    }
}

pub async fn run_appliances(
    client: &SentinelClient,
    action: AppliancesSubcommand,
) -> anyhow::Result<()> {
    match action {
        AppliancesSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let list = filter_by_kinds(val, &["appliance", "air_purifier", "dehumidifier"]);
            client.print_json(&list)
        }
        AppliancesSubcommand::Control {
            resource,
            action,
            mode,
            program,
            percentage,
            humidity,
        } => {
            let mut obj = serde_json::Map::new();
            obj.insert("action".into(), json!(action));
            if let Some(m) = mode {
                obj.insert("mode".into(), json!(m));
            }
            if let Some(p) = program {
                obj.insert("program".into(), json!(p));
            }
            if let Some(pct) = percentage {
                obj.insert("percentage".into(), json!(pct));
            }
            if let Some(h) = humidity {
                obj.insert("humidity".into(), json!(h));
            }
            let res = client
                .execute_command(
                    "appliance.control",
                    Some(&resource),
                    Value::Object(obj),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
    }
}

pub async fn run_network(client: &SentinelClient, action: NetworkSubcommand) -> anyhow::Result<()> {
    match action {
        NetworkSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/resources", None)
                .await?;
            let list = filter_by_kinds(
                val,
                &["network_device", "gateway", "router", "access_point"],
            );
            client.print_json(&list)
        }
        NetworkSubcommand::GuestWifi { resource } => {
            let res = client
                .execute_command(
                    "network.get_guest_wifi",
                    Some(&resource),
                    json!({}),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        NetworkSubcommand::ToggleWlan {
            resource,
            wlan_id,
            enabled,
        } => {
            let res = client
                .execute_command(
                    "network.set_wlan_enabled",
                    Some(&resource),
                    json!({ "wlan_id": wlan_id, "enabled": enabled }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
        NetworkSubcommand::SetPassphrase {
            resource,
            wlan_id,
            passphrase,
        } => {
            let res = client
                .execute_command(
                    "network.set_wlan_passphrase",
                    Some(&resource),
                    json!({ "wlan_id": wlan_id, "passphrase": passphrase }),
                    None,
                    false,
                )
                .await?;
            client.print_json(&res)
        }
    }
}

pub async fn run_automations(
    client: &SentinelClient,
    action: AutomationsSubcommand,
) -> anyhow::Result<()> {
    match action {
        AutomationsSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/automations", None)
                .await?;
            client.print_json(&val)
        }
        AutomationsSubcommand::Runs { limit } => {
            let val = client
                .request_json(
                    Method::GET,
                    &format!("/api/v1/automations/runs?limit={limit}"),
                    None,
                )
                .await?;
            client.print_json(&val)
        }
        AutomationsSubcommand::DryRun { automation_id } => {
            let val = client
                .request_json(
                    Method::POST,
                    "/api/v1/automations/dry-run",
                    Some(json!({ "automation_id": automation_id })),
                )
                .await?;
            client.print_json(&val)
        }
        AutomationsSubcommand::Delete { automation_id } => {
            let val = client
                .request_json(
                    Method::DELETE,
                    &format!("/api/v1/automations/{automation_id}"),
                    None,
                )
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_events(client: &SentinelClient, action: EventsSubcommand) -> anyhow::Result<()> {
    match action {
        EventsSubcommand::List { limit } => {
            let val = client
                .request_json(Method::GET, &format!("/api/v1/events?limit={limit}"), None)
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_audit(client: &SentinelClient, limit: usize) -> anyhow::Result<()> {
    let val = client
        .request_json(Method::GET, &format!("/api/v1/audit?limit={limit}"), None)
        .await?;
    client.print_json(&val)
}

pub async fn run_skins(client: &SentinelClient, action: SkinsSubcommand) -> anyhow::Result<()> {
    match action {
        SkinsSubcommand::List => {
            let val = client
                .request_json(Method::GET, "/api/v1/skins", None)
                .await?;
            client.print_json(&val)
        }
        SkinsSubcommand::Install { file_or_url } => {
            if file_or_url.starts_with("https://") {
                let fetched = client
                    .request_json(
                        Method::POST,
                        "/api/v1/skins/import-url",
                        Some(json!({ "url": file_or_url })),
                    )
                    .await?;
                if fetched.get("kind").and_then(Value::as_str) == Some("skin")
                    && let Some(skin) = fetched.get("skin").cloned()
                {
                    let saved = client
                        .request_json(Method::POST, "/api/v1/skins", Some(skin))
                        .await?;
                    return client.print_json(&saved);
                }
                if let Some(skins) = fetched.get("skins").and_then(Value::as_array) {
                    let mut installed = Vec::new();
                    for skin in skins {
                        let saved = client
                            .request_json(Method::POST, "/api/v1/skins", Some(skin.clone()))
                            .await?;
                        installed.push(saved);
                    }
                    return client.print_json(&json!({ "installed": installed }));
                }
                client.print_json(&fetched)
            } else {
                let raw = std::fs::read_to_string(&file_or_url)
                    .with_context(|| format!("failed to read skin file '{file_or_url}'"))?;
                let parsed: Value = serde_json::from_str(&raw)?;
                let saved = client
                    .request_json(Method::POST, "/api/v1/skins", Some(parsed))
                    .await?;
                client.print_json(&saved)
            }
        }
        SkinsSubcommand::Delete { id } => {
            let val = client
                .request_json(Method::DELETE, &format!("/api/v1/skins/{id}"), None)
                .await?;
            client.print_json(&val)
        }
    }
}

pub async fn run_raw_api(
    client: &SentinelClient,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> anyhow::Result<()> {
    let parsed_method = Method::from_bytes(method.trim().to_uppercase().as_bytes())
        .context("invalid HTTP method")?;
    let payload = match body {
        Some(raw) => Some(serde_json::from_str::<Value>(raw).context("invalid JSON for --body")?),
        None => None,
    };
    let val = client.request_json(parsed_method, path, payload).await?;
    client.print_json(&val)
}

pub async fn run_remote_runtime_status(client: &SentinelClient) -> anyhow::Result<()> {
    let val = client
        .request_json(Method::GET, "/api/v1/runtime/introspection", None)
        .await?;
    client.print_json(&val)
}

fn filter_resources(val: Value, kind: Option<&str>, search: Option<&str>) -> Value {
    let Some(arr) = val.as_array() else {
        return val;
    };
    let kind_lc = kind.map(str::to_lowercase);
    let search_lc = search.map(str::to_lowercase);
    let out: Vec<Value> = arr
        .iter()
        .filter(|r| {
            let kind_ok = kind_lc.as_ref().is_none_or(|k| {
                r.get("kind")
                    .and_then(Value::as_str)
                    .is_some_and(|rk| rk.to_lowercase().contains(k))
            });
            let search_ok = search_lc.as_ref().is_none_or(|q| {
                let name_hit = r
                    .get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.to_lowercase().contains(q));
                let ext_hit = r
                    .get("external_id")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.to_lowercase().contains(q));
                name_hit || ext_hit
            });
            kind_ok && search_ok
        })
        .cloned()
        .collect();
    Value::Array(out)
}

fn filter_by_kinds(val: Value, kinds: &[&str]) -> Value {
    let Some(arr) = val.as_array() else {
        return val;
    };
    let out: Vec<Value> = arr
        .iter()
        .filter(|r| {
            r.get("kind").and_then(Value::as_str).is_some_and(|rk| {
                let lc = rk.to_lowercase();
                kinds.iter().any(|k| lc.contains(k))
            })
        })
        .cloned()
        .collect();
    Value::Array(out)
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn clap_parses_domain_and_skill_commands() {
        let cli = Cli::try_parse_from([
            "sentinel",
            "--compact",
            "lights",
            "on",
            "Kitchen Island",
            "--brightness",
            "75",
        ])
        .expect("parse lights on");
        assert!(cli.compact);
        assert!(matches!(cli.command, CliCommand::Lights { .. }));

        let skill_cli = Cli::try_parse_from(["sentinel", "skill", "install", "--target", "all"])
            .expect("parse skill install");
        assert!(matches!(skill_cli.command, CliCommand::Skill { .. }));

        let api_cli =
            Cli::try_parse_from(["sentinel", "api", "GET", "/api/v1/health"]).expect("parse api");
        assert!(matches!(api_cli.command, CliCommand::Api { .. }));

        assert!(SENTINEL_SKILL_MD.contains("name: sentinel"));
    }
}
