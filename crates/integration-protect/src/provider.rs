use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine as _;
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::sync::{Mutex, RwLock, mpsc};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, DetectionKind, ExecutionLocality,
    IntegrationDescriptor, IntegrationInstanceId, MetricValue, NativeAppleHomeSupport,
    NetworkRequirement, ResourceHealth, ResourceKind, SetupFlowDescriptor, StreamSource,
    TelemetrySample, metrics,
};
use sentinel_integrations::{
    CameraClipExport, CameraMediaProvider, CameraTimelineEvent, DiscoveredResource,
    IntegrationError, IntegrationProvider, IntegrationResult, ProviderCommandResult, ProviderEvent,
    StreamEndpoint,
};

use crate::client::{ProtectAuthMode, ProtectClient};
use crate::models::{ProtectConfig, ProtectLcdMessage, ProtectTalkbackSession, ProtectWsMessage};

fn lcd_message_to_json(msg: Option<&ProtectLcdMessage>) -> Value {
    let Some(m) = msg else {
        return Value::Null;
    };
    let msg_type = m.message_type.as_deref().unwrap_or("");
    let text = m.text.as_deref().unwrap_or("");
    if msg_type.is_empty() && text.is_empty() {
        return Value::Null;
    }
    json!({
        "type": m.message_type,
        "text": m.text,
        "reset_at": m.reset_at,
    })
}

fn find_tts_python() -> String {
    if let Ok(explicit) = std::env::var("SENTINEL_PYTHON_BIN")
        && !explicit.trim().is_empty()
    {
        return explicit;
    }
    if let Ok(home) = std::env::var("HOME") {
        let candidate = PathBuf::from(&home).join(".local/share/homeassistant-venv/bin/python");
        if candidate.exists() {
            return candidate.to_string_lossy().into_owned();
        }
    }
    "python3".to_string()
}

fn sanitize_tts_voice(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("en-US-AndrewNeural") {
        "en-US-AriaNeural" => "en-US-AriaNeural",
        "en-US-GuyNeural" => "en-US-GuyNeural",
        "en-US-JennyNeural" => "en-US-JennyNeural",
        "en-US-EmmaNeural" => "en-US-EmmaNeural",
        "en-US-BrianNeural" => "en-US-BrianNeural",
        _ => "en-US-AndrewNeural",
    }
}

async fn synthesize_tts_mp3(text: &str, voice: &str, out_path: &Path) -> IntegrationResult<()> {
    let py = find_tts_python();
    let out_str = out_path.to_string_lossy().into_owned();
    let output = tokio::process::Command::new(&py)
        .args([
            "-m",
            "edge_tts",
            "--voice",
            voice,
            "--text",
            text,
            "--write-media",
            &out_str,
        ])
        .output()
        .await
        .map_err(|e| {
            IntegrationError::Upstream(format!("failed to invoke edge_tts ({py}): {e}"))
        })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(IntegrationError::Upstream(format!(
            "edge_tts failed ({}): {}",
            output.status,
            stderr.trim()
        )));
    }
    Ok(())
}

async fn stream_audio_to_talkback(
    audio_path: &Path,
    session: &ProtectTalkbackSession,
) -> IntegrationResult<()> {
    let codec = session
        .codec
        .as_deref()
        .unwrap_or("opus")
        .to_ascii_lowercase();
    let sample_rate = session.sampling_rate.unwrap_or(24_000).to_string();
    let audio_str = audio_path.to_string_lossy().into_owned();

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-re".into(),
        "-i".into(),
        audio_str,
        "-vn".into(),
        "-map".into(),
        "0:a:0".into(),
    ];

    if codec.contains("opus") {
        args.extend([
            "-c:a".into(),
            "libopus".into(),
            "-ac".into(),
            "1".into(),
            "-ar".into(),
            sample_rate,
            "-b:a".into(),
            "24k".into(),
            "-application".into(),
            "voip".into(),
            "-f".into(),
            "rtp".into(),
            session.url.clone(),
        ]);
    } else {
        let fmt = if session.url.starts_with("udp://") {
            "adts"
        } else {
            "rtp"
        };
        args.extend([
            "-c:a".into(),
            "aac".into(),
            "-ac".into(),
            "1".into(),
            "-ar".into(),
            sample_rate,
            "-b:a".into(),
            "32k".into(),
            "-f".into(),
            fmt.into(),
            session.url.clone(),
        ]);
    }

    let output = tokio::process::Command::new("ffmpeg")
        .args(&args)
        .output()
        .await
        .map_err(|e| IntegrationError::Upstream(format!("failed to invoke ffmpeg: {e}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(IntegrationError::Upstream(format!(
            "ffmpeg talkback failed ({}): {}",
            output.status,
            stderr.trim()
        )));
    }
    Ok(())
}

struct CachedClient {
    config_fingerprint: String,
    client: Arc<ProtectClient>,
}

struct CachedSnapshot {
    bytes: Vec<u8>,
    fetched_at: Instant,
}

struct CachedClip {
    bytes: Vec<u8>,
    fetched_at: Instant,
}

type SnapshotKey = (IntegrationInstanceId, String);

#[derive(Default)]
struct ProtectSessionPool {
    login_lock: Mutex<()>,
    clients: RwLock<HashMap<IntegrationInstanceId, CachedClient>>,
    snapshots: RwLock<HashMap<SnapshotKey, CachedSnapshot>>,
    snapshot_inflight: Mutex<HashSet<SnapshotKey>>,
    snapshot_locks: Mutex<HashMap<SnapshotKey, Arc<Mutex<()>>>>,
    rtsp_urls: RwLock<HashMap<SnapshotKey, (String, Instant)>>,
    clips: RwLock<HashMap<(IntegrationInstanceId, String, i64, i64), CachedClip>>,
}

impl ProtectSessionPool {
    fn fingerprint(cfg: &ProtectConfig) -> String {
        format!(
            "{}|{}|{}|{}",
            cfg.host,
            cfg.username.as_deref().unwrap_or(""),
            cfg.password.as_deref().unwrap_or(""),
            cfg.api_key.as_deref().unwrap_or("")
        )
    }

    async fn get_client(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &ProtectConfig,
    ) -> IntegrationResult<Arc<ProtectClient>> {
        let fp = Self::fingerprint(cfg);
        if let Some(existing) = self.clients.read().await.get(&instance_id)
            && existing.config_fingerprint == fp
        {
            return Ok(existing.client.clone());
        }
        // Single-flight login guard so concurrent snapshot/stream requests never stampede /api/auth/login
        let _guard = self.login_lock.lock().await;
        if let Some(existing) = self.clients.read().await.get(&instance_id)
            && existing.config_fingerprint == fp
        {
            return Ok(existing.client.clone());
        }
        let client = Arc::new(ProtectClient::connect(cfg).await?);
        self.clients.write().await.insert(
            instance_id,
            CachedClient {
                config_fingerprint: fp,
                client: client.clone(),
            },
        );
        Ok(client)
    }

    async fn invalidate(&self, instance_id: IntegrationInstanceId) {
        self.clients.write().await.remove(&instance_id);
    }
}

#[derive(Clone, Default)]
pub struct UniFiProtectProvider {
    pool: Arc<ProtectSessionPool>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl UniFiProtectProvider {
    #[must_use]
    pub fn new() -> Self {
        Self {
            pool: Arc::new(ProtectSessionPool::default()),
            telemetry_sink: Arc::new(std::sync::RwLock::new(None)),
        }
    }

    fn emit_telemetry(&self, sample: TelemetrySample) {
        if let Ok(guard) = self.telemetry_sink.read()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.try_send(sample);
        }
    }

    fn parse_camera_id(external_resource_id: &str) -> IntegrationResult<&str> {
        let (_, raw_id) = external_resource_id
            .split_once(':')
            .ok_or_else(|| IntegrationError::InvalidConfig("expected camera:<id>".into()))?;
        if raw_id.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "camera external_id cannot be empty".into(),
            ));
        }
        Ok(raw_id)
    }

    fn normalize_lens_id(lens_id: &str) -> IntegrationResult<&'static str> {
        let trimmed = lens_id.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("main") {
            Ok("main")
        } else if trimmed.eq_ignore_ascii_case("package") {
            Ok("package")
        } else {
            Err(IntegrationError::UnsupportedCommand(format!(
                "unsupported camera lens '{trimmed}' for unifi_protect"
            )))
        }
    }

    async fn fetch_snapshot_cached(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        raw_id: &str,
        package_lens: bool,
    ) -> IntegrationResult<Vec<u8>> {
        let cache_key = if package_lens {
            (instance_id, format!("pkg:{raw_id}"))
        } else {
            (instance_id, raw_id.to_string())
        };

        let mut stale_fallback: Option<Vec<u8>> = None;
        if let Some(cached) = self.pool.snapshots.read().await.get(&cache_key) {
            let age = cached.fetched_at.elapsed();
            if age < Duration::from_secs(4) {
                return Ok(cached.bytes.clone());
            }
            if age < Duration::from_secs(300) {
                let bytes = cached.bytes.clone();
                let should_spawn = {
                    let mut inflight = self.pool.snapshot_inflight.lock().await;
                    inflight.insert(cache_key.clone())
                };
                if should_spawn {
                    let pool = self.pool.clone();
                    let cfg_clone = config.clone();
                    let raw_owned = raw_id.to_string();
                    let key_owned = cache_key.clone();
                    tokio::spawn(async move {
                        if let Ok(cfg) = Self::parse_config(&cfg_clone)
                            && let Ok(client) = pool.get_client(instance_id, &cfg).await
                        {
                            let first = if package_lens {
                                client.fetch_camera_package_snapshot(&raw_owned).await
                            } else {
                                client.fetch_camera_snapshot(&raw_owned).await
                            };
                            let res = match first {
                                Ok(b) => Ok(b),
                                Err(IntegrationError::AuthFailed(_)) => {
                                    pool.invalidate(instance_id).await;
                                    match pool.get_client(instance_id, &cfg).await {
                                        Ok(fresh) => {
                                            if package_lens {
                                                fresh
                                                    .fetch_camera_package_snapshot(&raw_owned)
                                                    .await
                                            } else {
                                                fresh.fetch_camera_snapshot(&raw_owned).await
                                            }
                                        }
                                        Err(e) => Err(e),
                                    }
                                }
                                Err(e) => Err(e),
                            };
                            if let Ok(fresh_bytes) = res {
                                pool.snapshots.write().await.insert(
                                    key_owned.clone(),
                                    CachedSnapshot {
                                        bytes: fresh_bytes,
                                        fetched_at: Instant::now(),
                                    },
                                );
                            }
                        }
                        pool.snapshot_inflight.lock().await.remove(&key_owned);
                    });
                }
                return Ok(bytes);
            }
            if age < Duration::from_secs(900) {
                stale_fallback = Some(cached.bytes.clone());
            }
        }

        let key_lock = {
            let mut locks = self.pool.snapshot_locks.lock().await;
            locks
                .entry(cache_key.clone())
                .or_insert_with(|| Arc::new(Mutex::new(())))
                .clone()
        };
        let _guard = key_lock.lock().await;

        if let Some(cached) = self.pool.snapshots.read().await.get(&cache_key)
            && cached.fetched_at.elapsed() < Duration::from_secs(15)
        {
            return Ok(cached.bytes.clone());
        }

        let cfg = Self::parse_config(config)?;
        let fetch_res = async {
            let client = self.pool.get_client(instance_id, &cfg).await?;
            let first = if package_lens {
                client.fetch_camera_package_snapshot(raw_id).await
            } else {
                client.fetch_camera_snapshot(raw_id).await
            };
            match first {
                Ok(b) => Ok(b),
                Err(IntegrationError::AuthFailed(_)) => {
                    self.pool.invalidate(instance_id).await;
                    let fresh = self.pool.get_client(instance_id, &cfg).await?;
                    if package_lens {
                        fresh.fetch_camera_package_snapshot(raw_id).await
                    } else {
                        fresh.fetch_camera_snapshot(raw_id).await
                    }
                }
                Err(e) => Err(e),
            }
        }
        .await;

        match fetch_res {
            Ok(bytes) => {
                self.pool.snapshots.write().await.insert(
                    cache_key,
                    CachedSnapshot {
                        bytes: bytes.clone(),
                        fetched_at: Instant::now(),
                    },
                );
                Ok(bytes)
            }
            Err(err) => {
                if let Some(fallback) = stale_fallback {
                    tracing::warn!(
                        camera_id = raw_id,
                        package_lens,
                        error = %err,
                        "Protect snapshot refresh failed; serving stale cached frame"
                    );
                    return Ok(fallback);
                }
                Err(err)
            }
        }
    }

    async fn find_covering_cached_clip(
        &self,
        instance_id: IntegrationInstanceId,
        raw_id: &str,
        ts_ms: i64,
    ) -> Option<(i64, Vec<u8>)> {
        let map = self.pool.clips.read().await;
        for ((inst, cam_id, start, end), clip) in map.iter() {
            if *inst == instance_id
                && cam_id == raw_id
                && ts_ms >= *start
                && ts_ms <= *end
                && clip.fetched_at.elapsed() < Duration::from_secs(90)
                && !clip.bytes.is_empty()
            {
                return Some((*start, clip.bytes.clone()));
            }
        }
        None
    }

    async fn export_camera_clip_bytes(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        raw_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> IntegrationResult<Vec<u8>> {
        let key = (instance_id, raw_id.to_string(), start_ms, end_ms);
        if let Some(hit) = self.pool.clips.read().await.get(&key)
            && hit.fetched_at.elapsed() < Duration::from_secs(90)
        {
            return Ok(hit.bytes.clone());
        }
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        let bytes = match client.export_camera_clip(raw_id, start_ms, end_ms).await {
            Ok(b) => b,
            Err(IntegrationError::AuthFailed(_)) => {
                self.pool.invalidate(instance_id).await;
                let fresh = self.pool.get_client(instance_id, &cfg).await?;
                fresh.export_camera_clip(raw_id, start_ms, end_ms).await?
            }
            Err(e) => return Err(e),
        };
        let mut map = self.pool.clips.write().await;
        // Evict stale or excess cached clips (keep at most 6 recent clips in RAM for instant Range scrubbing)
        map.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(90));
        if map.len() >= 6
            && let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        }
        map.insert(
            key,
            CachedClip {
                bytes: bytes.clone(),
                fetched_at: Instant::now(),
            },
        );
        Ok(bytes)
    }

    fn parse_config(config: &Value) -> IntegrationResult<ProtectConfig> {
        let parsed: ProtectConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if parsed.host.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "host cannot be empty".into(),
            ));
        }
        let has_key = parsed
            .api_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        let has_login = parsed
            .username
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty())
            && parsed.password.as_deref().is_some_and(|p| !p.is_empty());
        if !has_key && !has_login {
            return Err(IntegrationError::InvalidConfig(
                "provide either local username+password or a local Integration API key".into(),
            ));
        }
        Ok(parsed)
    }

    fn map_health(state: &str) -> ResourceHealth {
        match state.to_ascii_uppercase().as_str() {
            "CONNECTED" => ResourceHealth::Healthy,
            "CONNECTING" => ResourceHealth::Degraded,
            "DISCONNECTED" => ResourceHealth::Unreachable,
            _ => ResourceHealth::Unknown,
        }
    }
}

#[async_trait]
impl IntegrationProvider for UniFiProtectProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "unifi_protect".to_string(),
            display_name: "UniFi Protect".to_string(),
            description: "Local UniFi Protect adapter supporting local UniFi OS username/password sessions and official Integration API v1 keys for cameras, doorbells, floodlights, smart sensors, chimes, and NVR health.".to_string(),
            config_schema: json!({
                "type": "object",
                "required": ["host"],
                "properties": {
                    "host": {
                        "type": "string",
                        "title": "Controller URL",
                        "description": "Local UniFi OS controller URL (e.g. https://192.168.1.1)"
                    },
                    "username": {
                        "type": "string",
                        "title": "Local Admin Username",
                        "description": "Dedicated local-only UniFi OS admin username"
                    },
                    "password": {
                        "type": "string",
                        "title": "Local Admin Password",
                        "format": "password"
                    },
                    "api_key": {
                        "type": "string",
                        "title": "Local API Key",
                        "format": "password",
                        "description": "Optional local Protect Integration API v1 key (X-API-Key)"
                    },
                    "accept_invalid_certs": {
                        "type": "boolean",
                        "default": true,
                        "title": "Accept self-signed local TLS certificate"
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Streamable,
                CapabilityKind::Recordable,
                CapabilityKind::MotionSensing,
                CapabilityKind::Doorbell,
                CapabilityKind::MultiLens,
                CapabilityKind::TwoWayAudio,
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::Floodlight,
                CapabilityKind::ContactSensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::LightSensing,
                CapabilityKind::BatteryMonitoring,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::Chime,
                CapabilityKind::HealthReporting,
                CapabilityKind::StorageMonitoring,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "camera.set_status_led".into(),
                "camera.set_hdr".into(),
                "camera.set_privacy".into(),
                "camera.set_lcd_message".into(),
                "camera.speak".into(),
                "camera.set_speaker_volume".into(),
                "chime.set_volume".into(),
            ],
            ui_schema: json!({
                "category": "network_security",
                "submit_label": "Connect UniFi Protect",
                "supports_test_connection": true,
                "fields": [
                    { "key": "host", "label": "Controller URL", "type": "text", "required": true, "placeholder": "https://192.168.1.1" },
                    { "key": "username", "label": "Local Admin Username", "type": "text" },
                    { "key": "password", "label": "Local Admin Password", "type": "password" },
                    { "key": "api_key", "label": "Local API Key", "type": "password" },
                    { "key": "accept_invalid_certs", "label": "Accept self-signed local TLS certificate", "type": "boolean", "default": true }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "unifi_protect_form".into(),
                title: "Connect UniFi Protect".into(),
                description: "Authenticate locally with your UniFi OS Console using a dedicated local non-SSO admin account or Protect Integration API v1 key.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["host"],
                    "properties": {
                        "host": { "type": "string" },
                        "username": { "type": "string" },
                        "password": { "type": "string", "format": "password" },
                        "api_key": { "type": "string", "format": "password" },
                        "accept_invalid_certs": { "type": "boolean", "default": true }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect UniFi Protect" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "NVR health, cameras, doorbells, floodlights, smart sensors, chimes".into(),
                "Live JPEG snapshots, RTSPS provisioning, motion & smart detections".into(),
                "Camera HDR/LED/OSD controls, floodlight dimming, automation triggers, MCP tools".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "IP Cameras (RTP/SRTP live video + snapshots + HomeKit Secure Video pipeline)".into(),
                "Doorbell programmable switch + motion/smart detection sensors".into(),
                "Floodlights (Lightbulb + brightness), Contact/Temp/Humidity/Light/Battery sensors".into(),
            ],
            vendor_app_dependencies: vec![
                "Initial device adoption, firmware updates, and disk formatting remain in UniFi OS console; daily monitoring and control require zero vendor apps.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Supports both local UniFi OS session auth and official Integration API v1 over local LAN; two-way talkback and fMP4 low-latency frames live in an isolated private-protocol boundary.".into(),
                "Real Apple Home Hub hardware acceptance testing is tracked separately in docs/unifi-protect-parity.md.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP/HTTPS + WSS".into(),
                    port: "443".into(),
                    multicast: false,
                    target: "UniFi OS Controller VLAN".into(),
                    purpose: "Protect local discovery, controls, snapshots, and real-time events".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP/RTSPS".into(),
                    port: "7441".into(),
                    multicast: false,
                    target: "UniFi OS Controller VLAN".into(),
                    purpose: "Live video & HomeKit Secure Video media ingestion".into(),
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
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        let bootstrap = match client.fetch_bootstrap().await {
            Ok(b) => b,
            Err(IntegrationError::AuthFailed(_)) => {
                self.pool.invalidate(instance_id).await;
                let fresh = self.pool.get_client(instance_id, &cfg).await?;
                fresh.fetch_bootstrap().await?
            }
            Err(e) => return Err(e),
        };
        let mut discovered = Vec::new();

        let saved_lcd_messages: Vec<String> = bootstrap
            .nvr
            .as_ref()
            .and_then(|n| n.doorbells.as_ref())
            .and_then(|d| d.get("customMessages"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        if let Some(nvr) = bootstrap.nvr {
            let nvr_ext_id = format!("nvr:{}", nvr.id);
            let mut nvr_caps = vec![
                Capability::new(CapabilityKind::HealthReporting),
                Capability::new(CapabilityKind::StorageMonitoring),
            ];
            let mut nvr_state = serde_json::Map::new();
            nvr_state.insert("online".into(), json!(true));
            nvr_state.insert("saved_lcd_messages".into(), json!(saved_lcd_messages));
            if let Some(w) = nvr.power_w.filter(|w| w.is_finite() && *w >= 0.0) {
                nvr_caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                nvr_state.insert("power_w".into(), json!(w));
                self.emit_telemetry(
                    TelemetrySample::new("unifi_protect", metrics::POWER_W, MetricValue::Number(w))
                        .with_unit("W")
                        .with_integration_instance_id(instance_id.as_uuid())
                        .with_tag("external_id", nvr_ext_id.clone()),
                );
            }
            discovered.push(DiscoveredResource {
                external_id: nvr_ext_id,
                name: nvr.name,
                kind: ResourceKind::HouseholdService,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UniFi Protect NVR".into()),
                firmware_version: nvr.version.or(nvr.firmware_version),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: nvr_caps,
                state: Value::Object(nvr_state),
                metadata: BTreeMap::from([("protect_type".into(), json!("nvr"))]),
            });
        }

        for cam in bootstrap.cameras {
            let features = cam.feature_flags.clone().unwrap_or_default();
            let is_doorbell = features.has_chime
                || features.has_lcd_screen
                || cam
                    .device_type
                    .as_deref()
                    .is_some_and(|t| t.to_ascii_lowercase().contains("doorbell"));
            let has_lcd_screen = features.has_lcd_screen || is_doorbell;
            let has_speaker = features.has_speaker || is_doorbell;
            let has_package_camera = features.has_package_camera
                || cam.channels.len() > 3
                || cam
                    .channels
                    .iter()
                    .any(|c| c.id == 3 || c.name.to_ascii_lowercase().contains("package"));

            let mut caps = vec![
                Capability::new(CapabilityKind::Streamable).with_commands([
                    "camera.set_status_led",
                    "camera.set_hdr",
                    "camera.set_ir_mode",
                    "camera.set_privacy",
                ]),
                Capability::new(CapabilityKind::Recordable),
                Capability::new(CapabilityKind::MotionSensing)
                    .with_events(["motion.detected", "smart.detected"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            if is_doorbell {
                caps.push(
                    Capability::new(CapabilityKind::Doorbell)
                        .with_commands(["camera.set_lcd_message"])
                        .with_events(["doorbell.ring", "doorbell.lcd_message_changed"]),
                );
            }
            if has_speaker {
                caps.push(
                    Capability::new(CapabilityKind::TwoWayAudio)
                        .with_commands(["camera.speak", "camera.set_speaker_volume"]),
                );
            }
            if has_package_camera {
                caps.push(Capability::new(CapabilityKind::MultiLens));
            }

            let cam_ext_id = format!("camera:{}", cam.id);
            let cam_power_w = cam
                .power_w
                .or_else(|| {
                    cam.wired_connection_state
                        .as_ref()
                        .and_then(|w| w.poe_power)
                })
                .filter(|w| w.is_finite() && *w >= 0.0);

            let mut cam_state = serde_json::Map::new();
            cam_state.insert(
                "online".into(),
                json!(cam.state.eq_ignore_ascii_case("CONNECTED")),
            );
            cam_state.insert("motion_detected".into(), json!(cam.is_motion_detected));
            cam_state.insert("mic_enabled".into(), json!(cam.is_mic_enabled));
            cam_state.insert("hdr".into(), json!(cam.hdr_type));
            cam_state.insert(
                "ir_led_mode".into(),
                json!(
                    cam.isp_settings
                        .as_ref()
                        .and_then(|s| s.ir_led_mode.as_deref())
                        .unwrap_or("auto")
                ),
            );
            cam_state.insert(
                "privacy_mode".into(),
                json!(cam.privacy_mode.unwrap_or(false)),
            );
            cam_state.insert(
                "status_led".into(),
                json!(cam.led_settings.as_ref().is_some_and(|l| l.is_enabled)),
            );
            cam_state.insert(
                "smart_detect_types".into(),
                json!(features.smart_detect_types),
            );
            cam_state.insert("has_package_camera".into(), json!(has_package_camera));
            cam_state.insert("has_lcd_screen".into(), json!(has_lcd_screen));
            cam_state.insert("has_speaker".into(), json!(has_speaker));
            cam_state.insert(
                "speaker_volume".into(),
                json!(cam.speaker_settings.as_ref().map_or(80, |s| s.volume)),
            );
            cam_state.insert(
                "lcd_message".into(),
                lcd_message_to_json(cam.lcd_message.as_ref()),
            );
            cam_state.insert(
                "saved_lcd_messages".into(),
                if has_lcd_screen {
                    json!(saved_lcd_messages)
                } else {
                    json!([])
                },
            );
            if let Some(w) = cam_power_w {
                caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                cam_state.insert("power_w".into(), json!(w));
                cam_state.insert("poe_power_w".into(), json!(w));
                self.emit_telemetry(
                    TelemetrySample::new("unifi_protect", metrics::POWER_W, MetricValue::Number(w))
                        .with_unit("W")
                        .with_integration_instance_id(instance_id.as_uuid())
                        .with_tag("external_id", cam_ext_id.clone()),
                );
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::POE_POWER_W,
                        MetricValue::Number(w),
                    )
                    .with_unit("W")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", cam_ext_id.clone()),
                );
            }

            let mut metadata = BTreeMap::from([
                ("protect_id".into(), json!(cam.id)),
                ("protect_type".into(), json!("camera")),
                ("hksv_supported".into(), json!(true)),
                ("has_package_camera".into(), json!(has_package_camera)),
                ("has_lcd_screen".into(), json!(has_lcd_screen)),
                ("has_speaker".into(), json!(has_speaker)),
            ]);
            if has_package_camera {
                metadata.insert(
                    "lenses".into(),
                    json!([
                        { "id": "main", "label": "Main Camera", "default": true },
                        { "id": "package", "label": "Package Camera", "default": false }
                    ]),
                );
            }

            discovered.push(DiscoveredResource {
                external_id: cam_ext_id,
                name: cam.name,
                kind: if is_doorbell {
                    ResourceKind::Doorbell
                } else {
                    ResourceKind::Camera
                },
                manufacturer: Some("Ubiquiti".into()),
                model: cam.device_type.or(cam.model_key),
                firmware_version: cam.firmware_version,
                health: Self::map_health(&cam.state),
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: Value::Object(cam_state),
                metadata,
            });
        }

        for light in bootstrap.lights {
            let brightness = light
                .light_device_settings
                .as_ref()
                .map(|s| (u32::from(s.led_level) * 100) / 6)
                .unwrap_or(100);
            let light_ext_id = format!("light:{}", light.id);
            let mut light_caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
                Capability::new(CapabilityKind::Floodlight),
                Capability::new(CapabilityKind::MotionSensing).with_events(["motion.detected"]),
            ];
            let mut light_state = serde_json::Map::new();
            light_state.insert(
                "online".into(),
                json!(light.state.eq_ignore_ascii_case("CONNECTED")),
            );
            light_state.insert("on".into(), json!(light.is_light_on));
            light_state.insert("brightness".into(), json!(brightness));
            light_state.insert(
                "motion_detected".into(),
                json!(light.is_pir_motion_detected),
            );
            if let Some(w) = light.power_w.filter(|w| w.is_finite() && *w >= 0.0) {
                light_caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                light_state.insert("power_w".into(), json!(w));
                light_state.insert("poe_power_w".into(), json!(w));
                self.emit_telemetry(
                    TelemetrySample::new("unifi_protect", metrics::POWER_W, MetricValue::Number(w))
                        .with_unit("W")
                        .with_integration_instance_id(instance_id.as_uuid())
                        .with_tag("external_id", light_ext_id.clone()),
                );
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::POE_POWER_W,
                        MetricValue::Number(w),
                    )
                    .with_unit("W")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", light_ext_id.clone()),
                );
            }
            discovered.push(DiscoveredResource {
                external_id: light_ext_id,
                name: light.name,
                kind: ResourceKind::Floodlight,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UP Floodlight".into()),
                firmware_version: light.firmware_version,
                health: Self::map_health(&light.state),
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: light_caps,
                state: Value::Object(light_state),
                metadata: BTreeMap::from([
                    ("protect_id".into(), json!(light.id)),
                    ("protect_type".into(), json!("light")),
                ]),
            });
        }

        for sensor in bootstrap.sensors {
            let mut caps = vec![
                Capability::new(CapabilityKind::MotionSensing).with_events(["motion.detected"]),
                Capability::new(CapabilityKind::BatteryMonitoring),
            ];
            if sensor.is_opened.is_some() {
                caps.push(
                    Capability::new(CapabilityKind::ContactSensing)
                        .with_events(["contact.changed"]),
                );
            }
            let sensor_ext_id = format!("sensor:{}", sensor.id);
            let temp_c = sensor
                .stats
                .as_ref()
                .and_then(|s| s.temperature.as_ref())
                .and_then(|v| v.value);
            let humidity_pct = sensor
                .stats
                .as_ref()
                .and_then(|s| s.humidity.as_ref())
                .and_then(|v| v.value);
            let light_lux = sensor
                .stats
                .as_ref()
                .and_then(|s| s.light.as_ref())
                .and_then(|v| v.value);
            let battery_pct = sensor.battery_status.as_ref().and_then(|b| b.percentage);

            if temp_c.is_some() {
                caps.push(Capability::new(CapabilityKind::TemperatureSensing));
            }
            if humidity_pct.is_some() {
                caps.push(Capability::new(CapabilityKind::HumiditySensing));
            }
            if light_lux.is_some() {
                caps.push(Capability::new(CapabilityKind::LightSensing));
            }

            if let Some(c) = temp_c.filter(|v| v.is_finite()) {
                let temp_f = ((c * 9.0 / 5.0 + 32.0) * 10.0).round() / 10.0;
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::TEMP_F,
                        MetricValue::Number(temp_f),
                    )
                    .with_unit("degF")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", sensor_ext_id.clone()),
                );
            }
            if let Some(h) = humidity_pct.filter(|v| v.is_finite()) {
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::HUMIDITY_PCT,
                        MetricValue::Number(h),
                    )
                    .with_unit("%")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", sensor_ext_id.clone()),
                );
            }
            if let Some(b) = battery_pct {
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::BATTERY_PCT,
                        MetricValue::Number(f64::from(b)),
                    )
                    .with_unit("%")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", sensor_ext_id.clone()),
                );
            }

            discovered.push(DiscoveredResource {
                external_id: sensor_ext_id,
                name: sensor.name,
                kind: ResourceKind::Sensor,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UP Sense".into()),
                firmware_version: sensor.firmware_version,
                health: Self::map_health(&sensor.state),
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: json!({
                    "online": sensor.state.eq_ignore_ascii_case("CONNECTED"),
                    "open": sensor.is_opened,
                    "motion_detected": sensor.is_motion_detected,
                    "battery_pct": battery_pct,
                    "temperature_c": temp_c,
                    "humidity_pct": humidity_pct,
                    "light_lux": light_lux,
                }),
                metadata: BTreeMap::from([
                    ("protect_id".into(), json!(sensor.id)),
                    ("protect_type".into(), json!("sensor")),
                ]),
            });
        }

        for chime in bootstrap.chimes {
            let chime_ext_id = format!("chime:{}", chime.id);
            let mut chime_caps =
                vec![Capability::new(CapabilityKind::Chime).with_commands(["chime.set_volume"])];
            let mut chime_state = serde_json::Map::new();
            chime_state.insert(
                "online".into(),
                json!(chime.state.eq_ignore_ascii_case("CONNECTED")),
            );
            chime_state.insert("volume".into(), json!(chime.volume));
            if let Some(w) = chime.power_w.filter(|w| w.is_finite() && *w >= 0.0) {
                chime_caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                chime_state.insert("power_w".into(), json!(w));
                chime_state.insert("poe_power_w".into(), json!(w));
                self.emit_telemetry(
                    TelemetrySample::new("unifi_protect", metrics::POWER_W, MetricValue::Number(w))
                        .with_unit("W")
                        .with_integration_instance_id(instance_id.as_uuid())
                        .with_tag("external_id", chime_ext_id.clone()),
                );
                self.emit_telemetry(
                    TelemetrySample::new(
                        "unifi_protect",
                        metrics::POE_POWER_W,
                        MetricValue::Number(w),
                    )
                    .with_unit("W")
                    .with_integration_instance_id(instance_id.as_uuid())
                    .with_tag("external_id", chime_ext_id.clone()),
                );
            }
            discovered.push(DiscoveredResource {
                external_id: chime_ext_id,
                name: chime.name,
                kind: ResourceKind::Chime,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UP Chime".into()),
                firmware_version: chime.firmware_version,
                health: Self::map_health(&chime.state),
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: chime_caps,
                state: Value::Object(chime_state),
                metadata: BTreeMap::from([
                    ("protect_id".into(), json!(chime.id)),
                    ("protect_type".into(), json!("chime")),
                ]),
            });
        }

        Ok(discovered)
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;

        if client.mode() == ProtectAuthMode::LocalSession {
            let mut ticker = tokio::time::interval(Duration::from_secs(2));
            let mut prev_motion: HashMap<String, bool> = HashMap::new();
            let mut prev_ring: HashMap<String, Option<i64>> = HashMap::new();
            let mut prev_lcd: HashMap<String, Option<ProtectLcdMessage>> = HashMap::new();
            let mut prev_lights: HashMap<String, bool> = HashMap::new();
            let mut prev_contact: HashMap<String, Option<bool>> = HashMap::new();
            let mut seen_smart_events: HashSet<String> = HashSet::new();
            let mut seeded_smart = false;
            let mut smart_poll_tick: u64 = 0;
            loop {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = ticker.tick() => {
                        let boot = match client.fetch_bootstrap().await {
                            Ok(b) => b,
                            Err(IntegrationError::AuthFailed(_)) => {
                                self.pool.invalidate(instance_id).await;
                                return Err(IntegrationError::AuthFailed("Protect session expired".into()));
                            }
                            Err(e) => return Err(e),
                        };
                        let cam_names: HashMap<String, String> = boot
                            .cameras
                            .iter()
                            .map(|c| (c.id.clone(), c.name.clone()))
                            .collect();
                        for cam in boot.cameras {
                            let was_ring = prev_ring.insert(cam.id.clone(), cam.last_ring);
                            if let Some(prev_ts) = was_ring
                                && cam.last_ring.is_some()
                                && cam.last_ring != prev_ts
                            {
                                let ext_id = format!("camera:{}", cam.id);
                                let kind_str = DetectionKind::Ring.as_str();
                                let ev = ProviderEvent {
                                    external_resource_id: Some(ext_id.clone()),
                                    event_type: "doorbell.ring".into(),
                                    state_patch: Some(json!({
                                        "last_ring_at": chrono::Utc::now().to_rfc3339(),
                                        "detection_kind": kind_str,
                                    })),
                                    health: Some(Self::map_health(&cam.state)),
                                    payload: json!({
                                        "camera": cam.name,
                                        "resource_name": cam.name,
                                        "last_ring": cam.last_ring,
                                        "detection_kind": kind_str,
                                        "detection_kinds": [kind_str],
                                    }),
                                };
                                self.emit_telemetry(
                                    TelemetrySample::new(
                                        "unifi_protect",
                                        metrics::CAMERA_DETECTION_COUNT,
                                        MetricValue::Number(1.0),
                                    )
                                    .with_integration_instance_id(instance_id.as_uuid())
                                    .with_tag("external_id", ext_id)
                                    .with_tag("detection_kind", kind_str),
                                );
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                            let was = prev_motion.insert(cam.id.clone(), cam.is_motion_detected);
                            if was.is_some_and(|w| w != cam.is_motion_detected) {
                                let ext_id = format!("camera:{}", cam.id);
                                let detection_label = if cam.is_motion_detected {
                                    DetectionKind::Motion.as_str()
                                } else {
                                    "none"
                                };
                                let detection_kinds: Vec<&str> = if cam.is_motion_detected {
                                    vec![DetectionKind::Motion.as_str()]
                                } else {
                                    Vec::new()
                                };
                                let ev = ProviderEvent {
                                    external_resource_id: Some(ext_id.clone()),
                                    event_type: "motion.detected".into(),
                                    state_patch: Some(json!({
                                        "motion_detected": cam.is_motion_detected,
                                        "detection_kind": detection_label,
                                    })),
                                    health: Some(Self::map_health(&cam.state)),
                                    payload: json!({
                                        "motion": cam.is_motion_detected,
                                        "camera": cam.name,
                                        "resource_name": cam.name,
                                        "start_ms": cam.last_motion,
                                        "detection_kind": detection_label,
                                        "detection_kinds": detection_kinds,
                                    }),
                                };
                                if cam.is_motion_detected {
                                    self.emit_telemetry(
                                        TelemetrySample::new(
                                            "unifi_protect",
                                            metrics::CAMERA_DETECTION_COUNT,
                                            MetricValue::Number(1.0),
                                        )
                                        .with_integration_instance_id(instance_id.as_uuid())
                                        .with_tag("external_id", ext_id)
                                        .with_tag("detection_kind", DetectionKind::Motion.as_str()),
                                    );
                                }
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                            let was_lcd = prev_lcd.insert(cam.id.clone(), cam.lcd_message.clone());
                            if let Some(prev_msg) = was_lcd
                                && prev_msg != cam.lcd_message
                            {
                                let lcd_val = lcd_message_to_json(cam.lcd_message.as_ref());
                                let ev = ProviderEvent {
                                    external_resource_id: Some(format!("camera:{}", cam.id)),
                                    event_type: "doorbell.lcd_message_changed".into(),
                                    state_patch: Some(json!({"lcd_message": lcd_val})),
                                    health: Some(Self::map_health(&cam.state)),
                                    payload: json!({"camera": cam.name, "lcd_message": lcd_val}),
                                };
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                        }

                        // Poll recent Protect smart detections (person, package, vehicle, animal, face, etc.)
                        // every 2nd tick (~4s) in a single site-wide API request.
                        smart_poll_tick = smart_poll_tick.wrapping_add(1);
                        if !seeded_smart || smart_poll_tick.is_multiple_of(2) {
                            let now_ms = chrono::Utc::now().timestamp_millis();
                            let lookback_ms = if seeded_smart { 30_000 } else { 60_000 };
                            if let Ok(recent) = client
                                .list_recent_smart_events(now_ms - lookback_ms, now_ms + 120_000)
                                .await
                            {
                                if seen_smart_events.len() > 2_000 {
                                    seen_smart_events.clear();
                                }
                                for (cam_id, sm) in recent {
                                    // Protect can create an in-progress smart event before populating
                                    // smartDetectTypes; wait until types arrive (or the event ends)
                                    // so we don't lock the event ID in as generic motion prematurely.
                                    if sm.smart_detect_types.is_empty() && sm.end_ms.is_none() {
                                        continue;
                                    }
                                    if !seen_smart_events.insert(sm.id.clone()) {
                                        continue;
                                    }
                                    if !seeded_smart {
                                        continue;
                                    }
                                    if sm.smart_detect_types.is_empty()
                                        && sm.event_type == "smartAudioDetect"
                                    {
                                        continue;
                                    }
                                    let primary = pick_primary_smart_type(&sm.smart_detect_types);
                                    let primary_kind = map_protect_smart_type_to_detection_kind(&primary);
                                    let detection_kinds = map_protect_detection_kinds(&sm.smart_detect_types, &primary_kind);
                                    let ext_id = format!("camera:{cam_id}");
                                    let cname = cam_names
                                        .get(&cam_id)
                                        .cloned()
                                        .unwrap_or_else(|| "Camera".to_string());
                                    let ev = ProviderEvent {
                                        external_resource_id: Some(ext_id.clone()),
                                        event_type: "smart.detected".into(),
                                        state_patch: Some(json!({
                                            "motion_detected": true,
                                            "last_smart_detect": sm.smart_detect_types,
                                            "detection_kind": primary_kind.as_str(),
                                        })),
                                        health: None,
                                        payload: json!({
                                            "event_id": sm.id,
                                            "protect_event_type": sm.event_type,
                                            "smart_type": primary,
                                            "smart_detect_types": sm.smart_detect_types,
                                            "detection_kind": primary_kind.as_str(),
                                            "detection_kinds": detection_kinds,
                                            "detected_boxes": sm.detected_boxes,
                                            "camera": cname,
                                            "resource_name": cname,
                                            "start_ms": sm.start_ms,
                                            "has_thumbnail": sm.has_thumbnail,
                                        }),
                                    };
                                    self.emit_telemetry(
                                        TelemetrySample::new(
                                            "unifi_protect",
                                            metrics::CAMERA_DETECTION_COUNT,
                                            MetricValue::Number(1.0),
                                        )
                                        .with_integration_instance_id(instance_id.as_uuid())
                                        .with_tag("external_id", ext_id)
                                        .with_tag("detection_kind", primary_kind.as_str()),
                                    );
                                    if tx.send(ev).await.is_err() {
                                        return Ok(());
                                    }
                                }
                                seeded_smart = true;
                            }
                        }
                        for light in boot.lights {
                            let was = prev_lights.insert(light.id.clone(), light.is_light_on);
                            if was.is_some_and(|w| w != light.is_light_on) {
                                let ev = ProviderEvent {
                                    external_resource_id: Some(format!("light:{}", light.id)),
                                    event_type: "resource.state_changed".into(),
                                    state_patch: Some(json!({"on": light.is_light_on})),
                                    health: Some(Self::map_health(&light.state)),
                                    payload: json!({"on": light.is_light_on}),
                                };
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                        }
                        for sensor in boot.sensors {
                            let was = prev_contact.insert(sensor.id.clone(), sensor.is_opened);
                            if was.is_some_and(|w| w != sensor.is_opened) {
                                let ev = ProviderEvent {
                                    external_resource_id: Some(format!("sensor:{}", sensor.id)),
                                    event_type: "contact.changed".into(),
                                    state_patch: Some(json!({"open": sensor.is_opened})),
                                    health: Some(Self::map_health(&sensor.state)),
                                    payload: json!({"open": sensor.is_opened}),
                                };
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                        }
                    }
                }
            }
            return Ok(());
        }

        let ws_url = client.events_ws_url();
        let mut req = ws_url
            .into_client_request()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let key_header = http::HeaderValue::from_str(client.api_key().unwrap_or_default())
            .map_err(|_| IntegrationError::InvalidConfig("invalid api_key header".into()))?;
        req.headers_mut().insert("X-API-Key", key_header);

        let (ws_stream, _) = tokio_tungstenite::connect_async(req)
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let (_, mut read) = ws_stream.split();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                msg = read.next() => {
                    match msg {
                        Some(Ok(tokio_tungstenite::tungstenite::Message::Text(txt))) => {
                            if let Ok(parsed) = serde_json::from_str::<ProtectWsMessage>(&txt) {
                                let (event, detected_kind) = normalize_ws_event(&parsed);
                                if let Some(kind) = detected_kind {
                                    let mut sample = TelemetrySample::new(
                                        "unifi_protect",
                                        metrics::CAMERA_DETECTION_COUNT,
                                        MetricValue::Number(1.0),
                                    )
                                    .with_integration_instance_id(instance_id.as_uuid())
                                    .with_tag("detection_kind", kind.as_str());
                                    if let Some(ref ext_id) = event.external_resource_id {
                                        sample = sample.with_tag("external_id", ext_id.clone());
                                    }
                                    self.emit_telemetry(sample);
                                }
                                if tx.send(event).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Some(Ok(tokio_tungstenite::tungstenite::Message::Close(_))) | None => {
                            return Err(IntegrationError::ConnectionFailed("Protect event stream closed".into()));
                        }
                        Some(Err(e)) => {
                            return Err(IntegrationError::ConnectionFailed(e.to_string()));
                        }
                        _ => {}
                    }
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;

        let (kind, raw_id) = external_resource_id.split_once(':').ok_or_else(|| {
            IntegrationError::InvalidConfig("malformed external_resource_id".into())
        })?;

        match (kind, command_name) {
            ("light", "switch.set_state") => {
                let on = input.get("on").and_then(Value::as_bool).ok_or_else(|| {
                    IntegrationError::InvalidConfig("missing 'on' boolean".into())
                })?;
                let res = client.patch_light(raw_id, json!({"isLightOn": on})).await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"on": on})),
                    output: res,
                })
            }
            ("light", "light.set_brightness") => {
                let pct = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'brightness'".into()))?
                    .min(100);
                let led_level = ((pct * 6) / 100).clamp(1, 6);
                let res = client
                    .patch_light(
                        raw_id,
                        json!({"isLightOn": pct > 0, "lightDeviceSettings": {"ledLevel": led_level}}),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"on": pct > 0, "brightness": pct})),
                    output: res,
                })
            }
            ("camera", "camera.set_status_led") => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'enabled'".into()))?;
                let res = client
                    .patch_camera(raw_id, json!({"ledSettings": {"isEnabled": enabled}}))
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"status_led": enabled})),
                    output: res,
                })
            }
            ("camera", "camera.set_hdr") => {
                let mode = input.get("mode").and_then(Value::as_str).unwrap_or("auto");
                let res = client
                    .patch_camera(raw_id, json!({"hdrType": mode}))
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"hdr": mode})),
                    output: res,
                })
            }
            ("camera", "camera.set_ir_mode") => {
                let mode = input.get("mode").and_then(Value::as_str).unwrap_or("auto");
                let normalized = match mode {
                    "on" | "off" | "auto" | "autoFilterOnly" => mode,
                    _ => "auto",
                };
                let res = client
                    .patch_camera(raw_id, json!({"ispSettings": {"irLedMode": normalized}}))
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"ir_led_mode": normalized})),
                    output: res,
                })
            }
            ("camera", "camera.set_privacy") => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'enabled'".into()))?;
                let res = client
                    .patch_camera(raw_id, json!({"privacyMode": enabled}))
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"privacy_mode": enabled})),
                    output: res,
                })
            }
            ("camera", "camera.set_lcd_message") => {
                let message_type = input
                    .get("message_type")
                    .and_then(Value::as_str)
                    .unwrap_or("CUSTOM_MESSAGE");
                let text = input.get("text").and_then(Value::as_str);
                let duration_minutes = input.get("duration_minutes").and_then(Value::as_u64);

                let res = client
                    .set_lcd_message(raw_id, message_type, text, duration_minutes)
                    .await?;
                let parsed_lcd = res
                    .get("lcdMessage")
                    .and_then(|v| serde_json::from_value::<ProtectLcdMessage>(v.clone()).ok());
                let lcd_json = if message_type.eq_ignore_ascii_case("RESET") {
                    Value::Null
                } else if parsed_lcd.is_some() {
                    lcd_message_to_json(parsed_lcd.as_ref())
                } else {
                    let reset_at = duration_minutes
                        .filter(|&m| m > 0)
                        .map(|m| chrono::Utc::now().timestamp_millis() + (m as i64) * 60_000);
                    json!({
                        "type": message_type.to_ascii_uppercase(),
                        "text": text.map(|t| t.trim().chars().take(30).collect::<String>()),
                        "reset_at": reset_at,
                    })
                };
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({ "lcd_message": lcd_json })),
                    output: json!({ "lcd_message": lcd_json }),
                })
            }
            ("camera", "camera.set_speaker_volume") => {
                let vol = input
                    .get("volume")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'volume'".into()))?
                    .min(100);
                let res = client
                    .patch_camera(
                        raw_id,
                        json!({"speakerSettings": {"isEnabled": true, "volume": vol}}),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"speaker_volume": vol})),
                    output: res,
                })
            }
            ("camera", "camera.speak") => {
                let text = input
                    .get("text")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let audio_b64 = input
                    .get("audio_base64")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if text.is_none() && audio_b64.is_none() {
                    return Err(IntegrationError::InvalidConfig(
                        "provide either 'text' or 'audio_base64'".into(),
                    ));
                }
                if let Some(vol) = input.get("volume").and_then(Value::as_u64) {
                    let clamped = vol.min(100);
                    let _ = client
                        .patch_camera(
                            raw_id,
                            json!({"speakerSettings": {"isEnabled": true, "volume": clamped}}),
                        )
                        .await;
                }

                let voice = sanitize_tts_voice(input.get("voice").and_then(Value::as_str));
                let file_ext = if audio_b64.is_some() {
                    let mime = input
                        .get("audio_mime")
                        .and_then(Value::as_str)
                        .unwrap_or("audio/webm");
                    if mime.contains("mp4") || mime.contains("m4a") {
                        "m4a"
                    } else if mime.contains("ogg") {
                        "ogg"
                    } else if mime.contains("wav") {
                        "wav"
                    } else {
                        "webm"
                    }
                } else {
                    "mp3"
                };
                let tmp_path = std::env::temp_dir().join(format!(
                    "sentinel-talkback-{}.{}",
                    uuid::Uuid::new_v4(),
                    file_ext
                ));

                if let Some(b64) = audio_b64 {
                    let decoded = base64::engine::general_purpose::STANDARD
                        .decode(b64)
                        .map_err(|e| {
                            IntegrationError::InvalidConfig(format!("invalid audio_base64: {e}"))
                        })?;
                    if decoded.len() > 8 * 1024 * 1024 {
                        return Err(IntegrationError::InvalidConfig(
                            "audio clip exceeds 8 MB limit".into(),
                        ));
                    }
                    tokio::fs::write(&tmp_path, decoded).await.map_err(|e| {
                        IntegrationError::Upstream(format!("temp audio write failed: {e}"))
                    })?;
                } else if let Some(spoken_text) = text {
                    let capped: String = spoken_text.chars().take(500).collect();
                    synthesize_tts_mp3(&capped, voice, &tmp_path).await?;
                }

                let talkback_res = async {
                    let session = client.create_talkback_session(raw_id).await?;
                    stream_audio_to_talkback(&tmp_path, &session).await?;
                    Ok::<ProtectTalkbackSession, IntegrationError>(session)
                }
                .await;

                let _ = tokio::fs::remove_file(&tmp_path).await;
                let session = talkback_res?;

                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: input
                        .get("volume")
                        .and_then(Value::as_u64)
                        .map(|v| json!({"speaker_volume": v.min(100)})),
                    output: json!({
                        "spoken": true,
                        "mode": if audio_b64.is_some() { "voice_clip" } else { "tts" },
                        "text": text,
                        "voice": if audio_b64.is_some() { Value::Null } else { json!(voice) },
                        "codec": session.codec,
                    }),
                })
            }
            ("chime", "chime.set_volume") => {
                let vol = input
                    .get("volume")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'volume'".into()))?
                    .min(100);
                let res = client.patch_chime(raw_id, json!({"volume": vol})).await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"volume": vol})),
                    output: res,
                })
            }
            _ => Err(IntegrationError::UnsupportedCommand(format!(
                "{command_name} on {external_resource_id}"
            ))),
        }
    }

    fn as_media_provider(&self) -> Option<&dyn CameraMediaProvider> {
        Some(self)
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }
}

#[async_trait]
impl CameraMediaProvider for UniFiProtectProvider {
    async fn fetch_snapshot(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        let normalized_lens = Self::normalize_lens_id(lens_id)?;
        let raw_id = Self::parse_camera_id(external_resource_id)?;
        self.fetch_snapshot_cached(instance_id, config, raw_id, normalized_lens == "package")
            .await
    }

    async fn provision_stream(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
        quality: &str,
    ) -> IntegrationResult<StreamEndpoint> {
        let normalized_lens = Self::normalize_lens_id(lens_id)?;
        let raw_id = Self::parse_camera_id(external_resource_id)?;
        let q = quality.trim().to_ascii_lowercase();
        let cache_key = if normalized_lens == "package" {
            (instance_id, format!("pkg:{raw_id}"))
        } else if q.is_empty() || q == "high" {
            (instance_id, raw_id.to_string())
        } else {
            (instance_id, format!("{raw_id}:{q}"))
        };

        let (width, height, fps) = if normalized_lens == "package" {
            (1600, 1200, 20)
        } else {
            match q.as_str() {
                "low" => (640, 360, 15),
                "medium" => (1280, 720, 24),
                _ => (1920, 1080, 24),
            }
        };

        const RTSP_URL_CACHE_TTL: Duration = Duration::from_secs(600);
        if let Some((url, cached_at)) = self.pool.rtsp_urls.read().await.get(&cache_key).cloned()
            && cached_at.elapsed() < RTSP_URL_CACHE_TTL
        {
            return Ok(StreamEndpoint {
                source: StreamSource::Rtsp { url },
                lens_id: normalized_lens.to_string(),
                codec_video: "H264".into(),
                codec_audio: Some("AAC".into()),
                width,
                height,
                fps,
            });
        }

        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        let url = if normalized_lens == "package" {
            match client.resolve_camera_package_rtsp_url(raw_id).await {
                Ok(u) => u,
                Err(IntegrationError::AuthFailed(_)) => {
                    self.pool.invalidate(instance_id).await;
                    let fresh = self.pool.get_client(instance_id, &cfg).await?;
                    fresh.resolve_camera_package_rtsp_url(raw_id).await?
                }
                Err(e) => return Err(e),
            }
        } else {
            let eff_q = if q.is_empty() { "high" } else { q.as_str() };
            match client
                .resolve_camera_rtsp_url_with_quality(raw_id, eff_q)
                .await
            {
                Ok(u) => u,
                Err(IntegrationError::AuthFailed(_)) => {
                    self.pool.invalidate(instance_id).await;
                    let fresh = self.pool.get_client(instance_id, &cfg).await?;
                    fresh
                        .resolve_camera_rtsp_url_with_quality(raw_id, eff_q)
                        .await?
                }
                Err(e) => return Err(e),
            }
        };

        self.pool
            .rtsp_urls
            .write()
            .await
            .insert(cache_key, (url.clone(), Instant::now()));
        Ok(StreamEndpoint {
            source: StreamSource::Rtsp { url },
            lens_id: normalized_lens.to_string(),
            codec_video: "H264".into(),
            codec_audio: Some("AAC".into()),
            width,
            height,
            fps,
        })
    }

    async fn list_camera_timeline(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
    ) -> IntegrationResult<Vec<CameraTimelineEvent>> {
        let raw_id = Self::parse_camera_id(external_resource_id)?;
        let start_ms = start.timestamp_millis();
        let end_ms = end.timestamp_millis();
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        match client.list_camera_events(raw_id, start_ms, end_ms).await {
            Ok(ev) => Ok(ev),
            Err(IntegrationError::AuthFailed(_)) => {
                self.pool.invalidate(instance_id).await;
                let fresh = self.pool.get_client(instance_id, &cfg).await?;
                fresh.list_camera_events(raw_id, start_ms, end_ms).await
            }
            Err(e) => Err(e),
        }
    }

    async fn fetch_snapshot_at(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
        ts: DateTime<Utc>,
    ) -> IntegrationResult<Vec<u8>> {
        let normalized_lens = Self::normalize_lens_id(lens_id)?;
        let raw_id = Self::parse_camera_id(external_resource_id)?;

        let now = Utc::now();
        if ts >= now - chrono::Duration::seconds(8) {
            return self
                .fetch_snapshot(instance_id, config, external_resource_id, normalized_lens)
                .await;
        }

        let ts_ms = ts.timestamp_millis();
        if normalized_lens == "main"
            && let Some((clip_start_ms, mp4)) = self
                .find_covering_cached_clip(instance_id, raw_id, ts_ms)
                .await
        {
            let offset_secs = ((ts_ms - clip_start_ms).max(0) as f64) / 1000.0;
            if let Ok(frame) = crate::media::extract_jpeg_frame_from_mp4(&mp4, offset_secs).await {
                return Ok(frame);
            }
        }

        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        let native_res = if normalized_lens == "package" {
            match client.fetch_camera_package_snapshot(raw_id).await {
                Ok(b) => Ok(b),
                Err(IntegrationError::AuthFailed(_)) => {
                    self.pool.invalidate(instance_id).await;
                    let fresh = self.pool.get_client(instance_id, &cfg).await?;
                    fresh.fetch_camera_package_snapshot(raw_id).await
                }
                Err(e) => Err(e),
            }
        } else {
            match client.fetch_camera_snapshot_at(raw_id, ts_ms).await {
                Ok(b) => Ok(b),
                Err(IntegrationError::AuthFailed(_)) => {
                    self.pool.invalidate(instance_id).await;
                    let fresh = self.pool.get_client(instance_id, &cfg).await?;
                    fresh.fetch_camera_snapshot_at(raw_id, ts_ms).await
                }
                Err(e) => Err(e),
            }
        };

        if let Ok(bytes) = &native_res
            && crate::media::is_valid_image(bytes)
        {
            return Ok(bytes.clone());
        }

        if normalized_lens == "package" {
            return native_res.and_then(|_| {
                Err(IntegrationError::Upstream(
                    "historical package lens snapshot returned non-image response".into(),
                ))
            });
        }

        // Native historical snapshot failed or returned non-image payload:
        // export a short MP4 clip around `ts` ([ts - 10s, ts + 4s]) and extract a single JPEG frame.
        let now_ms = now.timestamp_millis();
        let slice_start_ms = ts_ms - 10_000;
        let slice_end_ms = (ts_ms + 4_000).min(now_ms - 500);
        if slice_end_ms <= slice_start_ms {
            return native_res.and_then(|_| {
                Err(IntegrationError::Upstream(
                    "historical snapshot returned non-image response".into(),
                ))
            });
        }
        let mp4 = self
            .export_camera_clip_bytes(instance_id, config, raw_id, slice_start_ms, slice_end_ms)
            .await?;
        let offset_secs = ((ts_ms - slice_start_ms).max(0) as f64) / 1000.0;
        crate::media::extract_jpeg_frame_from_mp4(&mp4, offset_secs).await
    }

    async fn fetch_event_thumbnail(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        _external_resource_id: &str,
        thumbnail_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        if thumbnail_id.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "thumbnail_id cannot be empty".into(),
            ));
        }
        let cfg = Self::parse_config(config)?;
        let client = self.pool.get_client(instance_id, &cfg).await?;
        match client.fetch_event_thumbnail(thumbnail_id).await {
            Ok(b) => Ok(b),
            Err(IntegrationError::AuthFailed(_)) => {
                self.pool.invalidate(instance_id).await;
                let fresh = self.pool.get_client(instance_id, &cfg).await?;
                fresh.fetch_event_thumbnail(thumbnail_id).await
            }
            Err(e) => Err(e),
        }
    }

    async fn export_camera_clip(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
    ) -> IntegrationResult<CameraClipExport> {
        let raw_id = Self::parse_camera_id(external_resource_id)?;
        let start_ms = start.timestamp_millis();
        let end_ms = end.timestamp_millis();
        let data = self
            .export_camera_clip_bytes(instance_id, config, raw_id, start_ms, end_ms)
            .await?;
        Ok(CameraClipExport {
            data,
            content_type: "video/mp4".to_string(),
            start,
            end,
        })
    }
}

fn map_protect_smart_type_to_detection_kind(raw: &str) -> DetectionKind {
    match raw.trim().to_ascii_lowercase().as_str() {
        "alrmcmonx" | "cmonx" => DetectionKind::Co,
        "alrmsmoke" => DetectionKind::Smoke,
        other => DetectionKind::from_tag(other),
    }
}

fn map_protect_detection_kinds(types: &[String], fallback: &DetectionKind) -> Vec<String> {
    let mut out = Vec::new();
    for raw in types {
        let mapped = map_protect_smart_type_to_detection_kind(raw)
            .as_str()
            .to_string();
        if !out.contains(&mapped) {
            out.push(mapped);
        }
    }
    if out.is_empty() {
        out.push(fallback.as_str().to_string());
    }
    out
}

fn pick_primary_smart_type(types: &[String]) -> String {
    let lower: Vec<String> = types.iter().map(|s| s.to_ascii_lowercase()).collect();
    for priority in [
        "alrmsmoke",
        "smoke",
        "alrmcmonx",
        "co",
        "package",
        "person",
        "face",
        "vehicle",
        "licenseplate",
        "license_plate",
        "animal",
        "motion",
    ] {
        if lower.iter().any(|t| t == priority) {
            return priority.to_string();
        }
    }
    lower
        .into_iter()
        .next()
        .unwrap_or_else(|| "motion".to_string())
}

fn normalize_ws_event(msg: &ProtectWsMessage) -> (ProviderEvent, Option<DetectionKind>) {
    let item = &msg.item;
    let ev_type = item
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let device_id = item.get("device").and_then(Value::as_str);

    match ev_type {
        "ring" => {
            let kind = DetectionKind::Ring;
            let mut payload = item.clone();
            if let Some(obj) = payload.as_object_mut() {
                if let Some(start) = item.get("start").and_then(Value::as_i64) {
                    obj.entry("start_ms").or_insert_with(|| json!(start));
                }
                obj.insert("detection_kind".into(), json!(kind.as_str()));
                obj.insert("detection_kinds".into(), json!([kind.as_str()]));
            }
            (
                ProviderEvent {
                    external_resource_id: device_id.map(|d| format!("camera:{d}")),
                    event_type: "doorbell.ring".to_string(),
                    state_patch: Some(json!({
                        "last_ring_at": chrono::Utc::now().to_rfc3339(),
                        "detection_kind": kind.as_str(),
                    })),
                    health: None,
                    payload,
                },
                Some(kind),
            )
        }
        "motion" => {
            let kind = DetectionKind::Motion;
            let mut payload = item.clone();
            if let Some(obj) = payload.as_object_mut() {
                if let Some(start) = item.get("start").and_then(Value::as_i64) {
                    obj.entry("start_ms").or_insert_with(|| json!(start));
                }
                obj.insert("detection_kind".into(), json!(kind.as_str()));
                obj.insert("detection_kinds".into(), json!([kind.as_str()]));
            }
            (
                ProviderEvent {
                    external_resource_id: device_id.map(|d| format!("camera:{d}")),
                    event_type: "motion.detected".to_string(),
                    state_patch: Some(json!({
                        "motion_detected": true,
                        "detection_kind": kind.as_str(),
                    })),
                    health: None,
                    payload,
                },
                Some(kind),
            )
        }
        "smartDetectZone" | "smartAudioDetect" => {
            let smart_types: Vec<String> = item
                .get("smartDetectTypes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let primary = pick_primary_smart_type(&smart_types);
            let primary_kind = map_protect_smart_type_to_detection_kind(&primary);
            let detection_kinds = map_protect_detection_kinds(&smart_types, &primary_kind);
            let mut payload = item.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("smart_type".into(), json!(primary));
                obj.insert("smart_detect_types".into(), json!(smart_types));
                obj.insert("detection_kind".into(), json!(primary_kind.as_str()));
                obj.insert("detection_kinds".into(), json!(detection_kinds));
                let boxes = crate::client::extract_protect_detected_boxes(item);
                if !boxes.is_empty() {
                    obj.insert("detected_boxes".into(), json!(boxes));
                }
                if let Some(eid) = item.get("id").and_then(Value::as_str) {
                    obj.insert("event_id".into(), json!(eid));
                }
                if let Some(start) = item.get("start").and_then(Value::as_i64) {
                    obj.entry("start_ms").or_insert_with(|| json!(start));
                }
            }
            (
                ProviderEvent {
                    external_resource_id: device_id.map(|d| format!("camera:{d}")),
                    event_type: "smart.detected".to_string(),
                    state_patch: Some(json!({
                        "motion_detected": true,
                        "last_smart_detect": item.get("smartDetectTypes").cloned().unwrap_or(json!([])),
                        "detection_kind": primary_kind.as_str(),
                    })),
                    health: None,
                    payload,
                },
                Some(primary_kind),
            )
        }
        "sensorOpened" | "sensorClosed" => (
            ProviderEvent {
                external_resource_id: device_id.map(|d| format!("sensor:{d}")),
                event_type: "contact.changed".to_string(),
                state_patch: Some(json!({"open": ev_type == "sensorOpened"})),
                health: None,
                payload: item.clone(),
            },
            None,
        ),
        _ => (
            ProviderEvent {
                external_resource_id: device_id.map(|d| format!("camera:{d}")),
                event_type: format!("protect.{ev_type}"),
                state_patch: None,
                health: None,
                payload: item.clone(),
            },
            None,
        ),
    }
}
