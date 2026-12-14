use std::borrow::Cow;
use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Canonical metric key constants for the Telemetry Bus.
pub mod metrics {
    // Power / Energy
    pub const POWER_W: &str = "power_w";
    pub const ENERGY_KWH: &str = "energy_kwh";
    pub const VOLTAGE_V: &str = "voltage_v";
    pub const CURRENT_A: &str = "current_a";
    pub const POE_POWER_W: &str = "poe_power_w";

    // Network
    pub const WAN_DOWN_MBPS: &str = "wan_down_mbps";
    pub const WAN_UP_MBPS: &str = "wan_up_mbps";
    pub const LATENCY_MS: &str = "latency_ms";
    pub const CONNECTED_CLIENTS: &str = "connected_clients";
    pub const SIGNAL_DBM: &str = "signal_dbm";

    // Indoor Climate
    pub const TEMP_F: &str = "temp_f";
    pub const TARGET_TEMP_F: &str = "target_temp_f";
    pub const HUMIDITY_PCT: &str = "humidity_pct";
    pub const BATTERY_PCT: &str = "battery_pct";
    pub const HVAC_HEAT_RUN_MIN: &str = "hvac_heat_run_min";
    pub const HVAC_COOL_RUN_MIN: &str = "hvac_cool_run_min";

    // Outdoor Weather
    pub const OUTDOOR_TEMP_F: &str = "outdoor_temp_f";
    pub const OUTDOOR_HUMIDITY_PCT: &str = "outdoor_humidity_pct";
    pub const BAROMETER_HPA: &str = "barometer_hpa";
    pub const WIND_SPEED_MPH: &str = "wind_speed_mph";
    pub const WIND_GUST_MPH: &str = "wind_gust_mph";
    pub const PRECIP_IN: &str = "precip_in";
    pub const UV_INDEX: &str = "uv_index";
    pub const AQI: &str = "aqi";
    pub const DEW_POINT_F: &str = "dew_point_f";

    // Security / Detections
    pub const CAMERA_DETECTION_COUNT: &str = "camera_detection_count";
}

/// Maps legacy or vendor-specific metric keys to canonical Telemetry Bus metric names.
#[must_use]
pub fn canonicalize_metric_name(raw: &str) -> Cow<'_, str> {
    let trimmed = raw.trim();
    match trimmed {
        "poe_watts" | "power_watts" | "power" | "watts" | "active_power_w" | "active_power" => {
            Cow::Borrowed(metrics::POWER_W)
        }
        "energy" | "kwh" | "total_energy" => Cow::Borrowed(metrics::ENERGY_KWH),
        "voltage" => Cow::Borrowed(metrics::VOLTAGE_V),
        "current" => Cow::Borrowed(metrics::CURRENT_A),
        "current_temp_f" => Cow::Borrowed(metrics::TEMP_F),
        "humidity" => Cow::Borrowed(metrics::HUMIDITY_PCT),
        "battery" => Cow::Borrowed(metrics::BATTERY_PCT),
        "wan_latency_ms" => Cow::Borrowed(metrics::LATENCY_MS),
        _ if trimmed.len() != raw.len() => Cow::Owned(trimmed.to_string()),
        _ => Cow::Borrowed(raw),
    }
}

fn default_resolution_raw() -> String {
    "raw".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum MetricValue {
    Number(f64),
    Text(String),
    Bool(bool),
}

impl MetricValue {
    #[must_use]
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number(v) => Some(*v),
            Self::Text(_) | Self::Bool(_) => None,
        }
    }

    #[must_use]
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Text(s) => Some(s.as_str()),
            Self::Number(_) | Self::Bool(_) => None,
        }
    }

    #[must_use]
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(*b),
            Self::Number(_) | Self::Text(_) => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TelemetrySample {
    /// String ID (defaults to UUIDv7 string; preserves legacy `house_observations` IDs such as `"obs-..."`)
    pub id: String,
    pub ts: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_id: Option<Uuid>,
    /// String asset ID matching `HouseAsset.id` (`house_assets.id TEXT`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub integration_instance_id: Option<Uuid>,
    pub provider_key: String,
    /// Canonical dot/snake metric key (see `metrics` constants)
    pub metric: String,
    pub value: MetricValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// Low-cardinality tags (e.g., `{"lens": "main", "room": "Kitchen", "quality": "measured"}`)
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub tags: BTreeMap<String, String>,
    /// Aggregation resolution: `"raw"`, `"5m"`, `"1h"`
    #[serde(default = "default_resolution_raw")]
    pub resolution: String,
}

impl TelemetrySample {
    #[must_use]
    pub fn new(
        provider_key: impl Into<String>,
        metric: impl AsRef<str>,
        value: MetricValue,
    ) -> Self {
        Self {
            id: Uuid::now_v7().to_string(),
            ts: Utc::now(),
            resource_id: None,
            asset_id: None,
            integration_instance_id: None,
            provider_key: provider_key.into(),
            metric: canonicalize_metric_name(metric.as_ref()).into_owned(),
            value,
            unit: None,
            tags: BTreeMap::new(),
            resolution: default_resolution_raw(),
        }
    }

    #[must_use]
    pub fn with_ts(mut self, ts: DateTime<Utc>) -> Self {
        self.ts = ts;
        self
    }

    #[must_use]
    pub fn with_resource_id(mut self, resource_id: Uuid) -> Self {
        self.resource_id = Some(resource_id);
        self
    }

    #[must_use]
    pub fn with_asset_id(mut self, asset_id: impl Into<String>) -> Self {
        self.asset_id = Some(asset_id.into());
        self
    }

    #[must_use]
    pub fn with_integration_instance_id(mut self, integration_instance_id: Uuid) -> Self {
        self.integration_instance_id = Some(integration_instance_id);
        self
    }

    #[must_use]
    pub fn with_unit(mut self, unit: impl Into<String>) -> Self {
        self.unit = Some(unit.into());
        self
    }

    #[must_use]
    pub fn with_tag(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.tags.insert(key.into(), value.into());
        self
    }

    #[must_use]
    pub fn with_tags(mut self, tags: BTreeMap<String, String>) -> Self {
        self.tags.extend(tags);
        self
    }

    #[must_use]
    pub fn with_resolution(mut self, resolution: impl Into<String>) -> Self {
        self.resolution = resolution.into();
        self
    }
}

/// Canonical LAN client presence record published on the State Bus without raw vendor blobs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct NormalizedLanClient {
    pub mac: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ip: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vendor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vlan_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vlan_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rssi_dbm: Option<i32>,
    #[serde(default)]
    pub wired: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ap_or_switch_id: Option<String>,
    pub last_seen: DateTime<Utc>,
    pub source_provider: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizes_legacy_metric_names() {
        assert_eq!(canonicalize_metric_name("poe_watts"), metrics::POWER_W);
        assert_eq!(canonicalize_metric_name("power_watts"), metrics::POWER_W);
        assert_eq!(canonicalize_metric_name("watts"), metrics::POWER_W);
        assert_eq!(canonicalize_metric_name("energy"), metrics::ENERGY_KWH);
        assert_eq!(canonicalize_metric_name("voltage"), metrics::VOLTAGE_V);
        assert_eq!(canonicalize_metric_name("current"), metrics::CURRENT_A);
        assert_eq!(canonicalize_metric_name("current_temp_f"), metrics::TEMP_F);
        assert_eq!(canonicalize_metric_name("humidity"), metrics::HUMIDITY_PCT);
        assert_eq!(canonicalize_metric_name("battery"), metrics::BATTERY_PCT);
        assert_eq!(canonicalize_metric_name("outdoor_temp_f"), "outdoor_temp_f");
    }

    #[test]
    fn telemetry_sample_serde_roundtrip() {
        let sample = TelemetrySample::new("mqtt_bridge", "watts", MetricValue::Number(142.5))
            .with_unit("W")
            .with_tag("room", "Office");
        assert_eq!(sample.metric, metrics::POWER_W);
        assert_eq!(sample.resolution, "raw");
        let Ok(json) = serde_json::to_string(&sample) else {
            panic!("serialize TelemetrySample failed");
        };
        let Ok(decoded) = serde_json::from_str::<TelemetrySample>(&json) else {
            panic!("deserialize TelemetrySample failed");
        };
        assert_eq!(decoded, sample);
    }
}
