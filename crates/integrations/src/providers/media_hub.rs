//! Whole-Home Media & TV Provider (Sonos Local UPnP/SOAP, Plex Media Server, Apple TV / AirPlay bridges).

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SonosSpeakerEntry {
    pub id: String,
    pub name: String,
    pub ip: String,
    #[serde(default = "default_sonos_port")]
    pub port: u16,
}

fn default_sonos_port() -> u16 {
    1400
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaWebhookPlayer {
    pub id: String,
    pub name: String,
    /// "apple_tv" | "airplay" | "tv" | "speaker"
    #[serde(default = "default_apple_tv")]
    pub player_type: String,
    pub base_url: String,
    #[serde(default)]
    pub api_token: Option<String>,
}

fn default_apple_tv() -> String {
    "apple_tv".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MediaHubConfig {
    #[serde(default)]
    pub sonos_speakers: Vec<SonosSpeakerEntry>,
    #[serde(default)]
    pub plex_url: Option<String>,
    #[serde(default)]
    pub plex_token: Option<String>,
    #[serde(default)]
    pub webhook_players: Vec<MediaWebhookPlayer>,
    /// Pause active media automatically when a doorbell rings
    #[serde(default)]
    pub pause_on_doorbell: bool,
}

pub struct MediaHubProvider {
    http: reqwest::Client,
}

impl Default for MediaHubProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaHubProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_default();
        Self { http }
    }

    fn parse_config(config: &Value) -> IntegrationResult<MediaHubConfig> {
        let cfg: MediaHubConfig = serde_json::from_value(config.clone()).map_err(|e| {
            IntegrationError::InvalidConfig(format!("invalid media_hub config: {e}"))
        })?;
        let has_plex = cfg
            .plex_url
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty());
        if cfg.sonos_speakers.is_empty() && !has_plex && cfg.webhook_players.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Configure at least one Sonos speaker IP, Plex server URL, or Apple TV/AirPlay player".into(),
            ));
        }
        Ok(cfg)
    }

    async fn sonos_soap(
        &self,
        ip: &str,
        port: u16,
        path: &str,
        service: &str,
        action: &str,
        body_inner: &str,
    ) -> IntegrationResult<String> {
        let url = format!("http://{}:{}{}", ip.trim(), port, path);
        let envelope = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action} xmlns:u="urn:schemas-upnp-org:service:{service}:1">{body_inner}</u:{action}></s:Body></s:Envelope>"#
        );
        let resp = self
            .http
            .post(&url)
            .header("Content-Type", "text/xml; charset=\"utf-8\"")
            .header(
                "SOAPACTION",
                format!("\"urn:schemas-upnp-org:service:{service}:1#{action}\""),
            )
            .body(envelope)
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(format!("Sonos {ip}: {e}")))?;
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Sonos {ip} SOAP {action} HTTP {}",
                resp.status()
            )));
        }
        resp.text()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))
    }

    async fn poll_sonos(&self, sp: &SonosSpeakerEntry) -> DiscoveredResource {
        let mut state = serde_json::Map::new();
        state.insert("provider".into(), json!("sonos"));
        state.insert("ip".into(), json!(sp.ip));
        let mut healthy = false;

        if let Ok(xml) = self
            .sonos_soap(
                &sp.ip,
                sp.port,
                "/MediaRenderer/AVTransport/Control",
                "AVTransport",
                "GetTransportInfo",
                "<InstanceID>0</InstanceID>",
            )
            .await
        {
            healthy = true;
            let raw = extract_xml_tag(&xml, "CurrentTransportState").unwrap_or_default();
            let playback = match raw.as_str() {
                "PLAYING" => "playing",
                "PAUSED_PLAYBACK" => "paused",
                _ => "stopped",
            };
            state.insert("playback_state".into(), json!(playback));
            state.insert("is_playing".into(), json!(playback == "playing"));
        }

        if let Ok(xml) = self
            .sonos_soap(
                &sp.ip,
                sp.port,
                "/MediaRenderer/RenderingControl/Control",
                "RenderingControl",
                "GetVolume",
                "<InstanceID>0</InstanceID><Channel>Master</Channel>",
            )
            .await
        {
            healthy = true;
            if let Some(v) =
                extract_xml_tag(&xml, "CurrentVolume").and_then(|s| s.parse::<u64>().ok())
            {
                state.insert("volume".into(), json!(v.min(100)));
            }
        }

        if let Ok(xml) = self
            .sonos_soap(
                &sp.ip,
                sp.port,
                "/MediaRenderer/RenderingControl/Control",
                "RenderingControl",
                "GetMute",
                "<InstanceID>0</InstanceID><Channel>Master</Channel>",
            )
            .await
            && let Some(m) = extract_xml_tag(&xml, "CurrentMute")
        {
            state.insert(
                "muted".into(),
                json!(m == "1" || m.eq_ignore_ascii_case("true")),
            );
        }

        if let Ok(xml) = self
            .sonos_soap(
                &sp.ip,
                sp.port,
                "/MediaRenderer/AVTransport/Control",
                "AVTransport",
                "GetPositionInfo",
                "<InstanceID>0</InstanceID>",
            )
            .await
            && let Some(meta_raw) = extract_xml_tag(&xml, "TrackMetaData")
        {
            let decoded = unescape_xml(&meta_raw);
            if let Some(title) = extract_xml_tag(&decoded, "dc:title")
                && !title.is_empty()
            {
                state.insert("track_title".into(), json!(title));
            }
            if let Some(artist) = extract_xml_tag(&decoded, "dc:creator")
                && !artist.is_empty()
            {
                state.insert("artist".into(), json!(artist));
            }
            if let Some(album) = extract_xml_tag(&decoded, "upnp:album")
                && !album.is_empty()
            {
                state.insert("album".into(), json!(album));
            }
        }

        state.insert("reachable".into(), json!(healthy));
        let mut metadata = BTreeMap::new();
        metadata.insert("provider".into(), json!("media_hub"));
        metadata.insert("media_backend".into(), json!("sonos"));
        metadata.insert("ip".into(), json!(sp.ip));

        DiscoveredResource {
            external_id: format!("media:sonos:{}", sp.id.trim()),
            name: sp.name.clone(),
            kind: ResourceKind::MediaPlayer,
            manufacturer: Some("Sonos".into()),
            model: Some("Sonos Speaker".into()),
            firmware_version: None,
            health: if healthy {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Unreachable
            },
            default_apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: vec![
                Capability::new(CapabilityKind::MediaPlayback).with_commands([
                    "media.play",
                    "media.pause",
                    "media.stop",
                    "media.next",
                    "media.previous",
                    "media.set_volume",
                    "media.set_mute",
                ]),
            ],
            state: Value::Object(state),
            metadata,
        }
    }

    async fn poll_plex(&self, base_url: &str, token: Option<&str>) -> Vec<DiscoveredResource> {
        let mut url = format!("{}/status/sessions", base_url.trim_end_matches('/'));
        if let Some(tok) = token
            && !tok.trim().is_empty()
        {
            url.push_str(&format!("?X-Plex-Token={}", tok.trim()));
        }
        let Ok(resp) = self
            .http
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(val) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let sessions = val
            .pointer("/MediaContainer/Metadata")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut out = Vec::new();
        if sessions.is_empty() {
            let mut metadata = BTreeMap::new();
            metadata.insert("provider".into(), json!("media_hub"));
            metadata.insert("media_backend".into(), json!("plex"));
            out.push(DiscoveredResource {
                external_id: "media:plex:server".into(),
                name: "Plex Media Server".into(),
                kind: ResourceKind::MediaPlayer,
                manufacturer: Some("Plex".into()),
                model: Some("Plex Media Server".into()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![Capability::new(CapabilityKind::MediaPlayback)],
                state: json!({
                    "reachable": true,
                    "playback_state": "idle",
                    "is_playing": false,
                    "active_sessions": 0,
                    "provider": "plex",
                }),
                metadata,
            });
            return out;
        }

        for (idx, sess) in sessions.iter().enumerate() {
            let player_name = sess
                .pointer("/Player/title")
                .and_then(Value::as_str)
                .unwrap_or("Plex Player");
            let machine_id = sess
                .pointer("/Player/machineIdentifier")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("sess-{idx}"));
            let title = sess.get("title").and_then(Value::as_str).unwrap_or("Media");
            let grandparent = sess.get("grandparentTitle").and_then(Value::as_str);
            let state_str = sess
                .pointer("/Player/state")
                .and_then(Value::as_str)
                .unwrap_or("playing");
            let mut metadata = BTreeMap::new();
            metadata.insert("provider".into(), json!("media_hub"));
            metadata.insert("media_backend".into(), json!("plex"));
            metadata.insert("machine_id".into(), json!(machine_id));

            out.push(DiscoveredResource {
                external_id: format!("media:plex:{machine_id}"),
                name: format!("Plex · {player_name}"),
                kind: ResourceKind::MediaPlayer,
                manufacturer: Some("Plex".into()),
                model: sess
                    .pointer("/Player/product")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::MediaPlayback).with_commands([
                        "media.play",
                        "media.pause",
                        "media.stop",
                    ]),
                ],
                state: json!({
                    "reachable": true,
                    "provider": "plex",
                    "playback_state": state_str,
                    "is_playing": state_str == "playing",
                    "track_title": title,
                    "artist": grandparent.unwrap_or(""),
                }),
                metadata,
            });
        }
        out
    }
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml[start..end].trim().to_string())
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

#[async_trait]
impl IntegrationProvider for MediaHubProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "media_hub".into(),
            display_name: "Whole-Home Media (Sonos · Plex · Apple TV / AirPlay)".into(),
            description: "Local Sonos UPnP/SOAP playback & volume control, Plex live sessions, and Apple TV / AirPlay playback cards with Pause-on-Doorbell automation.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "sonos_speakers": {
                        "type": "array",
                        "title": "Sonos Speakers",
                        "items": {
                            "type": "object",
                            "required": ["id", "name", "ip"],
                            "properties": {
                                "id": { "type": "string" },
                                "name": { "type": "string" },
                                "ip": { "type": "string" },
                                "port": { "type": "integer", "default": 1400 }
                            }
                        }
                    },
                    "plex_url": { "type": "string", "title": "Plex Media Server URL" },
                    "plex_token": { "type": "string", "format": "password", "title": "Plex Token" },
                    "webhook_players": { "type": "array", "title": "Webhook / AirPlay Players" },
                    "pause_on_doorbell": { "type": "boolean", "default": false, "title": "Pause Media on Doorbell Ring" }
                }
            }),
            supported_capabilities: vec![CapabilityKind::MediaPlayback],
            available_commands: vec![
                "media.play".into(),
                "media.pause".into(),
                "media.stop".into(),
                "media.next".into(),
                "media.previous".into(),
                "media.set_volume".into(),
                "media.set_mute".into(),
            ],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Save Media Hub",
                "supports_test_connection": true,
                "fields": [
                    { "key": "sonos_speakers", "label": "Sonos Speakers", "type": "json_array" },
                    { "key": "plex_url", "label": "Plex Server URL", "type": "url" },
                    { "key": "plex_token", "label": "Plex Token", "type": "password" },
                    { "key": "pause_on_doorbell", "label": "Pause on Doorbell Ring", "type": "boolean", "default": false }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "media_hub_form".into(),
                title: "Configure Sonos & Plex Media".into(),
                description: "Add local Sonos speaker IPs (port 1400) and optional Plex Media Server URL/token.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "plex_url": { "type": "string" },
                        "plex_token": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Save Media Hub" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Direct local Sonos playback, volume, mute & Now Playing track metadata".into(),
                "Plex Media Server active stream monitoring and Apple TV/AirPlay bridge controls".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "Add Sonos speaker LAN IP addresses (port 1400) or your local Plex server URL & token.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Sonos UPnP/SOAP runs 100% locally with zero cloud account required.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP".into(),
                    port: "1400".into(),
                    multicast: false,
                    target: "Local Sonos Speakers".into(),
                    purpose: "UPnP/SOAP playback state, metadata, and volume control".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP".into(),
                    port: "32400".into(),
                    multicast: false,
                    target: "Local Plex Media Server".into(),
                    purpose: "Now Playing session polling".into(),
                },
            ],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _ = Self::parse_config(config)?;
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg = Self::parse_config(config)?;
        let mut out = Vec::new();
        for sp in &cfg.sonos_speakers {
            out.push(self.poll_sonos(sp).await);
        }
        if let Some(ref plex_url) = cfg.plex_url
            && !plex_url.trim().is_empty()
        {
            out.extend(self.poll_plex(plex_url, cfg.plex_token.as_deref()).await);
        }
        for wp in &cfg.webhook_players {
            let mut metadata = BTreeMap::new();
            metadata.insert("provider".into(), json!("media_hub"));
            metadata.insert("media_backend".into(), json!(wp.player_type));
            metadata.insert("base_url".into(), json!(wp.base_url));
            out.push(DiscoveredResource {
                external_id: format!("media:webhook:{}", wp.id.trim()),
                name: wp.name.clone(),
                kind: ResourceKind::MediaPlayer,
                manufacturer: Some(if wp.player_type == "apple_tv" {
                    "Apple".into()
                } else {
                    "AirPlay".into()
                }),
                model: Some(wp.player_type.clone()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::MediaPlayback).with_commands([
                        "media.play",
                        "media.pause",
                        "media.stop",
                        "media.next",
                        "media.previous",
                        "media.set_volume",
                    ]),
                ],
                state: json!({
                    "reachable": true,
                    "provider": wp.player_type,
                    "playback_state": "idle",
                    "is_playing": false,
                }),
                metadata,
            });
        }
        Ok(out)
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                _ = interval.tick() => {
                    for sp in &cfg.sonos_speakers {
                        let res = self.poll_sonos(sp).await;
                        let _ = tx.send(ProviderEvent {
                            external_resource_id: Some(res.external_id),
                            event_type: "media.state_synced".into(),
                            state_patch: Some(res.state),
                            health: Some(res.health),
                            payload: json!({ "speaker": sp.name }),
                        }).await;
                    }
                }
            }
        }
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg = Self::parse_config(config)?;

        if let Some(sp_id) = external_resource_id.strip_prefix("media:sonos:") {
            let sp = cfg
                .sonos_speakers
                .iter()
                .find(|s| s.id.trim() == sp_id)
                .ok_or_else(|| IntegrationError::InvalidConfig("Sonos speaker not found".into()))?;
            let state_patch = match command_name {
                "media.play" => {
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/AVTransport/Control",
                        "AVTransport",
                        "Play",
                        "<InstanceID>0</InstanceID><Speed>1</Speed>",
                    )
                    .await?;
                    json!({ "playback_state": "playing", "is_playing": true })
                }
                "media.pause" => {
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/AVTransport/Control",
                        "AVTransport",
                        "Pause",
                        "<InstanceID>0</InstanceID>",
                    )
                    .await?;
                    json!({ "playback_state": "paused", "is_playing": false })
                }
                "media.stop" => {
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/AVTransport/Control",
                        "AVTransport",
                        "Stop",
                        "<InstanceID>0</InstanceID>",
                    )
                    .await?;
                    json!({ "playback_state": "stopped", "is_playing": false })
                }
                "media.next" => {
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/AVTransport/Control",
                        "AVTransport",
                        "Next",
                        "<InstanceID>0</InstanceID>",
                    )
                    .await?;
                    json!({ "action": "next" })
                }
                "media.previous" => {
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/AVTransport/Control",
                        "AVTransport",
                        "Previous",
                        "<InstanceID>0</InstanceID>",
                    )
                    .await?;
                    json!({ "action": "previous" })
                }
                "media.set_volume" => {
                    let vol = input
                        .get("volume")
                        .and_then(Value::as_u64)
                        .unwrap_or(25)
                        .min(100);
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/RenderingControl/Control",
                        "RenderingControl",
                        "SetVolume",
                        &format!("<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>{vol}</DesiredVolume>"),
                    )
                    .await?;
                    json!({ "volume": vol })
                }
                "media.set_mute" => {
                    let muted = input.get("muted").and_then(Value::as_bool).unwrap_or(true);
                    self.sonos_soap(
                        &sp.ip,
                        sp.port,
                        "/MediaRenderer/RenderingControl/Control",
                        "RenderingControl",
                        "SetMute",
                        &format!("<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>{}</DesiredMute>", if muted { 1 } else { 0 }),
                    )
                    .await?;
                    json!({ "muted": muted })
                }
                _ => {
                    return Err(IntegrationError::UnsupportedCommand(format!(
                        "Sonos does not support '{command_name}'"
                    )));
                }
            };
            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: Some(state_patch),
                output: json!({ "ok": true, "speaker": sp.name, "command": command_name }),
            });
        }

        if let Some(wp_id) = external_resource_id.strip_prefix("media:webhook:") {
            let wp = cfg
                .webhook_players
                .iter()
                .find(|w| w.id.trim() == wp_id)
                .ok_or_else(|| IntegrationError::InvalidConfig("media player not found".into()))?;
            let action = command_name.trim_start_matches("media.");
            let url = format!("{}/{}", wp.base_url.trim_end_matches('/'), action);
            let mut req = self.http.post(&url).json(input);
            if let Some(ref tok) = wp.api_token
                && !tok.trim().is_empty()
            {
                req = req.bearer_auth(tok.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(IntegrationError::Upstream(format!(
                    "media player webhook HTTP {}",
                    resp.status()
                )));
            }
            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: Some(json!({
                    "playback_state": if action == "play" { "playing" } else if action == "pause" { "paused" } else { "stopped" },
                    "is_playing": action == "play",
                })),
                output: json!({ "ok": true, "player": wp.name, "command": command_name }),
            });
        }

        Err(IntegrationError::UnsupportedCommand(format!(
            "unsupported media command '{command_name}' for {external_resource_id}"
        )))
    }
}
