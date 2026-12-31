//! Thin pure-Rust edge node (`sentinel-tv-node`) orchestrating DSP, hardware control,
//! local inference, and authenticated WebSocket sync with Sentinel Core.

pub mod config;
pub mod engine;
pub mod ws_link;

pub use config::NodeConfig;
pub use engine::{NodeRunSummary, TvNodeEngine};
pub use ws_link::spawn_core_ws_link;
