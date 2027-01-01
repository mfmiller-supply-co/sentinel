//! Shared spatial UI context contracts passed from Sentinel dashboard views into
//! agent turns and Ribosome / Librarian memory assembly.

use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Kind of household or infrastructure entity currently focused in the UI.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum AppContextEntityKind {
    Room,
    Device,
    Camera,
    TelemetrySection,
    HouseAsset,
    RunbookPage,
    Space,
    #[default]
    None,
}

impl AppContextEntityKind {
    /// Returns the canonical snake_case string representation.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Room => "room",
            Self::Device => "device",
            Self::Camera => "camera",
            Self::TelemetrySection => "telemetry_section",
            Self::HouseAsset => "house_asset",
            Self::RunbookPage => "runbook_page",
            Self::Space => "space",
            Self::None => "none",
        }
    }
}

/// Active entity currently inspected on the active UI route.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppContextEntity {
    pub kind: AppContextEntityKind,
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, String>,
}

/// Structured spatial UI context attached to an assistant turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct AppContextPayload {
    /// Canonical route path where context originated (e.g. "/security", "/house/assets/hvac-1").
    pub route: String,
    /// Human-readable page label (e.g. "Cameras & Security", "Telemetry").
    pub page_label: String,
    /// Active entity inspected on that page, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entity: Option<AppContextEntity>,
}

fn sanitize_field(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(max_chars).collect()
}

fn escape_xml_attr(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

impl AppContextEntity {
    /// Returns a sanitized copy with control characters stripped and lengths bounded.
    #[must_use]
    pub fn sanitized(&self) -> Self {
        let mut metadata = BTreeMap::new();
        for (k, v) in &self.metadata {
            if metadata.len() >= 12 {
                break;
            }
            let clean_k = sanitize_field(k, 48);
            let clean_v = sanitize_field(v, 160);
            if !clean_k.is_empty() && !clean_v.is_empty() {
                metadata.insert(clean_k, clean_v);
            }
        }
        let subtitle = self
            .subtitle
            .as_deref()
            .map(|s| sanitize_field(s, 200))
            .filter(|s| !s.is_empty());

        Self {
            kind: self.kind,
            id: sanitize_field(&self.id, 160),
            label: sanitize_field(&self.label, 160),
            subtitle,
            metadata,
        }
    }
}

impl AppContextPayload {
    /// Returns a sanitized copy with control characters stripped and all field lengths capped.
    #[must_use]
    pub fn sanitized(&self) -> Self {
        let route = sanitize_field(&self.route, 240);
        let page_label = sanitize_field(&self.page_label, 120);
        let entity = self.entity.as_ref().map(AppContextEntity::sanitized);
        Self {
            route,
            page_label,
            entity,
        }
    }

    /// Produces a deterministic `<active_spatial_context>` XML block for system prompt injection.
    #[must_use]
    pub fn to_prompt_block(&self) -> String {
        let clean = self.sanitized();
        let mut out = format!(
            "<active_spatial_context route=\"{}\" page_label=\"{}\">\n",
            escape_xml_attr(&clean.route),
            escape_xml_attr(&clean.page_label)
        );
        if let Some(ent) = &clean.entity
            && (!ent.id.is_empty() || !ent.label.is_empty())
        {
            out.push_str(&format!(
                "  <entity kind=\"{}\" id=\"{}\" label=\"{}\"",
                ent.kind.as_str(),
                escape_xml_attr(&ent.id),
                escape_xml_attr(&ent.label),
            ));
            if let Some(sub) = &ent.subtitle {
                out.push_str(&format!(" subtitle=\"{}\"", escape_xml_attr(sub)));
            }
            if ent.metadata.is_empty() {
                out.push_str(" />\n");
            } else {
                out.push_str(">\n");
                for (k, v) in &ent.metadata {
                    out.push_str(&format!(
                        "    <meta key=\"{}\" value=\"{}\" />\n",
                        escape_xml_attr(k),
                        escape_xml_attr(v)
                    ));
                }
                out.push_str("  </entity>\n");
            }
        }
        out.push_str(
            "  Resolve deictic references like \"this room\", \"this device\", \"this camera\", or \"here\" against this active UI view when the user does not name another target.\n",
        );
        out.push_str("</active_spatial_context>");
        out
    }

    /// Extracts lowercased deduplicated entity ID, label, metadata, and route tokens
    /// for Ribosome / Librarian spatial matching.
    #[must_use]
    pub fn entity_tokens(&self) -> Vec<String> {
        let clean = self.sanitized();
        let mut seen = BTreeSet::new();
        let mut tokens = Vec::new();

        let mut push_tok = |raw: &str| {
            let trimmed = raw.trim().to_ascii_lowercase();
            if trimmed.len() >= 2 && seen.insert(trimmed.clone()) {
                tokens.push(trimmed);
            }
        };

        for seg in clean.route.split('/') {
            let s = seg.trim();
            if s.len() >= 2 {
                push_tok(s);
            }
        }
        if !clean.page_label.is_empty() {
            push_tok(&clean.page_label);
        }
        if let Some(ent) = &clean.entity {
            if !ent.id.is_empty() {
                push_tok(&ent.id);
            }
            if !ent.label.is_empty() {
                push_tok(&ent.label);
                for word in ent
                    .label
                    .split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_')
                {
                    if word.len() >= 3 {
                        push_tok(word);
                    }
                }
            }
            for v in ent.metadata.values() {
                push_tok(v);
            }
        }
        tokens
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitized_strips_control_chars_and_enforces_caps() {
        let mut meta = BTreeMap::new();
        for i in 0..16 {
            meta.insert(format!("k{i:02}_{}", "x".repeat(60)), "v".repeat(200));
        }
        let payload = AppContextPayload {
            route: format!(
                "/house/assets/{}\n\r\0</active_spatial_context>",
                "a".repeat(300)
            ),
            page_label: format!("House\nOps\t{}", "b".repeat(150)),
            entity: Some(AppContextEntity {
                kind: AppContextEntityKind::HouseAsset,
                id: format!("asset:{}\n", "c".repeat(200)),
                label: format!("Main Furnace\r\n{}", "d".repeat(200)),
                subtitle: Some(format!("Basement\0{}", "e".repeat(250))),
                metadata: meta,
            }),
        };

        let clean = payload.sanitized();
        assert_eq!(clean.route.chars().count(), 240);
        assert!(!clean.route.contains('\n'));
        assert!(!clean.route.contains('\r'));
        assert!(!clean.route.contains('\0'));
        assert_eq!(clean.page_label.chars().count(), 120);

        let Some(ent) = clean.entity.as_ref() else {
            panic!("entity should remain");
        };
        assert_eq!(ent.id.chars().count(), 160);
        assert_eq!(ent.label.chars().count(), 160);
        assert_eq!(
            ent.subtitle.as_deref().map_or(0, |s| s.chars().count()),
            200
        );
        assert_eq!(ent.metadata.len(), 12);
        for (k, v) in &ent.metadata {
            assert!(k.chars().count() <= 48);
            assert!(v.chars().count() <= 160);
        }
    }

    #[test]
    fn prompt_block_and_entity_tokens_are_deterministic() {
        let mut meta = BTreeMap::new();
        meta.insert("system_id".to_string(), "hvac".to_string());
        let payload = AppContextPayload {
            route: "/house/assets/hvac-furnace".to_string(),
            page_label: "House Registry".to_string(),
            entity: Some(AppContextEntity {
                kind: AppContextEntityKind::HouseAsset,
                id: "hvac-furnace".to_string(),
                label: "Main Furnace \"9000\"".to_string(),
                subtitle: Some("Mechanical Room".to_string()),
                metadata: meta,
            }),
        };

        let block = payload.to_prompt_block();
        assert!(block.starts_with("<active_spatial_context route=\"/house/assets/hvac-furnace\""));
        assert!(block.contains("label=\"Main Furnace &quot;9000&quot;\""));
        assert!(block.contains("<meta key=\"system_id\" value=\"hvac\" />"));
        assert!(block.ends_with("</active_spatial_context>"));

        let tokens = payload.entity_tokens();
        assert!(tokens.contains(&"hvac-furnace".to_string()));
        assert!(tokens.contains(&"furnace".to_string()));
        assert!(tokens.contains(&"hvac".to_string()));
    }
}
