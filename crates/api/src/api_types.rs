use std::path::PathBuf;

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use sentinel_application::{AppService, AuthSessionInfo};
use sentinel_core::{
    CorrelationId, DomainError, PermissionScope, RelationshipKind, ResourceId, SpaceId, SpaceKind,
    TransportKind, TrustState,
};

#[derive(Clone)]
pub struct ApiState {
    pub app: AppService,
    pub backup_dir: PathBuf,
    pub demo_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ApiErrorEnvelope {
    pub code: String,
    pub message: String,
    pub correlation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

pub struct ApiError {
    status: StatusCode,
    envelope: Box<ApiErrorEnvelope>,
}

impl ApiError {
    pub(crate) fn from_domain(err: DomainError, correlation_id: String) -> Self {
        match err {
            DomainError::NotFound(m) => {
                Self::new(StatusCode::NOT_FOUND, "not_found", m, correlation_id)
            }
            DomainError::Validation(m) => Self::new(
                StatusCode::BAD_REQUEST,
                "validation_error",
                m,
                correlation_id,
            ),
            DomainError::Unauthorized(m) => {
                Self::new(StatusCode::UNAUTHORIZED, "unauthorized", m, correlation_id)
            }
            DomainError::Forbidden(m) => {
                Self::new(StatusCode::FORBIDDEN, "forbidden", m, correlation_id)
            }
            DomainError::ConfirmationRequired {
                command,
                confirmation_token,
                reason,
            } => Self {
                status: StatusCode::CONFLICT,
                envelope: Box::new(ApiErrorEnvelope {
                    code: "confirmation_required".into(),
                    message: format!("Confirmation required for {command}"),
                    correlation_id,
                    confirmation_token: Some(confirmation_token),
                    reason: Some(reason),
                }),
            },
            DomainError::Conflict(m) => {
                Self::new(StatusCode::CONFLICT, "conflict", m, correlation_id)
            }
            DomainError::CapabilityMissing(m) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "capability_missing",
                m,
                correlation_id,
            ),
            DomainError::Timeout(ms) => Self::new(
                StatusCode::GATEWAY_TIMEOUT,
                "timeout",
                format!("Command timed out after {ms}ms"),
                correlation_id,
            ),
            DomainError::IntegrationUnavailable(m) => Self::new(
                StatusCode::BAD_GATEWAY,
                "integration_unavailable",
                m,
                correlation_id,
            ),
            DomainError::Internal(m) => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                m,
                correlation_id,
            ),
        }
    }

    pub(crate) fn new(
        status: StatusCode,
        code: &str,
        message: String,
        correlation_id: String,
    ) -> Self {
        Self {
            status,
            envelope: Box::new(ApiErrorEnvelope {
                code: code.to_string(),
                message,
                correlation_id,
                confirmation_token: None,
                reason: None,
            }),
        }
    }

    pub(crate) fn bad_request(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn forbidden(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn not_found(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn internal(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            message.into(),
            correlation_id,
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(*self.envelope)).into_response()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_time: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthStatusResponse {
    pub setup_required: bool,
    pub authenticated: bool,
    pub has_passkeys: bool,
    #[serde(default)]
    pub demo_mode: bool,
    pub session: Option<AuthSessionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UnsubscribePushRequest {
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthCredentialsRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateUserRequest {
    pub username: String,
    pub password: String,
    pub role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserRoleRequest {
    pub role_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImpersonateRoleRequest {
    pub role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserPasswordRequest {
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateIntegrationRequest {
    pub provider_key: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub config: Value,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ToggleIntegrationRequest {
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PairHapIntegrationRequest {
    pub host: String,
    pub port: u16,
    pub setup_code: String,
    pub name: Option<String>,
    pub provider_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PairHueIntegrationRequest {
    pub host: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ConnectUniFiNetworkFromProtectRequest {
    pub name: Option<String>,
    pub site: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateSpaceRequest {
    pub name: String,
    pub kind: SpaceKind,
    pub parent_id: Option<SpaceId>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateRelationshipRequest {
    pub source_id: String,
    pub target_id: String,
    pub kind: RelationshipKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateTokenRequest {
    pub name: String,
    pub agent_type: String,
    pub scopes: Vec<PermissionScope>,
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BackupResponse {
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuditRecordDto {
    pub id: String,
    pub actor_label: String,
    pub transport: TransportKind,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub outcome: String,
    pub correlation_id: CorrelationId,
    pub detail: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomeKitPairingDto {
    pub controller_id: String,
    pub permissions: i32,
    pub paired_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomeKitPublishedDto {
    pub resource_id: ResourceId,
    pub aid: i32,
    pub category: i32,
    pub published: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EventsQuery {
    pub resource_id: Option<ResourceId>,
    pub correlation_id: Option<CorrelationId>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LimitQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SetTrustStateRequest {
    pub trust_state: TrustState,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SetPreferenceRequest {
    pub value: Value,
}
