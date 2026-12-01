use std::path::PathBuf;

use clap::{Parser, Subcommand};

#[derive(Debug, Parser)]
#[command(
    name = "sentinel",
    version,
    about = "Sentinel — Self-hosted household control plane extending Apple Home"
)]
pub struct Cli {
    /// Path to Sentinel TOML configuration file.
    #[arg(long, env = "SENTINEL_CONFIG", global = true)]
    pub config: Option<PathBuf>,

    /// Data directory for SQLite database, master key, and backups.
    #[arg(long, env = "SENTINEL_DATA_DIR", global = true)]
    pub data_dir: Option<PathBuf>,

    #[command(subcommand)]
    pub command: CliCommand,
}

#[derive(Debug, Subcommand)]
pub enum CliCommand {
    /// Run the Sentinel daemon (HTTP API, embedded dashboard, HomeKit bridge, runtime supervisor, MCP HTTP).
    Serve {
        /// Override HTTP bind address (defaults to 127.0.0.1:8443).
        #[arg(long, env = "SENTINEL_BIND")]
        bind: Option<String>,
        /// Seed deterministic mock household spaces, infrastructure, and devices for local development.
        #[arg(long)]
        dev_seed: bool,
        /// Optional initial dev admin password (used only with --dev-seed when no admin exists).
        #[arg(long, default_value = "sentinel-dev")]
        dev_admin_password: String,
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
    /// Manage revocable scoped API / MCP agent tokens locally.
    Tokens {
        #[command(subcommand)]
        action: TokensSubcommand,
    },
    /// Query household resources via a running Sentinel API.
    Resources {
        #[arg(long, env = "SENTINEL_URL", default_value = "http://127.0.0.1:8443")]
        url: String,
        #[arg(long, env = "SENTINEL_TOKEN")]
        token: String,
        #[command(subcommand)]
        action: ResourcesSubcommand,
    },
    /// Discover and execute canonical commands via a running Sentinel API.
    Commands {
        #[arg(long, env = "SENTINEL_URL", default_value = "http://127.0.0.1:8443")]
        url: String,
        #[arg(long, env = "SENTINEL_TOKEN")]
        token: String,
        #[command(subcommand)]
        action: CommandsSubcommand,
    },
    /// Manage House equipment registry imports and NAS photo resolution locally.
    House {
        #[command(subcommand)]
        action: HouseSubcommand,
    },
    /// Inspect live Sentinel runtime tasks, latency, queues, and connections.
    Runtime {
        #[arg(long, env = "SENTINEL_URL", default_value = "http://127.0.0.1:8443")]
        url: String,
        #[arg(long, env = "SENTINEL_TOKEN")]
        token: String,
    },
}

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
    /// Mint a new revocable scoped agent or CLI token.
    Create {
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "cli")]
        agent_type: String,
        /// Comma-separated scopes: observe,control,security,admin
        #[arg(long, default_value = "observe")]
        scopes: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum HouseSubcommand {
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

#[derive(Debug, Subcommand)]
pub enum ResourcesSubcommand {
    /// List all discovered household resources.
    List,
}

#[derive(Debug, Subcommand)]
pub enum CommandsSubcommand {
    /// List all canonical commands and their permission scopes.
    List,
    /// Execute a canonical command against an optional target resource.
    Run {
        command_name: String,
        #[arg(long)]
        resource: Option<String>,
        #[arg(long, default_value = "{}")]
        input: String,
        #[arg(long)]
        confirm_token: Option<String>,
    },
}

pub async fn run_remote_resources_list(url: &str, token: &str) -> anyhow::Result<()> {
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{}/api/v1/resources", url.trim_end_matches('/')))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json::<serde_json::Value>()
        .await?;
    println!("{}", serde_json::to_string_pretty(&resp)?);
    Ok(())
}

pub async fn run_remote_commands_list(url: &str, token: &str) -> anyhow::Result<()> {
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{}/api/v1/commands", url.trim_end_matches('/')))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json::<serde_json::Value>()
        .await?;
    println!("{}", serde_json::to_string_pretty(&resp)?);
    Ok(())
}

pub async fn run_remote_runtime_status(url: &str, token: &str) -> anyhow::Result<()> {
    let client = reqwest::Client::new();
    let resp = client
        .get(format!(
            "{}/api/v1/runtime/introspection",
            url.trim_end_matches('/')
        ))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json::<serde_json::Value>()
        .await?;
    println!("{}", serde_json::to_string_pretty(&resp)?);
    Ok(())
}

pub async fn run_remote_command(
    url: &str,
    token: &str,
    command_name: String,
    resource: Option<String>,
    input: String,
    confirm_token: Option<String>,
) -> anyhow::Result<()> {
    let input_val: serde_json::Value = serde_json::from_str(&input)?;
    let client = reqwest::Client::new();
    let resp = client
        .post(format!(
            "{}/api/v1/commands/execute",
            url.trim_end_matches('/')
        ))
        .bearer_auth(token)
        .json(&serde_json::json!({
            "command_name": command_name,
            "resource_id": resource,
            "input": input_val,
            "confirmation_token": confirm_token,
        }))
        .send()
        .await?;
    let status = resp.status();
    let body: serde_json::Value = resp.json().await?;
    println!("{}", serde_json::to_string_pretty(&body)?);
    if !status.is_success() {
        anyhow::bail!("command failed with HTTP {status}");
    }
    Ok(())
}
