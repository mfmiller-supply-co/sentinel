//! Trait-based hardware control and audio capture abstractions for `sentinel-tv`:
//! - `AudioSource`: `CpalAudioSource` (ALSA / CoreAudio -> 16 kHz mono) + `WavReplaySource`
//! - `TvController`: `LinuxCecController` (`/dev/cec0` ioctls), `SamsungWsController`,
//!   `CompositeTvController`, `MockTvController`
//! - `StreamerRemote`: `BluerHidRemote` (Apple TV BLE HID-over-GATT), `CecRemoteFallback`, `MockRemote`

pub mod audio;
pub mod ble_hid;
pub mod cec;
pub mod error;
pub mod remote;
pub mod samsung;
pub mod tv;

pub use audio::{AudioSource, CpalAudioSource, WavReplaySource, resample_to_mono_16k};
pub use ble_hid::{BluerHidRemote, HID_CONSUMER_REPORT_MAP, bt_sig_uuid};
pub use cec::{LinuxCecController, parse_cec_phys_addr};
pub use error::{HwError, HwResult};
pub use remote::{CecRemoteFallback, MockRemote, MockRemoteAction, StreamerRemote};
pub use samsung::{SamsungWsConfig, SamsungWsController};
pub use tv::{CompositeTvController, MockTvAction, MockTvController, TvController};
