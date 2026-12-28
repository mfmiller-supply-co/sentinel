#![allow(clippy::type_complexity)]

mod auth_users;
mod automations;
mod devices_pwa;
mod events_commands;
mod homekit_prefs;
mod integrations_resources;
mod models;
pub mod telemetry;
pub mod vision;

pub use models::*;
pub use telemetry::{
    TelemetryPointRow, TelemetrySeriesQuery, downsample_and_prune_telemetry_sync,
    insert_telemetry_batch_sync, query_telemetry_series_sync,
};
pub use vision::{
    NewVisionEventMatch, NewVisionSample, NewVisionSubject, VisionEventMatchRecord,
    VisionSampleRecord, VisionSubjectRecord,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::crypto::SecretBox;
use crate::pool::{Database, StorageResult};

pub(super) fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

pub(super) fn fmt_dt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339()
}

pub(super) fn serde_to_tag<T: Serialize>(v: &T) -> StorageResult<String> {
    let val = serde_json::to_value(v)?;
    Ok(val.as_str().unwrap_or_default().to_string())
}

pub(super) fn serde_from_tag<T: for<'de> Deserialize<'de>>(s: &str) -> StorageResult<T> {
    Ok(serde_json::from_value(Value::String(s.to_string()))?)
}

#[derive(Clone)]
pub struct Store {
    pub(crate) db: Database,
    secrets: SecretBox,
}

impl Store {
    #[must_use]
    pub fn db(&self) -> &Database {
        &self.db
    }

    #[must_use]
    pub fn new(db: Database, secrets: SecretBox) -> Self {
        Self { db, secrets }
    }

    #[must_use]
    pub fn database(&self) -> &Database {
        &self.db
    }

    #[must_use]
    pub fn secrets(&self) -> &SecretBox {
        &self.secrets
    }
}
