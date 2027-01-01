use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use clap::Parser;
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

use sentinel_api::{ApiState, build_guest_only_router, build_router_with_guest_info, openapi_spec};
use sentinel_application::{AppService, HouseStorageConfig, resolve_demo_cameras_dir};
use sentinel_cli::{
    BackupSubcommand, Cli, CliCommand, ConfigSubcommand, DemoSubcommand, HouseSubcommand,
    HttpMethod, McpSubcommand, SENTINEL_SKILL_MD, SentinelClient, SkillSubcommand,
    TokensSubcommand, install_skill, run_appliances, run_audit, run_auth_command, run_automations,
    run_cameras, run_climate, run_commands, run_events, run_integrations, run_lights, run_network,
    run_raw_api, run_remote_runtime_status, run_resources, run_skins, run_spaces, run_status,
};
use sentinel_core::{ActorContext, PermissionScope, TransportKind};
use sentinel_homekit::HomeKitBridge;
use sentinel_integration_protect::UniFiProtectProvider;
use sentinel_integrations::{
    AlderRidgeDemoProvider, BlueairProvider, BoschHomeConnectProvider, EcobeeProvider,
    EvVehicleProvider, FrigidaireProvider, GoveeProvider, HatchRestProvider, HomeAssistantProvider,
    IntegrationRegistry, LgThinQProvider, LifxProvider, LocksGarageProvider, MatterProvider,
    MediaHubProvider, MockHouseholdProvider, MqttBridgeProvider, PhilipsHueProvider,
    RtspCamerasProvider, SmartOutletsProvider, TuyaSmartLifeProvider, UniFiNetworkProvider,
    WeatherProvider,
};
use sentinel_runtime::{RuntimeConfig, RuntimeSupervisor};
use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SentinelConfig {
    server: ServerSection,
    storage: StorageSection,
    security: SecuritySection,
    homekit: HomeKitSection,
    mcp: McpSection,
    house: HouseSection,
    guest: GuestSection,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct GuestSection {
    /// Optional dedicated port for the isolated Guest Portal (e.g. 8080). Unset disables the extra listener.
    port: Option<u16>,
    /// Bind host for the isolated Guest Portal listener (defaults to 0.0.0.0 when `port` is set).
    bind_host: String,
}

impl Default for GuestSection {
    fn default() -> Self {
        Self {
            port: None,
            bind_host: "0.0.0.0".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct ServerSection {
    bind_addr: String,
    /// Optional explicit port override in config.toml (when set, replaces the port in `bind_addr`).
    port: Option<u16>,
    data_dir: PathBuf,
    /// Directory storing live Markdown infrastructure runbook pages (defaults to `/mnt/nas/runbook`).
    runbook_dir: Option<PathBuf>,
    log_format: String,
    log_level: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct StorageSection {
    database_path: Option<PathBuf>,
    max_pool_size: u32,
    busy_timeout_ms: u64,
    event_retention_days: i64,
    audit_retention_days: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct SecuritySection {
    master_key_file: Option<PathBuf>,
    session_ttl_hours: i64,
    max_concurrent_requests: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct HomeKitSection {
    enabled: bool,
    bridge_name: String,
    port: u16,
    mdns_enabled: bool,
    ffmpeg_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct McpSection {
    streamable_http_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct HouseSection {
    /// Explicitly configured read-only directory path where NAS equipment photos are mounted.
    /// Leave unset when no NAS photo mount is configured; Sentinel never guesses or auto-mounts shares.
    nas_photo_root: Option<PathBuf>,
    /// Sentinel-managed writable directory for uploaded manuals, photos, and extracted bundle files.
    managed_files_dir: Option<PathBuf>,
    /// Cache directory for derived image thumbnails and extracted text caches.
    cache_dir: Option<PathBuf>,
    /// Maximum upload size in bytes for House attachments and ZIP bundles (default 150 MiB).
    max_upload_bytes: usize,
    /// Maximum file entries allowed inside an uploaded ZIP bundle (default 512).
    max_zip_entries: usize,
    /// Maximum total uncompressed size allowed for an uploaded ZIP bundle (default 256 MiB).
    max_zip_uncompressed_bytes: u64,
}

impl Default for ServerSection {
    fn default() -> Self {
        Self {
            bind_addr: "127.0.0.1:8443".into(),
            port: None,
            data_dir: PathBuf::from("./data"),
            runbook_dir: None,
            log_format: "human".into(),
            log_level: "info".into(),
        }
    }
}

impl Default for StorageSection {
    fn default() -> Self {
        Self {
            database_path: None,
            max_pool_size: 8,
            busy_timeout_ms: 5000,
            event_retention_days: 30,
            audit_retention_days: 180,
        }
    }
}

impl Default for SecuritySection {
    fn default() -> Self {
        Self {
            master_key_file: None,
            session_ttl_hours: 720,
            max_concurrent_requests: 128,
        }
    }
}

impl Default for HomeKitSection {
    fn default() -> Self {
        Self {
            enabled: true,
            bridge_name: "Sentinel Bridge".into(),
            port: 51827,
            mdns_enabled: true,
            ffmpeg_path: "ffmpeg".into(),
        }
    }
}

impl Default for McpSection {
    fn default() -> Self {
        Self {
            streamable_http_enabled: true,
        }
    }
}

impl Default for HouseSection {
    fn default() -> Self {
        Self {
            nas_photo_root: None,
            managed_files_dir: None,
            cache_dir: None,
            max_upload_bytes: 150 * 1024 * 1024,
            max_zip_entries: 512,
            max_zip_uncompressed_bytes: 256 * 1024 * 1024,
        }
    }
}

impl SentinelConfig {
    fn load(config_path: Option<&Path>, data_dir_override: Option<&Path>) -> anyhow::Result<Self> {
        let mut cfg = if let Some(path) = config_path {
            let content = std::fs::read_to_string(path)
                .with_context(|| format!("failed to read config {}", path.display()))?;
            toml::from_str::<Self>(&content)
                .with_context(|| format!("failed to parse TOML config {}", path.display()))?
        } else {
            Self::default()
        };
        cfg.apply_env_overrides();
        if let Some(dir) = data_dir_override {
            cfg.server.data_dir = dir.to_path_buf();
        }
        Ok(cfg)
    }

    /// Applies standard `SENTINEL_*` environment overrides so Docker, systemd,
    /// and headless deployments never need to hand-edit a TOML file.
    fn apply_env_overrides(&mut self) {
        if let Some(port) = self.server.port {
            self.set_bind_port(port);
        }
        if let Some(v) =
            env_non_empty("SENTINEL_BIND_ADDR").or_else(|| env_non_empty("SENTINEL_BIND"))
        {
            self.server.bind_addr = v;
        } else if let Some(host) = env_non_empty("SENTINEL_BIND_HOST") {
            let current_port = self.effective_port();
            self.server.bind_addr = format_host_port(&host, current_port);
        }
        if let Some(port) = env_parse::<u16>("SENTINEL_PORT") {
            self.set_bind_port(port);
        }
        if let Some(v) = env_non_empty("SENTINEL_DATA_DIR") {
            self.server.data_dir = PathBuf::from(v);
        }
        if let Some(v) = env_non_empty("SENTINEL_RUNBOOK_DIR") {
            self.server.runbook_dir = Some(PathBuf::from(v));
        }
        if let Some(v) = env_non_empty("SENTINEL_LOG_FORMAT") {
            self.server.log_format = v;
        }
        if let Some(v) = env_non_empty("SENTINEL_LOG_LEVEL") {
            self.server.log_level = v;
        }
        if let Some(v) = env_parse::<i64>("SENTINEL_SESSION_TTL_HOURS") {
            self.security.session_ttl_hours = v.max(1);
        }
        if let Some(v) = env_parse::<bool>("SENTINEL_HOMEKIT_ENABLED") {
            self.homekit.enabled = v;
        }
        if let Some(v) = env_non_empty("SENTINEL_HOMEKIT_BRIDGE_NAME") {
            self.homekit.bridge_name = v;
        }
        if let Some(v) = env_parse::<u16>("SENTINEL_HOMEKIT_PORT") {
            self.homekit.port = v;
        }
        if let Some(v) = env_parse::<bool>("SENTINEL_HOMEKIT_MDNS_ENABLED") {
            self.homekit.mdns_enabled = v;
        }
        if let Some(v) = env_non_empty("SENTINEL_FFMPEG_PATH") {
            self.homekit.ffmpeg_path = v;
        }
        if let Some(v) = env_parse::<bool>("SENTINEL_MCP_HTTP_ENABLED") {
            self.mcp.streamable_http_enabled = v;
        }
        if let Some(v) = env_non_empty("SENTINEL_DATABASE_PATH") {
            self.storage.database_path = Some(PathBuf::from(v));
        }
        if let Some(v) = env_non_empty("SENTINEL_MASTER_KEY_FILE") {
            self.security.master_key_file = Some(PathBuf::from(v));
        }
        if let Some(v) = env_parse::<u16>("SENTINEL_GUEST_PORT") {
            self.guest.port = Some(v);
        }
        if let Some(v) = env_non_empty("SENTINEL_GUEST_BIND_HOST") {
            self.guest.bind_host = v;
        }
    }

    fn effective_port(&self) -> u16 {
        self.server
            .bind_addr
            .parse::<SocketAddr>()
            .map(|a| a.port())
            .or_else(|_| {
                self.server
                    .bind_addr
                    .rsplit_once(':')
                    .and_then(|(_, p)| p.parse::<u16>().ok())
                    .ok_or(())
            })
            .unwrap_or(8443)
    }

    fn set_bind_port(&mut self, port: u16) {
        self.server.port = Some(port);
        if let Ok(mut sock) = self.server.bind_addr.parse::<SocketAddr>() {
            sock.set_port(port);
            self.server.bind_addr = sock.to_string();
        } else if let Some((host, _)) = self.server.bind_addr.rsplit_once(':') {
            self.server.bind_addr = format_host_port(host, port);
        } else {
            self.server.bind_addr = format_host_port(&self.server.bind_addr, port);
        }
    }

    fn db_path(&self) -> PathBuf {
        self.storage
            .database_path
            .clone()
            .unwrap_or_else(|| self.server.data_dir.join("sentinel.sqlite"))
    }

    fn key_path(&self) -> PathBuf {
        self.security
            .master_key_file
            .clone()
            .unwrap_or_else(|| self.server.data_dir.join("master.key"))
    }

    fn backup_dir(&self) -> PathBuf {
        self.server.data_dir.join("backups")
    }

    fn house_storage_config(&self) -> HouseStorageConfig {
        let managed_files_dir = self
            .house
            .managed_files_dir
            .clone()
            .unwrap_or_else(|| self.server.data_dir.join("house-files"));
        let cache_dir = self
            .house
            .cache_dir
            .clone()
            .unwrap_or_else(|| self.server.data_dir.join("house-cache"));
        let nas_photo_root = self.house.nas_photo_root.clone().or_else(|| {
            std::env::var("SENTINEL_HOUSE_NAS_PHOTO_ROOT")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from)
        });
        HouseStorageConfig {
            nas_photo_root,
            managed_files_dir,
            cache_dir,
            max_upload_bytes: self.house.max_upload_bytes,
            max_zip_entries: self.house.max_zip_entries,
            max_zip_uncompressed_bytes: self.house.max_zip_uncompressed_bytes,
        }
    }
}

fn format_host_port(host: &str, port: u16) -> String {
    let trimmed = host.trim().trim_start_matches('[').trim_end_matches(']');
    if trimmed.contains(':') {
        format!("[{trimmed}]:{port}")
    } else {
        format!("{trimmed}:{port}")
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn env_parse<T: std::str::FromStr>(key: &str) -> Option<T> {
    env_non_empty(key)?.parse::<T>().ok()
}

fn init_tracing(log_format: &str, log_level: &str, to_stderr: bool) {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(log_level));
    if log_format.eq_ignore_ascii_case("json") {
        let builder = tracing_subscriber::fmt().with_env_filter(filter).json();
        if to_stderr {
            let _ = builder.with_writer(std::io::stderr).try_init();
        } else {
            let _ = builder.try_init();
        }
    } else {
        let builder = tracing_subscriber::fmt().with_env_filter(filter);
        if to_stderr {
            let _ = builder.with_writer(std::io::stderr).try_init();
        } else {
            let _ = builder.try_init();
        }
    }
}

fn compose_app(cfg: &SentinelConfig) -> anyhow::Result<AppService> {
    std::fs::create_dir_all(&cfg.server.data_dir)?;
    let master_key = if let Ok(env_key) = std::env::var("SENTINEL_MASTER_KEY") {
        MasterKey::from_encoded(&env_key)?
    } else {
        MasterKey::load_or_create(&cfg.key_path())?
    };

    let db = Database::open(&DatabaseConfig {
        path: cfg.db_path(),
        max_pool_size: cfg.storage.max_pool_size,
        busy_timeout_ms: cfg.storage.busy_timeout_ms,
    })?;
    let store = Store::new(db, SecretBox::new(master_key));

    // Compile-time provider registration at composition root
    let mut registry = IntegrationRegistry::new();
    registry.register(Arc::new(UniFiProtectProvider::new()));
    registry.register(Arc::new(RtspCamerasProvider::new()));
    registry.register(Arc::new(UniFiNetworkProvider::new()));
    registry.register(Arc::new(EcobeeProvider::new()));
    registry.register(Arc::new(PhilipsHueProvider::new()));
    registry.register(Arc::new(LifxProvider::new()));
    registry.register(Arc::new(GoveeProvider::new()));
    registry.register(Arc::new(MatterProvider::new()));
    registry.register(Arc::new(SmartOutletsProvider::new()));
    registry.register(Arc::new(TuyaSmartLifeProvider::new()));
    registry.register(Arc::new(HomeAssistantProvider::new()));
    registry.register(Arc::new(BlueairProvider::new()));
    registry.register(Arc::new(FrigidaireProvider::new()));
    registry.register(Arc::new(HatchRestProvider::new()));
    registry.register(Arc::new(BoschHomeConnectProvider::new()));
    registry.register(Arc::new(LgThinQProvider::new()));
    registry.register(Arc::new(MqttBridgeProvider::new()));
    registry.register(Arc::new(WeatherProvider::new()));
    registry.register(Arc::new(MediaHubProvider::new()));
    registry.register(Arc::new(LocksGarageProvider::new()));
    registry.register(Arc::new(EvVehicleProvider::new()));
    registry.register(Arc::new(MockHouseholdProvider::new()));
    registry.register(Arc::new(AlderRidgeDemoProvider::new(
        resolve_demo_cameras_dir(None),
    )));

    let homekit = HomeKitBridge::new(
        store.clone(),
        cfg.homekit.mdns_enabled,
        cfg.homekit.ffmpeg_path.clone(),
    );

    let mut app = AppService::new(
        store,
        Arc::new(registry),
        homekit,
        cfg.security.session_ttl_hours,
    )
    .with_house_storage(cfg.house_storage_config());
    if let Some(runbook_dir) = &cfg.server.runbook_dir {
        app = app.with_runbook_dir(runbook_dir.clone());
    }
    Ok(app)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let mut cfg = SentinelConfig::load(cli.config.as_deref(), cli.data_dir.as_deref())?;

    match cli.command {
        CliCommand::Openapi { output } => {
            let json = serde_json::to_string_pretty(&openapi_spec())?;
            if let Some(path) = output {
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(&path, format!("{json}\n"))?;
                eprintln!("Wrote OpenAPI 3.1 contract to {}", path.display());
            } else {
                println!("{json}");
            }
        }
        CliCommand::Config {
            action: ConfigSubcommand::Validate,
        } => {
            let _: SocketAddr = cfg
                .server
                .bind_addr
                .parse()
                .context("invalid server.bind_addr")?;
            println!(
                "Configuration valid. bind_addr={}, db_path={}, homekit_port={}",
                cfg.server.bind_addr,
                cfg.db_path().display(),
                cfg.homekit.port
            );
        }
        CliCommand::Backup { action } => {
            init_tracing(&cfg.server.log_format, &cfg.server.log_level, true);
            match action {
                BackupSubcommand::Create { output } => {
                    let app = compose_app(&cfg)?;
                    let (dest, bytes) = app
                        .create_backup(&ActorContext::system("cli-backup"), output)
                        .await?;
                    println!(
                        "Created consistent SQLite backup: {} ({bytes} bytes)",
                        dest.display()
                    );
                    println!(
                        "Reminder: back up master key separately ({})",
                        cfg.key_path().display()
                    );
                }
                BackupSubcommand::Restore { input } => {
                    if !input.exists() {
                        anyhow::bail!("backup file not found: {}", input.display());
                    }
                    let db_path = cfg.db_path();
                    if let Some(parent) = db_path.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::copy(&input, &db_path)?;
                    // Verify restored DB opens and passes migrations cleanly
                    let _ = Database::open(&DatabaseConfig::file(&db_path))?;
                    println!(
                        "Restored SQLite database from {} to {}",
                        input.display(),
                        db_path.display()
                    );
                }
            }
        }
        CliCommand::Tokens { action } => match action {
            TokensSubcommand::Create {
                name,
                agent_type,
                scopes,
                remote,
            } => {
                let parsed_scopes = parse_scopes(&scopes)?;
                if remote {
                    let client = SentinelClient::resolve(
                        cli.url.as_deref(),
                        cli.token.as_deref(),
                        cli.compact,
                    )?;
                    let scope_strings: Vec<&str> = scopes
                        .split(',')
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect();
                    let val = client
                        .request_json(
                            HttpMethod::POST,
                            "/api/v1/tokens",
                            Some(serde_json::json!({
                                "name": name,
                                "agent_type": agent_type,
                                "scopes": scope_strings,
                            })),
                        )
                        .await?;
                    client.print_json(&val)?;
                } else {
                    let app = compose_app(&cfg)?;
                    let created = app
                        .create_access_token(
                            &ActorContext::system("cli-token-mint"),
                            name,
                            agent_type,
                            parsed_scopes,
                            None,
                        )
                        .await?;
                    if cli.compact {
                        println!("{}", serde_json::to_string(&created)?);
                    } else {
                        println!("{}", serde_json::to_string_pretty(&created)?);
                    }
                }
            }
            TokensSubcommand::List => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let val = client
                    .request_json(HttpMethod::GET, "/api/v1/tokens", None)
                    .await?;
                client.print_json(&val)?;
            }
            TokensSubcommand::Revoke { token_id } => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let val = client
                    .request_json(
                        HttpMethod::DELETE,
                        &format!("/api/v1/tokens/{token_id}"),
                        None,
                    )
                    .await?;
                client.print_json(&val)?;
            }
        },
        CliCommand::Mcp {
            transport: McpSubcommand::Stdio { token },
        } => {
            // Stdio MCP MUST log to stderr only so stdout remains clean JSON-RPC
            init_tracing(&cfg.server.log_format, &cfg.server.log_level, true);
            let app = compose_app(&cfg)?;
            let actor = app
                .authenticate_bearer(&token, TransportKind::McpStdio)
                .await
                .context("MCP stdio authentication failed; mint a scoped token with `sentinel tokens create`")?;
            sentinel_mcp::run_stdio_server(app, actor).await?;
        }
        CliCommand::Auth { action } => {
            run_auth_command(
                action,
                cli.url.as_deref(),
                cli.token.as_deref(),
                cli.compact,
            )
            .await?;
        }
        CliCommand::Status => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_status(&client).await?;
        }
        CliCommand::Skill { action } => match action {
            SkillSubcommand::Install { target, dir } => {
                let res = install_skill(target, dir.as_deref())?;
                if cli.compact {
                    println!("{}", serde_json::to_string(&res)?);
                } else {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                }
            }
            SkillSubcommand::Print => {
                print!("{SENTINEL_SKILL_MD}");
            }
        },
        CliCommand::Resources { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_resources(&client, action).await?;
        }
        CliCommand::Spaces { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_spaces(&client, action).await?;
        }
        CliCommand::Integrations { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_integrations(&client, action).await?;
        }
        CliCommand::Commands { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_commands(&client, action).await?;
        }
        CliCommand::Lights { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_lights(&client, action).await?;
        }
        CliCommand::Climate { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_climate(&client, action).await?;
        }
        CliCommand::Cameras { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_cameras(&client, action).await?;
        }
        CliCommand::Appliances { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_appliances(&client, action).await?;
        }
        CliCommand::Network { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_network(&client, action).await?;
        }
        CliCommand::Automations { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_automations(&client, action).await?;
        }
        CliCommand::Events { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_events(&client, action).await?;
        }
        CliCommand::Audit { limit } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_audit(&client, limit).await?;
        }
        CliCommand::Skins { action } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_skins(&client, action).await?;
        }
        CliCommand::Api { method, path, body } => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_raw_api(&client, &method, &path, body.as_deref()).await?;
        }
        CliCommand::House { action } => match action {
            HouseSubcommand::Overview => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let val = client
                    .request_json(HttpMethod::GET, "/api/v1/house/overview", None)
                    .await?;
                client.print_json(&val)?;
            }
            HouseSubcommand::Assets { system } => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let path = match system {
                    Some(s) => format!("/api/v1/house/assets?system={s}"),
                    None => "/api/v1/house/assets".to_string(),
                };
                let val = client.request_json(HttpMethod::GET, &path, None).await?;
                client.print_json(&val)?;
            }
            HouseSubcommand::Circuits => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let val = client
                    .request_json(HttpMethod::GET, "/api/v1/house/circuits", None)
                    .await?;
                client.print_json(&val)?;
            }
            HouseSubcommand::Documents => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let val = client
                    .request_json(HttpMethod::GET, "/api/v1/house/documents", None)
                    .await?;
                client.print_json(&val)?;
            }
            HouseSubcommand::Search { query } => {
                let client =
                    SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
                let encoded = query.replace(' ', "%20");
                let val = client
                    .request_json(
                        HttpMethod::GET,
                        &format!("/api/v1/house/search?q={encoded}"),
                        None,
                    )
                    .await?;
                client.print_json(&val)?;
            }
            HouseSubcommand::Import { path, stage_only } => {
                init_tracing(&cfg.server.log_format, &cfg.server.log_level, true);
                let app = compose_app(&cfg)?;
                let actor = ActorContext::system("cli-house");
                if !path.exists() {
                    anyhow::bail!("file not found: {}", path.display());
                }
                let is_zip = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
                let filename = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("inventory")
                    .to_string();
                if is_zip {
                    let bytes = std::fs::read(&path)?;
                    let summary = app
                        .import_house_zip_bundle(&actor, filename, bytes, !stage_only)
                        .await?;
                    println!("{}", serde_json::to_string_pretty(&summary)?);
                } else {
                    let raw = std::fs::read_to_string(&path)?;
                    let staged = app
                        .stage_house_inventory_json(&actor, &raw, Some(filename), path.parent())
                        .await?;
                    if stage_only {
                        println!("{}", serde_json::to_string_pretty(&staged)?);
                    } else {
                        let committed = app
                            .commit_house_import(&actor, &staged.import_run_id, None)
                            .await?;
                        println!("{}", serde_json::to_string_pretty(&committed)?);
                    }
                }
            }
            HouseSubcommand::RescanNas => {
                init_tracing(&cfg.server.log_format, &cfg.server.log_level, true);
                let app = compose_app(&cfg)?;
                let actor = ActorContext::system("cli-house");
                let result = app.rescan_house_nas_photos(&actor).await?;
                println!("{}", serde_json::to_string_pretty(&result)?);
            }
        },
        CliCommand::Runtime => {
            let client =
                SentinelClient::resolve(cli.url.as_deref(), cli.token.as_deref(), cli.compact)?;
            run_remote_runtime_status(&client).await?;
        }
        CliCommand::Init {
            output,
            bind_host,
            port,
            homekit_port,
            homekit_bridge_name,
            disable_homekit,
            force,
        } => {
            let bind_addr = format_host_port(&bind_host, port);
            let _: SocketAddr = bind_addr
                .parse()
                .with_context(|| format!("invalid bind address '{bind_addr}'"))?;
            let data_dir = cli
                .data_dir
                .clone()
                .unwrap_or_else(|| PathBuf::from("./data"));
            let data_dir_str = data_dir.to_string_lossy();
            let toml_body = format!(
                r#"# Sentinel Household Control Plane Configuration
# Generated by `sentinel init`

[server]
bind_addr = "{bind_addr}"
port = {port}
data_dir = "{data_dir_str}"
log_format = "human"
log_level = "info"

[storage]
database_path = "{data_dir_str}/sentinel.sqlite"
max_pool_size = 8
busy_timeout_ms = 5000
event_retention_days = 30
audit_retention_days = 180

[security]
master_key_file = "{data_dir_str}/master.key"
session_ttl_hours = 720
max_concurrent_requests = 128

[homekit]
enabled = {homekit_enabled}
bridge_name = "{bridge_name}"
port = {homekit_port}
mdns_enabled = true
ffmpeg_path = "ffmpeg"

[mcp]
streamable_http_enabled = true
"#,
                homekit_enabled = !disable_homekit,
                bridge_name = homekit_bridge_name.replace('"', "\\\""),
            );
            if output.as_os_str() == "-" {
                print!("{toml_body}");
            } else {
                if output.exists() && !force {
                    anyhow::bail!(
                        "{} already exists (pass --force to overwrite)",
                        output.display()
                    );
                }
                if let Some(parent) = output.parent()
                    && !parent.as_os_str().is_empty()
                {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(&output, toml_body)?;
                println!("Wrote Sentinel configuration to {}", output.display());
                println!(
                    "Start Sentinel with:\n  sentinel serve --config {}",
                    output.display()
                );
            }
        }
        CliCommand::Demo { action } => match action {
            DemoSubcommand::Seed { stwin_dir } => {
                init_tracing(&cfg.server.log_format, &cfg.server.log_level, true);
                let app = compose_app(&cfg)?;
                let report = app.seed_alder_ridge_demo(stwin_dir.as_deref()).await?;
                if cli.compact {
                    println!("{}", serde_json::to_string(&report)?);
                } else {
                    println!("{}", serde_json::to_string_pretty(&report)?);
                }
            }
        },
        CliCommand::Serve {
            bind,
            port,
            guest_port,
            dev_seed,
            dev_admin_password,
            demo_mode,
            demo_stwin_dir,
        } => {
            init_tracing(&cfg.server.log_format, &cfg.server.log_level, false);
            if let Some(b) = bind {
                cfg.server.bind_addr = b;
            }
            if let Some(p) = port {
                cfg.set_bind_port(p);
            }
            if let Some(gp) = guest_port {
                cfg.guest.port = Some(gp);
            }
            if demo_mode {
                // Strictly sandbox public demo: never advertise HomeKit mDNS or expose external MCP admin
                cfg.homekit.enabled = false;
                cfg.homekit.mdns_enabled = false;
                cfg.mcp.streamable_http_enabled = false;
            }
            let app = compose_app(&cfg)?;
            app.ensure_house_initialized().await?;
            if let Err(err) = app.ensure_default_weather_integration().await {
                tracing::warn!(error = %err, "Failed bootstrapping default weather integration");
            }
            if demo_mode {
                let report = app
                    .seed_alder_ridge_demo(demo_stwin_dir.as_deref())
                    .await
                    .context("failed to seed Alder Ridge House demo sandbox")?;
                tracing::info!(
                    house = %report.house_name,
                    stwin_release_id = ?report.stwin_release_id,
                    resources = report.resources_seeded,
                    house_assets = report.house_assets_seeded,
                    circuits = report.circuits_seeded,
                    automations = report.automations_seeded,
                    already_seeded = report.already_seeded,
                    "Alder Ridge House Demo Mode active (read-safe public sandbox)"
                );
            } else if dev_seed {
                if !app.has_admin_user().await? {
                    app.bootstrap_admin("admin", &dev_admin_password).await?;
                    tracing::info!(
                        username = "admin",
                        "Bootstrapped development admin account (--dev-seed)"
                    );
                }
                app.seed_dev_environment().await?;
            }

            let cancel = CancellationToken::new();
            let supervisor_app = app.clone();
            let mut supervisor = RuntimeSupervisor::new(
                app.clone(),
                RuntimeConfig {
                    homekit_enabled: cfg.homekit.enabled,
                    homekit_bridge_name: cfg.homekit.bridge_name.clone(),
                    homekit_port: cfg.homekit.port,
                    event_retention_days: cfg.storage.event_retention_days,
                    audit_retention_days: cfg.storage.audit_retention_days,
                    lan_discovery_enabled: !demo_mode,
                },
                cancel.clone(),
            );
            supervisor.start().await?;

            let memory_bank_scheduler = if !demo_mode {
                supervisor_app
                    .spawn_memory_bank_scheduler(cancel.clone())
                    .await
            } else {
                None
            };

            let guest_listen_addr = cfg
                .guest
                .port
                .map(|gp| format_host_port(&cfg.guest.bind_host, gp));

            let app_shutdown = app.clone();
            let api_state = ApiState {
                app,
                backup_dir: cfg.backup_dir(),
                demo_mode,
            };
            let router = build_router_with_guest_info(
                api_state.clone(),
                cfg.security.max_concurrent_requests,
                cfg.mcp.streamable_http_enabled,
                guest_listen_addr.clone(),
            );
            let addr: SocketAddr = cfg.server.bind_addr.parse()?;
            let listener = TcpListener::bind(addr).await?;
            let needs_setup = !app_shutdown.has_admin_user().await.unwrap_or(true);
            tracing::info!(
                addr = %addr,
                data_dir = %cfg.server.data_dir.display(),
                homekit_enabled = cfg.homekit.enabled,
                homekit_port = cfg.homekit.port,
                guest_addr = ?guest_listen_addr,
                setup_required = needs_setup,
                "Sentinel control plane listening"
            );

            // Optional isolated Guest Portal listener (serves ONLY /guest and /api/v1/guest/*)
            let guest_task = if let Some(ref g_addr_str) = guest_listen_addr {
                let g_addr: SocketAddr = g_addr_str
                    .parse()
                    .with_context(|| format!("invalid guest bind address '{g_addr_str}'"))?;
                let g_listener = TcpListener::bind(g_addr).await.with_context(|| {
                    format!("failed to bind isolated guest portal listener on {g_addr}")
                })?;
                let g_router =
                    build_guest_only_router(api_state, cfg.security.max_concurrent_requests);
                let g_cancel = cancel.clone();
                tracing::info!(
                    guest_addr = %g_addr,
                    "Isolated Guest Portal listener active (admin/auth/MCP/camera APIs return 404)"
                );
                Some(tokio::spawn(async move {
                    let _ = axum::serve(g_listener, g_router)
                        .with_graceful_shutdown(async move {
                            g_cancel.cancelled().await;
                        })
                        .await;
                }))
            } else {
                None
            };
            if needs_setup {
                let display_host = if addr.ip().is_unspecified() {
                    "<this-host-ip>".to_string()
                } else {
                    addr.ip().to_string()
                };
                tracing::info!(
                    setup_url = %format!("http://{display_host}:{}", addr.port()),
                    "First-run setup ready — open Sentinel in your browser to create your owner account and pair devices"
                );
            }

            let shutdown_cancel = cancel.clone();
            axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    #[cfg(unix)]
                    {
                        match tokio::signal::unix::signal(
                            tokio::signal::unix::SignalKind::terminate(),
                        ) {
                            Ok(mut sigterm) => {
                                tokio::select! {
                                    _ = tokio::signal::ctrl_c() => {}
                                    _ = sigterm.recv() => {}
                                }
                            }
                            Err(_) => {
                                let _ = tokio::signal::ctrl_c().await;
                            }
                        }
                    }
                    #[cfg(not(unix))]
                    {
                        let _ = tokio::signal::ctrl_c().await;
                    }
                    tracing::info!("Shutdown signal received; draining tasks");
                    shutdown_cancel.cancel();
                })
                .await?;

            if let Some(gt) = guest_task {
                let _ = gt.await;
            }
            if let Some(mb_sched) = memory_bank_scheduler {
                let _ = mb_sched.await;
            }
            supervisor.shutdown().await;
            if let Err(err) = app_shutdown.store().database().checkpoint_wal().await {
                tracing::warn!(error = %err, "Final SQLite WAL checkpoint failed during shutdown");
            }
            tracing::info!("Sentinel exited cleanly");
        }
    }

    Ok(())
}

fn parse_scopes(raw: &str) -> anyhow::Result<Vec<PermissionScope>> {
    let mut out = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        match part {
            "observe" => out.push(PermissionScope::Observe),
            "control" => out.push(PermissionScope::Control),
            "security" => out.push(PermissionScope::Security),
            "admin" => out.push(PermissionScope::Admin),
            other => {
                anyhow::bail!("unknown scope '{other}' (expected observe,control,security,admin)")
            }
        }
    }
    if out.is_empty() {
        anyhow::bail!("at least one scope is required");
    }
    Ok(out)
}
