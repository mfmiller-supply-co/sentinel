use std::fmt;
use std::str::FromStr;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

macro_rules! define_id {
    ($name:ident, $doc:expr) => {
        #[doc = $doc]
        #[derive(
            Debug,
            Clone,
            Copy,
            PartialEq,
            Eq,
            PartialOrd,
            Ord,
            Hash,
            Serialize,
            Deserialize,
            ToSchema,
            JsonSchema,
        )]
        #[serde(transparent)]
        pub struct $name(pub Uuid);

        impl $name {
            #[must_use]
            pub fn new() -> Self {
                Self(Uuid::now_v7())
            }

            #[must_use]
            pub const fn from_uuid(id: Uuid) -> Self {
                Self(id)
            }

            #[must_use]
            pub const fn as_uuid(&self) -> Uuid {
                self.0
            }
        }

        impl Default for $name {
            fn default() -> Self {
                Self::new()
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }

        impl FromStr for $name {
            type Err = uuid::Error;

            fn from_str(s: &str) -> Result<Self, Self::Err> {
                Ok(Self(Uuid::parse_str(s)?))
            }
        }
    };
}

define_id!(
    ResourceId,
    "Stable internal identity for any household resource."
);
define_id!(
    IntegrationInstanceId,
    "Identity of a configured integration instance."
);
define_id!(
    SpaceId,
    "Identity of a room, floor, building, network, or logical group."
);
define_id!(
    RelationshipId,
    "Identity of a directed relationship between resources or spaces."
);
define_id!(
    CommandExecutionId,
    "Identity of a canonical command execution record."
);
define_id!(EventId, "Identity of a domain event.");
define_id!(AutomationId, "Identity of an automation definition.");
define_id!(
    ActorId,
    "Identity of an authenticated user, agent, or subsystem actor."
);
define_id!(TokenId, "Identity of a revocable API or MCP access token.");
define_id!(
    CorrelationId,
    "Correlation identifier linking requests, commands, and events."
);
