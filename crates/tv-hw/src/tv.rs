//! TV controller trait, dual-redundancy `CompositeTvController` (CEC + Samsung LAN WS),
//! and deterministic `MockTvController` for tests.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;

use crate::error::{HwError, HwResult};

#[async_trait]
pub trait TvController: Send + Sync {
    async fn set_active_source(&self, phys_addr: &str) -> HwResult<()>;
    async fn set_mute(&self, muted: bool) -> HwResult<()>;
    async fn send_power_on(&self) -> HwResult<()>;
    fn driver_name(&self) -> &'static str;
}

/// Dual-redundancy TV controller (e.g. HDMI-CEC primary + Samsung LAN WS fallback).
/// Succeeds if either controller succeeds; logs degraded transport warnings cleanly.
pub struct CompositeTvController {
    primary: Arc<dyn TvController>,
    secondary: Arc<dyn TvController>,
}

impl CompositeTvController {
    #[must_use]
    pub fn new(primary: Arc<dyn TvController>, secondary: Arc<dyn TvController>) -> Self {
        Self { primary, secondary }
    }
}

#[async_trait]
impl TvController for CompositeTvController {
    async fn set_active_source(&self, phys_addr: &str) -> HwResult<()> {
        match self.primary.set_active_source(phys_addr).await {
            Ok(()) => Ok(()),
            Err(primary_err) => {
                tracing::warn!(
                    primary = self.primary.driver_name(),
                    secondary = self.secondary.driver_name(),
                    error = %primary_err,
                    "primary TV controller failed set_active_source; trying secondary"
                );
                self.secondary
                    .set_active_source(phys_addr)
                    .await
                    .map_err(|sec_err| {
                        HwError::Cec(format!(
                            "composite set_active_source failed (primary: {primary_err}; secondary: {sec_err})"
                        ))
                    })
            }
        }
    }

    async fn set_mute(&self, muted: bool) -> HwResult<()> {
        match self.primary.set_mute(muted).await {
            Ok(()) => Ok(()),
            Err(primary_err) => {
                tracing::warn!(
                    primary = self.primary.driver_name(),
                    secondary = self.secondary.driver_name(),
                    error = %primary_err,
                    "primary TV controller failed set_mute; trying secondary"
                );
                self.secondary.set_mute(muted).await.map_err(|sec_err| {
                    HwError::Cec(format!(
                        "composite set_mute failed (primary: {primary_err}; secondary: {sec_err})"
                    ))
                })
            }
        }
    }

    async fn send_power_on(&self) -> HwResult<()> {
        if self.primary.send_power_on().await.is_ok() {
            return Ok(());
        }
        self.secondary.send_power_on().await
    }

    fn driver_name(&self) -> &'static str {
        "composite"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MockTvAction {
    SetActiveSource(String),
    SetMute(bool),
    PowerOn,
}

#[derive(Debug, Default, Clone)]
pub struct MockTvController {
    actions: Arc<Mutex<Vec<MockTvAction>>>,
}

impl MockTvController {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn actions(&self) -> Vec<MockTvAction> {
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
impl TvController for MockTvController {
    async fn set_active_source(&self, phys_addr: &str) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockTvAction::SetActiveSource(phys_addr.to_string()));
        Ok(())
    }

    async fn set_mute(&self, muted: bool) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockTvAction::SetMute(muted));
        Ok(())
    }

    async fn send_power_on(&self) -> HwResult<()> {
        self.actions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(MockTvAction::PowerOn);
        Ok(())
    }

    fn driver_name(&self) -> &'static str {
        "mock"
    }
}
