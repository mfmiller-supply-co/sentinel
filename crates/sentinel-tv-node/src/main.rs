use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use clap::Parser;
use sentinel_tv_node::{NodeConfig, TvNodeEngine, spawn_core_ws_link};
use tokio::sync::mpsc;
use tracing::{info, warn};
use tv_hw::{
    AudioSource, BluerHidRemote, CecRemoteFallback, CompositeTvController, CpalAudioSource,
    LinuxCecController, MockRemote, MockTvController, SamsungWsConfig, SamsungWsController,
    StreamerRemote, TvController, WavReplaySource,
};
use tv_protocol::{CoreToNodeMessage, NodeToCoreMessage, TvDriverKind};

#[derive(Debug, Parser)]
#[command(
    name = "sentinel-tv-node",
    about = "Thin pure-Rust edge DSP, HDMI-CEC/Samsung WS & Apple TV BLE HID node for sentinel-tv"
)]
struct Cli {
    /// Path to runtime TOML configuration (zero hardcoded IPs/names).
    #[arg(long, env = "SENTINEL_TV_NODE_CONFIG")]
    config: Option<PathBuf>,

    /// Optional WAV file to replay instead of live ALSA/CoreAudio capture.
    #[arg(long)]
    replay_wav: Option<PathBuf>,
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
    let cfg = if let Some(ref path) = cli.config {
        NodeConfig::load_from_path(path)?
    } else {
        NodeConfig::default()
    };

    let tv: Arc<dyn TvController> = build_tv_controller(&cfg);
    let remote: Arc<dyn StreamerRemote> = build_streamer_remote(&cfg);
    let mut engine = TvNodeEngine::new(cfg.clone(), tv, remote)?;

    let (out_tx, out_rx) = mpsc::channel::<NodeToCoreMessage>(64);
    let (in_tx, mut in_rx) = mpsc::channel::<CoreToNodeMessage>(64);

    if let Some(ref ws_url) = cfg.core_ws_url {
        let _handle = spawn_core_ws_link(
            ws_url.clone(),
            cfg.core_token.clone(),
            engine.register_message(),
            out_rx,
            in_tx,
        );
    }

    info!(
        node_id = %cfg.node_id,
        room = %cfg.room_slug,
        driver = cfg.tv_driver.as_str(),
        "starting sentinel-tv-node"
    );

    if let Some(ref wav_path) = cli.replay_wav {
        let mut source = WavReplaySource::from_wav_path(wav_path, cfg.chunk_ms, false)?;
        let summary = engine.run_audio_source_to_eof(&mut source).await?;
        info!(
            chunks = summary.chunks_processed,
            transitions = summary.transitions.len(),
            auto_skips = summary.auto_skips_sent,
            "WAV replay completed"
        );
        return Ok(());
    }

    let mut audio = CpalAudioSource::open(cfg.audio_device.clone(), cfg.chunk_ms)?;
    let mut last_hb = Instant::now();

    loop {
        tokio::select! {
            Some(core_msg) = in_rx.recv() => {
                engine.handle_core_message(core_msg, Some(&out_tx)).await;
            }
            chunk_res = audio.next_chunk() => {
                match chunk_res {
                    Ok(Some(samples)) => {
                        let (telemetry, _) = engine.process_chunk(&samples, Some(&out_tx)).await?;
                        if last_hb.elapsed() >= Duration::from_secs(5) {
                            last_hb = Instant::now();
                            let _ = out_tx.try_send(engine.heartbeat_message(telemetry));
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        warn!(error = %e, "audio source chunk error");
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                }
            }
        }
    }
    Ok(())
}

fn build_tv_controller(cfg: &NodeConfig) -> Arc<dyn TvController> {
    let cec = Arc::new(LinuxCecController::new(&cfg.cec_device, 0x04));
    match cfg.tv_driver {
        TvDriverKind::Mock => Arc::new(MockTvController::new()),
        TvDriverKind::Cec => cec,
        TvDriverKind::SamsungWs => {
            if let Some(ref host) = cfg.samsung_tv_host {
                Arc::new(SamsungWsController::new(SamsungWsConfig {
                    tv_host: host.clone(),
                    port: cfg.samsung_tv_port,
                    use_tls: cfg.samsung_use_tls,
                    accept_invalid_certs: cfg.samsung_accept_invalid_certs,
                    client_name: format!("SentinelTV-{}", cfg.room_slug),
                    token_path: cfg.samsung_token_path.clone(),
                    primary_phys_addr: cfg.hdmi_primary_phys_addr.clone(),
                    intermission_phys_addr: cfg.hdmi_intermission_phys_addr.clone(),
                }))
            } else {
                Arc::new(MockTvController::new())
            }
        }
        TvDriverKind::Composite => {
            if let Some(ref host) = cfg.samsung_tv_host {
                let samsung = Arc::new(SamsungWsController::new(SamsungWsConfig {
                    tv_host: host.clone(),
                    port: cfg.samsung_tv_port,
                    use_tls: cfg.samsung_use_tls,
                    accept_invalid_certs: cfg.samsung_accept_invalid_certs,
                    client_name: format!("SentinelTV-{}", cfg.room_slug),
                    token_path: cfg.samsung_token_path.clone(),
                    primary_phys_addr: cfg.hdmi_primary_phys_addr.clone(),
                    intermission_phys_addr: cfg.hdmi_intermission_phys_addr.clone(),
                }));
                Arc::new(CompositeTvController::new(cec, samsung))
            } else {
                cec
            }
        }
    }
}

fn build_streamer_remote(cfg: &NodeConfig) -> Arc<dyn StreamerRemote> {
    if cfg.tv_driver == TvDriverKind::Mock {
        return Arc::new(MockRemote::new());
    }
    if cfg!(target_os = "linux") {
        Arc::new(BluerHidRemote::new(
            cfg.ble_adapter.clone(),
            format!("SentinelTV-{}", cfg.room_slug),
        ))
    } else {
        Arc::new(CecRemoteFallback::new(
            LinuxCecController::new(&cfg.cec_device, 0x04),
            0x04,
        ))
    }
}
