use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::Result;
use clap::Parser;
use sentinel_tv_infer::{InferAppState, InferConfig, build_router};
use tracing::info;

#[derive(Debug, Parser)]
#[command(
    name = "sentinel-tv-infer",
    about = "Pure-Rust LAN speech-to-text & commercial cue inference microservice for sentinel-tv"
)]
struct Cli {
    /// Listen address (e.g. 0.0.0.0:8491 or 127.0.0.1:8491).
    #[arg(long, env = "SENTINEL_TV_INFER_BIND", default_value = "0.0.0.0:8491")]
    bind: SocketAddr,

    /// Optional Whisper GGML model path (used when built with --features whisper).
    #[arg(long, env = "SENTINEL_TV_INFER_MODEL")]
    model: Option<PathBuf>,

    /// Maximum concurrent transcription jobs.
    #[arg(long, env = "SENTINEL_TV_INFER_MAX_CONCURRENCY", default_value_t = 4)]
    max_concurrency: usize,

    /// CPU threads per Whisper inference job.
    #[arg(long, env = "SENTINEL_TV_INFER_THREADS", default_value_t = 4)]
    threads_per_job: usize,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let cfg = InferConfig {
        model_path: cli.model,
        max_concurrency: cli.max_concurrency,
        threads_per_job: cli.threads_per_job,
    };
    let state = InferAppState::from_config(&cfg).map_err(|e| anyhow::anyhow!(e))?;
    let router = build_router(state);

    info!(bind = %cli.bind, max_concurrency = cli.max_concurrency, "starting sentinel-tv-infer");
    let listener = tokio::net::TcpListener::bind(cli.bind).await?;
    axum::serve(listener, router).await?;
    Ok(())
}
