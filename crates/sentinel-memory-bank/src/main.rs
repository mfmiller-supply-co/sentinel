//! `sentinel-memoryd` — Standalone Living Memory Bank sidecar daemon and CLI.

#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

use sentinel_memory_bank::config::validate_hh_mm;
use sentinel_memory_bank::http::build_router;
use sentinel_memory_bank::{MemoryBankConfig, MemoryBankEngine, SleepCycleRequest};

#[derive(Debug, Parser)]
#[command(
    name = "sentinel-memoryd",
    version,
    about = "Standalone Living Memory Bank sidecar daemon (REST + Streamable HTTP MCP)"
)]
struct Cli {
    /// Override vault directory (defaults to SENTINEL_MEMORY_BANK_DIR or local data directory).
    #[arg(long, global = true, env = "SENTINEL_MEMORY_BANK_DIR")]
    vault_dir: Option<PathBuf>,

    /// Override fallback vault directory if primary is unavailable.
    #[arg(long, global = true, env = "SENTINEL_MEMORY_FALLBACK_DIR")]
    fallback_dir: Option<PathBuf>,

    /// Override SQLite WAL index path.
    #[arg(long, global = true, env = "SENTINEL_MEMORY_DB_PATH")]
    db_path: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Run the HTTP + Streamable HTTP MCP sidecar and nightly sleep-cycle scheduler.
    Serve {
        /// Listen address (e.g. 127.0.0.1:8787).
        #[arg(long, env = "SENTINEL_MEMORY_BIND")]
        bind: Option<SocketAddr>,
    },
    /// Perform a full bi-directional Markdown <-> SQLite vault reconciliation and exit.
    Reindex {
        /// Re-parse and re-embed every Markdown file regardless of cached hash.
        #[arg(long)]
        force: bool,
    },
    /// Run a sleep-cycle maintenance pass immediately and exit.
    SleepCycle {
        /// Compute projected decay/archive counts without writing files or database rows.
        #[arg(long)]
        dry_run: bool,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    init_tracing();

    let cli = Cli::parse();
    let mut config = MemoryBankConfig::from_env()?;
    if let Some(vault_dir) = cli.vault_dir {
        config.vault_dir = vault_dir;
    }
    if let Some(fallback_dir) = cli.fallback_dir {
        config.fallback_vault_dir = Some(fallback_dir);
    }
    if let Some(db_path) = cli.db_path {
        config.db_path = Some(db_path);
    }

    match cli.command.unwrap_or(Command::Serve { bind: None }) {
        Command::Serve { bind } => {
            if let Some(addr) = bind {
                config.bind_addr = addr;
            }
            validate_hh_mm(&config.sleep_time)?;
            run_serve(config).await
        }
        Command::Reindex { force } => {
            let engine = MemoryBankEngine::open(config).await?;
            let report = engine.reindex(force).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            Ok(())
        }
        Command::SleepCycle { dry_run } => {
            let engine = MemoryBankEngine::open(config).await?;
            let report = engine
                .sleep_cycle(&SleepCycleRequest {
                    dry_run: Some(dry_run),
                    trigger_source: Some("manual".to_string()),
                })
                .await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            Ok(())
        }
    }
}

async fn run_serve(config: MemoryBankConfig) -> anyhow::Result<()> {
    let bind_addr = config.bind_addr;
    let engine = MemoryBankEngine::open(config).await?;

    if !engine.auth_required() && !bind_addr.ip().is_loopback() {
        tracing::warn!(
            bind = %bind_addr,
            "sentinel-memoryd bound to non-loopback address without SENTINEL_MEMORY_TOKEN"
        );
    }

    tracing::info!(
        bind = %bind_addr,
        vault_dir = %engine.vault_dir().display(),
        db_path = %engine.db_path().display(),
        fallback_active = engine.fallback_active(),
        auth_required = engine.auth_required(),
        sleep_time = %engine.config().sleep_time,
        "starting sentinel-memoryd sidecar"
    );

    let shutdown = CancellationToken::new();
    let scheduler_handle = engine.spawn_scheduler(shutdown.clone());

    let app = build_router(engine);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(shutdown.clone()))
        .await?;

    shutdown.cancel();
    let _ = scheduler_handle.await;
    Ok(())
}

async fn shutdown_signal(shutdown: CancellationToken) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }

    tracing::info!("shutdown signal received");
    shutdown.cancel();
}

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("sentinel_memory_bank=info,tower_http=info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();
}
