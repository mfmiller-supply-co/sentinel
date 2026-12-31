//! Pure-Rust streamer remote trait (`StreamerRemote`), Apple TV BLE HID (`BluerHidRemote`),
//! HDMI-CEC fallback (`CecRemoteFallback`), and deterministic `MockRemote`.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;

use crate::ble_hid::BluerHidRemote;
use crate::cec::LinuxCecController;
use crate::error::HwResult;

#[async_trait]
pub trait StreamerRemote: Send + Sync {
    async fn skip_forward_15s(&self) -> HwResult<()>;
    async fn play(&self) -> HwResult<()>;
    async fn pause(&self) -> HwResult<()>;
    async fn menu(&self) -> HwResult<()>;
    fn remote_name(&self) -> &'static str;
}

#[async_trait]
impl StreamerRemote for BluerHidRemote {
    async fn skip_forward_15s(&self) -> HwResult<()> {
        // USB HID Consumer Page (0x0C): 0x00B3 Fast Forward / Apple TV +10/15s Skip
        self.send_consumer_usage(0x00B3).await
    }

    async fn play(&self) -> HwResult<()> {
        self.send_consumer_usage(0x00B0).await
    }

    async fn pause(&self) -> HwResult<()> {
        self.send_consumer_usage(0x00B1).await
    }

    async fn menu(&self) -> HwResult<()> {
        self.send_consumer_usage(0x0040).await
    }

    fn remote_name(&self) -> &'static str {
        "bluer_ble_hid"
    }
}

/// HDMI-CEC fallback streamer remote targeting Playback Device 1 (logical address `0x04`).
pub struct CecRemoteFallback {
    cec: LinuxCecController,
    target_logical_addr: u8,
}

impl CecRemoteFallback {
    #[must_use]
    pub fn new(cec: LinuxCecController, target_logical_addr: u8) -> Self {
        Self {
            cec,
            target_logical_addr,
        }
    }
}

#[async_trait]
impl StreamerRemote for CecRemoteFallback {
    async fn skip_forward_15s(&self) -> HwResult<()> {
        self.cec
            .send_user_control(self.target_logical_addr, 0x49)
            .await
    }

    async fn play(&self) -> HwResult<()> {
        self.cec
            .send_user_control(self.target_logical_addr, 0x44)
            .await
    }

    async fn pause(&self) -> HwResult<()> {
        self.cec
            .send_user_control(self.target_logical_addr, 0x46)
            .await
    }

    async fn menu(&self) -> HwResult<()> {
        self.cec
            .send_user_control(self.target_logical_addr, 0x09)
            .await
    }

    fn remote_name(&self) -> &'static str {
        "cec_fallback"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MockRemoteAction {
    SkipForward15s,
    Play,
    Pause,
    Menu,
}

#[derive(Debug, Default, Clone)]
pub struct MockRemote {
    actions: Arc<Mutex<Vec<MockRemoteAction>>>,
}

impl MockRemote {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn actions(&self) -> Vec<MockRemoteAction> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn clear(&self) {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }
}

#[async_trait]
impl StreamerRemote for MockRemote {
    async fn skip_forward_15s(&self) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockRemoteAction::SkipForward15s);
        Ok(())
    }

    async fn play(&self) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockRemoteAction::Play);
        Ok(())
    }

    async fn pause(&self) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockRemoteAction::Pause);
        Ok(())
    }

    async fn menu(&self) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockRemoteAction::Menu);
        Ok(())
    }

    fn remote_name(&self) -> &'static str {
        "mock"
    }
}
