//! Native pure-Rust Hatch Rest / Rest+ / Rest 2nd Gen / Rest Mini / Restore provider.
//!
//! Authenticates with Hatch Cloud (`data.hatchbaby.com`), exchanges the Cognito OpenID token
//! for temporary AWS STS credentials, and reads/updates AWS IoT Core Device Shadows directly
//! over HTTPS signed with pure-Rust AWS SigV4 (zero Python or external SDKs required).

mod aws_mqtt;
mod catalog;
mod provider;
mod shadow;
mod types;

#[cfg(test)]
mod tests;

pub use provider::HatchRestProvider;
pub use types::HatchRestConfig;

pub(super) const HATCH_API_BASE: &str = "https://data.hatchbaby.com";
pub(super) const MAX_IOT_VAL: f64 = 65_535.0;
pub(super) const NO_COLOR_ID: i64 = 9998;
pub(super) const CUSTOM_COLOR_ID: i64 = 9999;
pub(super) const NO_SOUND_ID: i64 = 19998;
pub(super) const RIOT_FLAG_CLOCK_ON: i64 = 1 << 0;
