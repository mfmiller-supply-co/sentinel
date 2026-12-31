//! Runtime TOML / environment configuration for `sentinel-tv-node`.
//! Zero hardcoded IPs, hostnames, TV names, or personal identifiers.

use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tv_protocol::{ActionMode, DEFAULT_MAX_COMMERCIAL_SECS, TvDriverKind};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeConfig {
    pub node_id: String,
    pub room_slug: String,
    pub display_name: String,
    #[serde(default)]
    pub core_ws_url: Option<String>,
    #[serde(default)]
    pub core_token: Option<String>,
    #[serde(default)]
    pub infer_url: Option<String>,
    #[serde(default)]
    pub audio_device: Option<String>,
    #[serde(default = "default_chunk_ms")]
    pub chunk_ms: u32,
    #[serde(default = "default_primary_hdmi")]
    pub hdmi_primary_phys_addr: String,
    #[serde(default = "default_intermission_hdmi")]
    pub hdmi_intermission_phys_addr: String,
    #[serde(default)]
    pub tv_driver: TvDriverKind,
    #[serde(default = "default_cec_device")]
    pub cec_device: PathBuf,
    #[serde(default)]
    pub samsung_tv_host: Option<String>,
    #[serde(default = "default_samsung_port")]
    pub samsung_tv_port: u16,
    #[serde(default = "default_true")]
    pub samsung_use_tls: bool,
    #[serde(default = "default_true")]
    pub samsung_accept_invalid_certs: bool,
    #[serde(default)]
    pub samsung_token_path: Option<PathBuf>,
    #[serde(default = "default_bt_adapter")]
    pub ble_adapter: String,
    #[serde(default = "default_max_commercial_secs")]
    pub max_commercial_secs: u64,
    #[serde(default = "default_infer_interval_secs")]
    pub infer_interval_secs: u64,
    #[serde(default)]
    pub default_action_mode: ActionMode,
    #[serde(default = "default_auto_skip_max_jumps")]
    pub auto_skip_max_jumps: u32,
}

const fn default_chunk_ms() -> u32 {
    500
}
fn default_primary_hdmi() -> String {
    "1.0.0.0".into()
}
fn default_intermission_hdmi() -> String {
    "2.0.0.0".into()
}
fn default_cec_device() -> PathBuf {
    PathBuf::from("/dev/cec0")
}
const fn default_samsung_port() -> u16 {
    8002
}
const fn default_true() -> bool {
    true
}
fn default_bt_adapter() -> String {
    "hci0".into()
}
const fn default_max_commercial_secs() -> u64 {
    DEFAULT_MAX_COMMERCIAL_SECS
}
const fn default_infer_interval_secs() -> u64 {
    9
}
const fn default_auto_skip_max_jumps() -> u32 {
    8
}

impl Default for NodeConfig {
    fn default() -> Self {
        Self {
            node_id: "tv-node-default".into(),
            room_slug: "living-room".into(),
            display_name: "TV Room".into(),
            core_ws_url: None,
            core_token: None,
            infer_url: None,
            audio_device: None,
            chunk_ms: default_chunk_ms(),
            hdmi_primary_phys_addr: default_primary_hdmi(),
            hdmi_intermission_phys_addr: default_intermission_hdmi(),
            tv_driver: TvDriverKind::Mock,
            cec_device: default_cec_device(),
            samsung_tv_host: None,
            samsung_tv_port: default_samsung_port(),
            samsung_use_tls: true,
            samsung_accept_invalid_certs: true,
            samsung_token_path: None,
            ble_adapter: default_bt_adapter(),
            max_commercial_secs: default_max_commercial_secs(),
            infer_interval_secs: default_infer_interval_secs(),
            default_action_mode: ActionMode::SmartSwap,
            auto_skip_max_jumps: default_auto_skip_max_jumps(),
        }
    }
}

impl NodeConfig {
    pub fn load_from_path(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)?;
        let mut cfg: Self = toml::from_str(&raw)?;
        if let Ok(tok) = std::env::var("SENTINEL_TV_TOKEN")
            && !tok.trim().is_empty()
        {
            cfg.core_token = Some(tok);
        }
        if let Ok(url) = std::env::var("SENTINEL_TV_CORE_WS_URL")
            && !url.trim().is_empty()
        {
            cfg.core_ws_url = Some(url);
        }
        if let Ok(url) = std::env::var("SENTINEL_TV_INFER_URL")
            && !url.trim().is_empty()
        {
            cfg.infer_url = Some(url);
        }
        Ok(cfg)
    }
}
