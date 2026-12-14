use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::id::{CorrelationId, EventId, ResourceId};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DetectionKind {
    Person,
    Vehicle,
    Package,
    Animal,
    Ring,
    Motion,
    Audio,
    Smoke,
    Co,
    Other(String),
}

impl DetectionKind {
    #[must_use]
    pub fn as_str(&self) -> &str {
        match self {
            Self::Person => "person",
            Self::Vehicle => "vehicle",
            Self::Package => "package",
            Self::Animal => "animal",
            Self::Ring => "ring",
            Self::Motion => "motion",
            Self::Audio => "audio",
            Self::Smoke => "smoke",
            Self::Co => "co",
            Self::Other(s) => s.as_str(),
        }
    }

    #[must_use]
    pub fn from_tag(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "person" => Self::Person,
            "vehicle" | "car" => Self::Vehicle,
            "package" => Self::Package,
            "animal" | "pet" => Self::Animal,
            "ring" | "doorbell" | "doorbell_ring" => Self::Ring,
            "motion" => Self::Motion,
            "audio" | "sound" | "alrm" => Self::Audio,
            "smoke" | "alrmsmoke" => Self::Smoke,
            "co" | "alrmco" => Self::Co,
            other => Self::Other(other.to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum EventSeverity {
    Info,
    Notice,
    Warning,
    Critical,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DomainEvent {
    pub id: EventId,
    pub event_type: String,
    pub schema_version: u32,
    pub source: String,
    pub resource_id: Option<ResourceId>,
    pub timestamp: DateTime<Utc>,
    pub correlation_id: Option<CorrelationId>,
    pub causation_id: Option<EventId>,
    pub severity: EventSeverity,
    pub payload: Value,
    pub persist: bool,
}

impl DomainEvent {
    #[must_use]
    pub fn new(
        event_type: impl Into<String>,
        source: impl Into<String>,
        resource_id: Option<ResourceId>,
        payload: Value,
    ) -> Self {
        Self {
            id: EventId::new(),
            event_type: event_type.into(),
            schema_version: 1,
            source: source.into(),
            resource_id,
            timestamp: Utc::now(),
            correlation_id: None,
            causation_id: None,
            severity: EventSeverity::Info,
            payload,
            persist: true,
        }
    }

    #[must_use]
    pub fn with_correlation(mut self, correlation_id: CorrelationId) -> Self {
        self.correlation_id = Some(correlation_id);
        self
    }

    #[must_use]
    pub fn with_causation(mut self, causation_id: EventId) -> Self {
        self.causation_id = Some(causation_id);
        self
    }

    #[must_use]
    pub fn with_severity(mut self, severity: EventSeverity) -> Self {
        self.severity = severity;
        self
    }

    #[must_use]
    pub fn ephemeral(mut self) -> Self {
        self.persist = false;
        self
    }
}
