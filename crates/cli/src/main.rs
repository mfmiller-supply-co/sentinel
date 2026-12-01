//! Lightweight standalone remote client binary (`sentinel-cli`) for macOS, Linux, and Windows.
//! Connects over HTTP/HTTPS to a Sentinel server running on another machine (LAN or Tailscale)
//! with zero SQLite, server, or HomeKit dependencies.

use clap::{Parser, Subcommand};
use serde_json::json;

use sentinel_cli::{
    AppliancesSubcommand, AuthSubcommand, AutomationsSubcommand, CamerasSubcommand,
    ClimateSubcommand, CommandsSubcommand, EventsSubcommand, HttpMethod, IntegrationsSubcommand,
    LightsSubcommand, NetworkSubcommand, ResourcesSubcommand, SENTINEL_SKILL_MD, SentinelClient,
    SkillSubcommand, SkinsSubcommand, SpacesSubcommand, install_skill, run_appliances, run_audit,
    run_auth_command, run_automations, run_cameras, run_climate, run_commands, run_events,
    run_integrations, run_lights, run_network, run_raw_api, run_remote_runtime_status,
    run_resources, run_skins, run_spaces, run_status,
};

#[derive(Debug, Parser)]
#[command(
    name = "sentinel-cli",
    version,
    about = "Sentinel Remote CLI — Control your self-hosted Sentinel server from any laptop or AI agent",
    long_about = "Lightweight remote client for Sentinel (no local server required).\n\nAuthenticate once with:\n  sentinel-cli auth login --url https://<your-sentinel> --token <TOKEN>\n\nInstall the Agent Skill for Claude, Codex, Cursor, or Antigravity with:\n  sentinel-cli skill install"
)]
struct RemoteCli {
    /// Remote Sentinel server URL (overrides SENTINEL_URL and ~/.config/sentinel/cli.toml).
    #[arg(long, global = true)]
    url: Option<String>,

    /// Scoped Sentinel bearer API token (overrides SENTINEL_TOKEN and saved profile).
    #[arg(long, global = true)]
    token: Option<String>,

    /// Output compact single-line JSON (ideal for AI agents and scripts).
    #[arg(long, global = true)]
    compact: bool,

    #[command(subcommand)]
    command: RemoteCommand,
}

#[derive(Debug, Subcommand)]
enum RemoteCommand {
    /// Save, check, or clear your remote Sentinel URL and bearer token (~/.config/sentinel/cli.toml).
    Auth {
        #[command(subcommand)]
        action: AuthSubcommand,
    },
    /// Check remote Sentinel server health, readiness, and auth status.
    Status,
    /// Install or print the Sentinel Agent Skill (`SKILL.md`) for Claude, Codex, Cursor, Antigravity, etc.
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
    /// List, discover, sync, and toggle smart-home integrations.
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
    /// Control security cameras, doorbells, snapshots, LCD messages, TTS announcements, IR, HDR, and privacy.
    Cameras {
        #[command(subcommand)]
        action: CamerasSubcommand,
    },
    /// Inspect and control smart appliances.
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
    /// View recent household events.
    Events {
        #[command(subcommand)]
        action: EventsSubcommand,
    },
    /// View recent security & command audit records.
    Audit {
        #[arg(long, default_value_t = 25)]
        limit: usize,
    },
    /// Query the House Operations Registry (panels, circuits, equipment, indexed manuals).
    House {
        #[command(subcommand)]
        action: RemoteHouseSubcommand,
    },
    /// Manage Winamp-style full-layout community skins.
    Skins {
        #[command(subcommand)]
        action: SkinsSubcommand,
    },
    /// Manage scoped API / agent tokens on the remote Sentinel server.
    Tokens {
        #[command(subcommand)]
        action: RemoteTokensSubcommand,
    },
    /// Inspect live remote Sentinel runtime tasks, latency, queues, and connections.
    Runtime,
    /// Make an authenticated raw HTTP request to any Sentinel `/api/v1/...` endpoint (like `gh api`).
    Api {
        method: String,
        path: String,
        #[arg(long)]
        body: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum RemoteHouseSubcommand {
    Overview,
    Assets {
        #[arg(long)]
        system: Option<String>,
    },
    Circuits,
    Documents,
    Search {
        query: String,
    },
}

#[derive(Debug, Subcommand)]
enum RemoteTokensSubcommand {
    List,
    Create {
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "cli")]
        agent_type: String,
        #[arg(long, default_value = "observe")]
        scopes: String,
    },
    Revoke {
        token_id: String,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = RemoteCli::parse();
    let url = cli.url.as_deref();
    let token = cli.token.as_deref();
    let compact = cli.compact;

    match cli.command {
        RemoteCommand::Auth { action } => run_auth_command(action, url, token, compact).await?,
        RemoteCommand::Status => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_status(&client).await?;
        }
        RemoteCommand::Skill { action } => match action {
            SkillSubcommand::Install { target, dir } => {
                let res = install_skill(target, dir.as_deref())?;
                if compact {
                    println!("{}", serde_json::to_string(&res)?);
                } else {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                }
            }
            SkillSubcommand::Print => print!("{SENTINEL_SKILL_MD}"),
        },
        RemoteCommand::Resources { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_resources(&client, action).await?;
        }
        RemoteCommand::Spaces { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_spaces(&client, action).await?;
        }
        RemoteCommand::Integrations { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_integrations(&client, action).await?;
        }
        RemoteCommand::Commands { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_commands(&client, action).await?;
        }
        RemoteCommand::Lights { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_lights(&client, action).await?;
        }
        RemoteCommand::Climate { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_climate(&client, action).await?;
        }
        RemoteCommand::Cameras { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_cameras(&client, action).await?;
        }
        RemoteCommand::Appliances { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_appliances(&client, action).await?;
        }
        RemoteCommand::Network { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_network(&client, action).await?;
        }
        RemoteCommand::Automations { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_automations(&client, action).await?;
        }
        RemoteCommand::Events { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_events(&client, action).await?;
        }
        RemoteCommand::Audit { limit } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_audit(&client, limit).await?;
        }
        RemoteCommand::House { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            match action {
                RemoteHouseSubcommand::Overview => {
                    let val = client
                        .request_json(HttpMethod::GET, "/api/v1/house/overview", None)
                        .await?;
                    client.print_json(&val)?;
                }
                RemoteHouseSubcommand::Assets { system } => {
                    let path = match system {
                        Some(s) => format!("/api/v1/house/assets?system={s}"),
                        None => "/api/v1/house/assets".to_string(),
                    };
                    let val = client.request_json(HttpMethod::GET, &path, None).await?;
                    client.print_json(&val)?;
                }
                RemoteHouseSubcommand::Circuits => {
                    let val = client
                        .request_json(HttpMethod::GET, "/api/v1/house/circuits", None)
                        .await?;
                    client.print_json(&val)?;
                }
                RemoteHouseSubcommand::Documents => {
                    let val = client
                        .request_json(HttpMethod::GET, "/api/v1/house/documents", None)
                        .await?;
                    client.print_json(&val)?;
                }
                RemoteHouseSubcommand::Search { query } => {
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
            }
        }
        RemoteCommand::Skins { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_skins(&client, action).await?;
        }
        RemoteCommand::Tokens { action } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            match action {
                RemoteTokensSubcommand::List => {
                    let val = client
                        .request_json(HttpMethod::GET, "/api/v1/tokens", None)
                        .await?;
                    client.print_json(&val)?;
                }
                RemoteTokensSubcommand::Create {
                    name,
                    agent_type,
                    scopes,
                } => {
                    let scope_list: Vec<&str> = scopes
                        .split(',')
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect();
                    let val = client
                        .request_json(
                            HttpMethod::POST,
                            "/api/v1/tokens",
                            Some(json!({
                                "name": name,
                                "agent_type": agent_type,
                                "scopes": scope_list,
                            })),
                        )
                        .await?;
                    client.print_json(&val)?;
                }
                RemoteTokensSubcommand::Revoke { token_id } => {
                    let val = client
                        .request_json(
                            HttpMethod::DELETE,
                            &format!("/api/v1/tokens/{token_id}"),
                            None,
                        )
                        .await?;
                    client.print_json(&val)?;
                }
            }
        }
        RemoteCommand::Runtime => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_remote_runtime_status(&client).await?;
        }
        RemoteCommand::Api { method, path, body } => {
            let client = SentinelClient::resolve(url, token, compact)?;
            run_raw_api(&client, &method, &path, body.as_deref()).await?;
        }
    }

    Ok(())
}
