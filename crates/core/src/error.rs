use thiserror::Error;

#[derive(Debug, Error)]
pub enum DomainError {
    #[error("resource or entity not found: {0}")]
    NotFound(String),

    #[error("validation failed: {0}")]
    Validation(String),

    #[error("authentication required: {0}")]
    Unauthorized(String),

    #[error("permission denied: {0}")]
    Forbidden(String),

    #[error("confirmation required before executing privileged command: {command}")]
    ConfirmationRequired {
        command: String,
        confirmation_token: String,
        reason: String,
    },

    #[error("conflict: {0}")]
    Conflict(String),

    #[error("resource lacks required capability: {0}")]
    CapabilityMissing(String),

    #[error("command execution timed out after {0}ms")]
    Timeout(u64),

    #[error("integration unavailable: {0}")]
    IntegrationUnavailable(String),

    #[error("internal error: {0}")]
    Internal(String),
}

pub type DomainResult<T> = Result<T, DomainError>;
