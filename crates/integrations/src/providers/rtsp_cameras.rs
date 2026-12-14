//! Generic RTSP, Wyze Bridge (`docker-wyze-bridge`), go2rtc, and Frigate camera provider.
//!
//! Brings Wyze cameras (via `docker-wyze-bridge` or Thingino/wz_mini_hacks RTSP firmware)
//! and any standard RTSP/ONVIF IP camera (Reolink, TP-Link Tapo, Amcrest, Hikvision, Dahua,
//! go2rtc, Frigate) natively into Sentinel's live HD fMP4 streaming hub, Security Wall,
//! snapshots, and Apple HomeKit bridge — 100% local LAN.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex, RwLock, mpsc};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor, StreamSource,
};

use crate::contract::{
    CameraMediaProvider, DiscoveredResource, IntegrationError, IntegrationProvider,
    IntegrationResult, ProviderCommandResult, ProviderEvent, StreamEndpoint,
};

const SNAPSHOT_CACHE_TTL: Duration = Duration::from_secs(3);
const FFMPEG_SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(10);
const TCP_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RtspSourceMode {
    WyzeBridge,
    Go2rtc,
    Frigate,
    #[default]
    Manual,
}

impl RtspSourceMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::WyzeBridge => "wyze_bridge",
            Self::Go2rtc => "go2rtc",
            Self::Frigate => "frigate",
            Self::Manual => "manual",
        }
    }

    fn default_manufacturer(self) -> &'static str {
        match self {
            Self::WyzeBridge => "Wyze",
            Self::Go2rtc => "go2rtc",
            Self::Frigate => "Frigate",
            Self::Manual => "RTSP",
        }
    }

    fn default_rtsp_port(self) -> u16 {
        match self {
            Self::WyzeBridge | Self::Go2rtc | Self::Frigate => 8554,
            Self::Manual => 554,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManualRtspCameraConfig {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub rtsp_url: String,
    #[serde(default)]
    pub snapshot_url: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub manufacturer: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub is_doorbell: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RtspCamerasConfig {
    #[serde(default)]
    pub source_mode: RtspSourceMode,
    #[serde(default)]
    pub bridge_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub rtsp_host: Option<String>,
    #[serde(default)]
    pub rtsp_port: Option<u16>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default = "default_verify_tls")]
    pub verify_tls: bool,
    #[serde(default = "default_poll_secs")]
    pub poll_interval_secs: u64,
    #[serde(default)]
    pub cameras: Vec<ManualRtspCameraConfig>,
}

fn default_verify_tls() -> bool {
    false
}

fn default_poll_secs() -> u64 {
    30
}

#[derive(Debug, Clone)]
struct ResolvedCamera {
    external_id: String,
    name: String,
    rtsp_url: String,
    snapshot_url: Option<String>,
    manufacturer: String,
    model: Option<String>,
    firmware_version: Option<String>,
    is_doorbell: bool,
    is_battery: bool,
    battery_pct: Option<u32>,
    health: ResourceHealth,
    source_mode: RtspSourceMode,
    use_bridge_auth_for_snapshot: bool,
    snapshot_username: Option<String>,
    snapshot_password: Option<String>,
}

struct CachedSnapshot {
    bytes: Vec<u8>,
    fetched_at: Instant,
}

type CameraKey = (IntegrationInstanceId, String);
type SnapshotLockMap = Arc<Mutex<HashMap<CameraKey, Arc<Mutex<()>>>>>;

#[derive(Default, Clone)]
pub struct RtspCamerasProvider {
    cameras: Arc<RwLock<HashMap<CameraKey, ResolvedCamera>>>,
    snapshots: Arc<RwLock<HashMap<CameraKey, CachedSnapshot>>>,
    snapshot_locks: SnapshotLockMap,
}

impl RtspCamerasProvider {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn parse_config(config: &Value) -> IntegrationResult<RtspCamerasConfig> {
        let mut cfg: RtspCamerasConfig = serde_json::from_value(config.clone()).map_err(|e| {
            IntegrationError::InvalidConfig(format!("invalid rtsp_cameras config: {e}"))
        })?;

        cfg.bridge_url = clean_opt(cfg.bridge_url);
        cfg.api_key = clean_opt(cfg.api_key);
        cfg.rtsp_host = clean_opt(cfg.rtsp_host);
        cfg.username = clean_opt(cfg.username);
        cfg.password = clean_opt(cfg.password);
        cfg.poll_interval_secs = cfg.poll_interval_secs.clamp(10, 300);

        // Validate bridge settings when a bridge mode is selected
        match cfg.source_mode {
            RtspSourceMode::WyzeBridge | RtspSourceMode::Go2rtc | RtspSourceMode::Frigate => {
                let bridge = cfg.bridge_url.as_deref().ok_or_else(|| {
                    IntegrationError::InvalidConfig(format!(
                        "bridge_url is required for {} mode (e.g. http://192.168.1.50:5000)",
                        cfg.source_mode.as_str()
                    ))
                })?;
                validate_http_url(bridge)?;
            }
            RtspSourceMode::Manual => {
                if let Some(ref bridge) = cfg.bridge_url {
                    validate_http_url(bridge)?;
                }
                if cfg.cameras.is_empty() {
                    return Err(IntegrationError::InvalidConfig(
                        "at least one camera with an rtsp_url is required in manual mode".into(),
                    ));
                }
            }
        }

        for (idx, cam) in cfg.cameras.iter_mut().enumerate() {
            cam.name = cam.name.trim().to_string();
            cam.rtsp_url = cam.rtsp_url.trim().to_string();
            cam.snapshot_url = clean_opt(cam.snapshot_url.take());
            cam.username = clean_opt(cam.username.take());
            cam.password = clean_opt(cam.password.take());
            cam.manufacturer = clean_opt(cam.manufacturer.take());
            cam.model = clean_opt(cam.model.take());
            cam.id = clean_opt(cam.id.take());

            if cam.name.is_empty() {
                return Err(IntegrationError::InvalidConfig(format!(
                    "camera #{} is missing a name",
                    idx + 1
                )));
            }
            validate_stream_url(&cam.rtsp_url).map_err(|e| {
                IntegrationError::InvalidConfig(format!("camera '{}': {e}", cam.name))
            })?;
            if let Some(ref snap) = cam.snapshot_url {
                validate_http_url(snap).map_err(|e| {
                    IntegrationError::InvalidConfig(format!(
                        "camera '{}' snapshot_url: {e}",
                        cam.name
                    ))
                })?;
            }
        }

        Ok(cfg)
    }

    fn build_http_client(
        cfg: &RtspCamerasConfig,
        timeout: Duration,
    ) -> IntegrationResult<reqwest::Client> {
        reqwest::Client::builder()
            .danger_accept_invalid_certs(!cfg.verify_tls)
            .timeout(timeout)
            .build()
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("http client init failed: {e}"))
            })
    }

    fn apply_bridge_auth(
        mut req: reqwest::RequestBuilder,
        cfg: &RtspCamerasConfig,
    ) -> reqwest::RequestBuilder {
        if let Some(ref key) = cfg.api_key {
            req = req
                .header("X-API-Key", key)
                .header("Authorization", format!("Bearer {key}"));
        } else if let Some(ref user) = cfg.username {
            req = req.basic_auth(user, cfg.password.as_deref());
        }
        req
    }

    async fn resolve_all_cameras(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &RtspCamerasConfig,
    ) -> IntegrationResult<Vec<ResolvedCamera>> {
        let mut resolved = Vec::new();

        if let Some(ref bridge_url) = cfg.bridge_url {
            match cfg.source_mode {
                RtspSourceMode::WyzeBridge => {
                    resolved.extend(self.fetch_wyze_bridge_cameras(cfg, bridge_url).await?);
                }
                RtspSourceMode::Go2rtc => {
                    resolved.extend(self.fetch_go2rtc_cameras(cfg, bridge_url).await?);
                }
                RtspSourceMode::Frigate => {
                    resolved.extend(self.fetch_frigate_cameras(cfg, bridge_url).await?);
                }
                RtspSourceMode::Manual => {}
            }
        }

        // Append any manually configured cameras (works standalone or combined with a bridge)
        let mut seen: std::collections::HashSet<String> =
            resolved.iter().map(|c| c.external_id.clone()).collect();
        for cam in &cfg.cameras {
            let resolved_cam = build_manual_camera(cam, cfg);
            if seen.insert(resolved_cam.external_id.clone()) {
                resolved.push(resolved_cam);
            }
        }

        // Update per-instance cache
        {
            let mut cache = self.cameras.write().await;
            cache.retain(|(inst, _), _| *inst != instance_id);
            for cam in &resolved {
                cache.insert((instance_id, cam.external_id.clone()), cam.clone());
            }
        }

        Ok(resolved)
    }

    async fn fetch_wyze_bridge_cameras(
        &self,
        cfg: &RtspCamerasConfig,
        bridge_url: &str,
    ) -> IntegrationResult<Vec<ResolvedCamera>> {
        let client = Self::build_http_client(cfg, Duration::from_secs(12))?;
        let base = bridge_url.trim_end_matches('/');
        let api_url = match cfg.api_key.as_deref() {
            Some(key) => format!("{base}/api?api={}", percent_encode_component(key)),
            None => format!("{base}/api"),
        };

        let resp = Self::apply_bridge_auth(client.get(&api_url), cfg)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "failed to reach docker-wyze-bridge at {}: {e}",
                    redact_url(base)
                ))
            })?;

        let status = resp.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "docker-wyze-bridge rejected credentials (check API key or WB_AUTH username/password)".into(),
            ));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "docker-wyze-bridge /api returned HTTP {status}"
            )));
        }

        let payload: Value = resp.json().await.map_err(|e| {
            IntegrationError::Upstream(format!("invalid JSON from docker-wyze-bridge /api: {e}"))
        })?;

        parse_wyze_bridge_payload(&payload, cfg, base)
    }

    async fn fetch_go2rtc_cameras(
        &self,
        cfg: &RtspCamerasConfig,
        bridge_url: &str,
    ) -> IntegrationResult<Vec<ResolvedCamera>> {
        let client = Self::build_http_client(cfg, Duration::from_secs(10))?;
        let base = bridge_url.trim_end_matches('/');
        let api_url = format!("{base}/api/streams");

        let resp = Self::apply_bridge_auth(client.get(&api_url), cfg)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "failed to reach go2rtc at {}: {e}",
                    redact_url(base)
                ))
            })?;

        let status = resp.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "go2rtc rejected credentials".into(),
            ));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "go2rtc /api/streams returned HTTP {status}"
            )));
        }

        let payload: Value = resp.json().await.map_err(|e| {
            IntegrationError::Upstream(format!("invalid JSON from go2rtc /api/streams: {e}"))
        })?;

        parse_go2rtc_payload(&payload, cfg, base)
    }

    async fn fetch_frigate_cameras(
        &self,
        cfg: &RtspCamerasConfig,
        bridge_url: &str,
    ) -> IntegrationResult<Vec<ResolvedCamera>> {
        let client = Self::build_http_client(cfg, Duration::from_secs(10))?;
        let base = bridge_url.trim_end_matches('/');
        let api_url = format!("{base}/api/config");

        let resp = Self::apply_bridge_auth(client.get(&api_url), cfg)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "failed to reach Frigate at {}: {e}",
                    redact_url(base)
                ))
            })?;

        let status = resp.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "Frigate rejected credentials".into(),
            ));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Frigate /api/config returned HTTP {status}"
            )));
        }

        let payload: Value = resp.json().await.map_err(|e| {
            IntegrationError::Upstream(format!("invalid JSON from Frigate /api/config: {e}"))
        })?;

        parse_frigate_payload(&payload, cfg, base)
    }

    async fn get_resolved_camera(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &RtspCamerasConfig,
        external_resource_id: &str,
    ) -> IntegrationResult<ResolvedCamera> {
        if let Some(cam) = self
            .cameras
            .read()
            .await
            .get(&(instance_id, external_resource_id.to_string()))
            .cloned()
        {
            return Ok(cam);
        }

        let all = self.resolve_all_cameras(instance_id, cfg).await?;
        all.into_iter()
            .find(|c| c.external_id == external_resource_id)
            .ok_or_else(|| {
                IntegrationError::Upstream(format!(
                    "camera '{external_resource_id}' was not found in current RTSP configuration"
                ))
            })
    }

    async fn snapshot_lock_for(
        &self,
        instance_id: IntegrationInstanceId,
        external_resource_id: &str,
    ) -> Arc<Mutex<()>> {
        let mut locks = self.snapshot_locks.lock().await;
        locks
            .entry((instance_id, external_resource_id.to_string()))
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    async fn fetch_http_snapshot(
        cfg: &RtspCamerasConfig,
        cam: &ResolvedCamera,
        url: &str,
    ) -> Option<Vec<u8>> {
        let client = Self::build_http_client(cfg, Duration::from_secs(5)).ok()?;
        let mut req = client.get(url);
        if cam.use_bridge_auth_for_snapshot {
            req = Self::apply_bridge_auth(req, cfg);
        } else if let Some(ref user) = cam.snapshot_username {
            req = req.basic_auth(user, cam.snapshot_password.as_deref());
        }
        let resp = req.send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().await.ok()?.to_vec();
        if is_valid_jpeg(&bytes) {
            Some(bytes)
        } else {
            None
        }
    }

    async fn grab_ffmpeg_snapshot(rtsp_url: &str) -> IntegrationResult<Vec<u8>> {
        let ffmpeg = std::env::var("SENTINEL_FFMPEG_PATH")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "ffmpeg".to_string());

        let mut cmd = tokio::process::Command::new(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-rtsp_transport",
            "tcp",
            "-timeout",
            "8000000",
            "-i",
            rtsp_url,
            "-frames:v",
            "1",
            "-vf",
            "scale=960:-2",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .kill_on_drop(true);

        let output = tokio::time::timeout(FFMPEG_SNAPSHOT_TIMEOUT, cmd.output())
            .await
            .map_err(|_| {
                IntegrationError::ConnectionFailed(format!(
                    "timed out grabbing RTSP snapshot from {}",
                    redact_url(rtsp_url)
                ))
            })?
            .map_err(|e| {
                IntegrationError::Upstream(format!("failed to invoke ffmpeg ({ffmpeg}): {e}"))
            })?;

        if !output.status.success() || !is_valid_jpeg(&output.stdout) {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let sanitized = redact_all_urls_in_text(stderr.trim());
            return Err(IntegrationError::Upstream(format!(
                "ffmpeg snapshot failed for {}: {}",
                redact_url(rtsp_url),
                if sanitized.is_empty() {
                    format!("exit {}", output.status)
                } else {
                    sanitized
                }
            )));
        }

        Ok(output.stdout)
    }
}

fn to_discovered_resource(cam: &ResolvedCamera) -> DiscoveredResource {
    let mut capabilities = vec![
        Capability::new(CapabilityKind::Streamable),
        Capability::new(CapabilityKind::HealthReporting),
    ];
    if cam.is_doorbell {
        capabilities.push(Capability::new(CapabilityKind::Doorbell));
    }
    if cam.is_battery {
        capabilities.push(Capability::new(CapabilityKind::BatteryMonitoring));
    }

    let mut state = json!({
        "online": cam.health == ResourceHealth::Healthy || cam.health == ResourceHealth::Degraded,
        "motion_detected": false,
        "has_package_camera": false,
        "has_lcd_screen": false,
        "has_speaker": false,
    });
    if let (Some(pct), Some(obj)) = (cam.battery_pct, state.as_object_mut()) {
        obj.insert("battery_pct".into(), json!(pct));
    }

    let mut metadata = BTreeMap::new();
    metadata.insert("source_mode".into(), json!(cam.source_mode.as_str()));
    metadata.insert("supports_timeline".into(), json!(false));
    metadata.insert("rtsp_url_redacted".into(), json!(redact_url(&cam.rtsp_url)));
    metadata.insert(
        "has_http_snapshot".into(),
        json!(cam.snapshot_url.is_some()),
    );
    if cam.is_battery {
        metadata.insert("is_battery".into(), json!(true));
    }

    DiscoveredResource {
        external_id: cam.external_id.clone(),
        name: cam.name.clone(),
        kind: if cam.is_doorbell {
            ResourceKind::Doorbell
        } else {
            ResourceKind::Camera
        },
        manufacturer: Some(cam.manufacturer.clone()),
        model: cam.model.clone(),
        firmware_version: cam.firmware_version.clone(),
        health: cam.health,
        default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
        capabilities,
        state,
        metadata,
    }
}

fn build_manual_camera(cam: &ManualRtspCameraConfig, cfg: &RtspCamerasConfig) -> ResolvedCamera {
    let user = cam.username.as_deref().or(cfg.username.as_deref());
    let pass = cam.password.as_deref().or(cfg.password.as_deref());
    let rtsp_url = inject_credentials(&cam.rtsp_url, user, pass);
    let slug = cam
        .id
        .as_deref()
        .map(slugify)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let base = slugify(&cam.name);
            if base.is_empty() {
                format!("cam-{}", short_hash(&cam.rtsp_url))
            } else {
                base
            }
        });
    let is_doorbell =
        cam.is_doorbell || looks_like_doorbell(&cam.name, cam.model.as_deref().unwrap_or(""));

    ResolvedCamera {
        external_id: format!("rtsp:{slug}"),
        name: cam.name.clone(),
        rtsp_url,
        snapshot_url: cam.snapshot_url.clone(),
        manufacturer: cam
            .manufacturer
            .clone()
            .unwrap_or_else(|| infer_manufacturer(&cam.rtsp_url, cam.model.as_deref())),
        model: cam.model.clone().or_else(|| Some("RTSP IP Camera".into())),
        firmware_version: None,
        is_doorbell,
        is_battery: false,
        battery_pct: None,
        health: ResourceHealth::Healthy,
        source_mode: RtspSourceMode::Manual,
        use_bridge_auth_for_snapshot: false,
        snapshot_username: user.map(str::to_string),
        snapshot_password: pass.map(str::to_string),
    }
}

fn resolve_rtsp_host(cfg: &RtspCamerasConfig, bridge_url: &str) -> String {
    if let Some(ref override_host) = cfg.rtsp_host {
        return override_host
            .trim()
            .trim_start_matches("rtsp://")
            .trim_start_matches("rtsps://")
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .trim_end_matches('/')
            .split('/')
            .next()
            .unwrap_or(override_host)
            .to_string();
    }
    extract_host_port(bridge_url)
        .map(|(h, _)| h)
        .unwrap_or_else(|| "127.0.0.1".to_string())
}

fn format_host_for_url(host: &str) -> String {
    let trimmed = host.trim().trim_start_matches('[').trim_end_matches(']');
    if trimmed.contains(':') {
        format!("[{trimmed}]")
    } else {
        trimmed.to_string()
    }
}

fn rewrite_local_rtsp_url(
    raw_url: &str,
    fallback_host: &str,
    fallback_port: u16,
    fallback_path: &str,
) -> String {
    if validate_stream_url(raw_url).is_ok()
        && let Some((host, _)) = extract_host_port(raw_url)
    {
        let lower = host.to_ascii_lowercase();
        if lower != "0.0.0.0" && lower != "localhost" && lower != "127.0.0.1" && lower != "::1" {
            return raw_url.to_string();
        }
        // Replace loopback/wildcard Docker container host with the actual bridge host
        if let Some((scheme, rest)) = raw_url.split_once("://") {
            let path = rest.find('/').map(|i| &rest[i..]).unwrap_or("");
            let host_fmt = format_host_for_url(fallback_host);
            let port = extract_host_port(raw_url)
                .map(|(_, p)| p)
                .unwrap_or(fallback_port);
            return format!("{scheme}://{host_fmt}:{port}{path}");
        }
    }
    let host_fmt = format_host_for_url(fallback_host);
    format!(
        "rtsp://{host_fmt}:{fallback_port}/{}",
        fallback_path.trim_start_matches('/')
    )
}

fn resolve_bridge_snapshot_url(
    raw: Option<&str>,
    bridge_base: &str,
    default_rel_path: &str,
    api_key: Option<&str>,
) -> Option<String> {
    let mut url = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) if s.starts_with("http://") || s.starts_with("https://") => s.to_string(),
        Some(s) if s.starts_with('/') => format!("{}{s}", bridge_base.trim_end_matches('/')),
        Some(s) => format!("{}/{s}", bridge_base.trim_end_matches('/')),
        None => format!(
            "{}/{}",
            bridge_base.trim_end_matches('/'),
            default_rel_path.trim_start_matches('/')
        ),
    };

    if let Some(key) = api_key
        && !url.contains("api=")
    {
        let sep = if url.contains('?') { '&' } else { '?' };
        url.push_str(&format!("{sep}api={}", percent_encode_component(key)));
    }

    validate_http_url(&url).ok().map(|()| url)
}

fn parse_wyze_bridge_payload(
    payload: &Value,
    cfg: &RtspCamerasConfig,
    bridge_base: &str,
) -> IntegrationResult<Vec<ResolvedCamera>> {
    let rtsp_host = resolve_rtsp_host(cfg, bridge_base);
    let rtsp_port = cfg
        .rtsp_port
        .unwrap_or_else(|| RtspSourceMode::WyzeBridge.default_rtsp_port());

    let mut entries: Vec<(Option<String>, &Value)> = Vec::new();
    if let Some(cams) = payload.get("cameras") {
        if let Some(map) = cams.as_object() {
            for (key, val) in map {
                entries.push((Some(key.clone()), val));
            }
        } else if let Some(arr) = cams.as_array() {
            for val in arr {
                entries.push((None, val));
            }
        }
    } else if let Some(map) = payload.as_object() {
        // Fallback for older or proxy responses returning a flat map of cameras
        for (key, val) in map {
            if val.is_object()
                && (val.get("name_uri").is_some()
                    || val.get("nickname").is_some()
                    || val.get("streams").is_some()
                    || val.get("product_model").is_some())
            {
                entries.push((Some(key.clone()), val));
            }
        }
    }

    let mut out = Vec::new();
    for (key_hint, item) in entries {
        let Some(obj) = item.as_object() else {
            continue;
        };

        // Respect explicitly disabled cameras in docker-wyze-bridge
        if obj.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }

        let name_uri = obj
            .get("name_uri")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| key_hint.clone())
            .or_else(|| {
                obj.get("nickname")
                    .or_else(|| obj.get("name"))
                    .and_then(Value::as_str)
                    .map(slugify)
            })
            .filter(|s| !s.is_empty());

        let Some(uri_slug) = name_uri else {
            continue;
        };

        let display_name = obj
            .get("nickname")
            .or_else(|| obj.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| prettify_slug(&uri_slug));

        let raw_rtsp = obj
            .get("streams")
            .and_then(|s| s.get("rtsp"))
            .and_then(Value::as_str)
            .or_else(|| obj.get("rtsp_url").and_then(Value::as_str))
            .or_else(|| obj.get("stream_url").and_then(Value::as_str))
            .unwrap_or("");

        let resolved_rtsp = rewrite_local_rtsp_url(raw_rtsp, &rtsp_host, rtsp_port, &uri_slug);
        let rtsp_url = inject_credentials(
            &resolved_rtsp,
            cfg.username.as_deref(),
            cfg.password.as_deref(),
        );

        let raw_snap = obj
            .get("snapshot_url")
            .or_else(|| obj.get("img_url"))
            .or_else(|| obj.get("thumbnail"))
            .and_then(Value::as_str);
        let snapshot_url = resolve_bridge_snapshot_url(
            raw_snap,
            bridge_base,
            &format!("/img/{uri_slug}.jpg"),
            cfg.api_key.as_deref(),
        );

        let model = obj
            .get("model_name")
            .or_else(|| obj.get("product_model"))
            .or_else(|| obj.get("model"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let product_code = obj
            .get("product_model")
            .and_then(Value::as_str)
            .unwrap_or("");

        let firmware_version = obj
            .get("firmware_ver")
            .or_else(|| obj.get("firmware_version"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let connected_opt = obj.get("connected").and_then(Value::as_bool);
        let is_online_opt = obj.get("is_online").and_then(Value::as_bool);
        let status_str = obj
            .get("status")
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase);
        let on_demand = obj
            .get("on_demand")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let health = if connected_opt == Some(false)
            || is_online_opt == Some(false)
            || matches!(
                status_str.as_deref(),
                Some("offline" | "disconnected" | "error")
            ) {
            if on_demand && connected_opt != Some(false) {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Unreachable
            }
        } else {
            ResourceHealth::Healthy
        };

        let is_doorbell = looks_like_doorbell(&display_name, product_code)
            || model
                .as_deref()
                .is_some_and(|m| looks_like_doorbell(&display_name, m));

        let battery_pct = obj
            .get("battery")
            .or_else(|| obj.get("battery_pct"))
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v <= 100);
        let is_battery = obj
            .get("is_battery")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || battery_pct.is_some()
            || product_code.to_ascii_uppercase().contains("WCO")
            || product_code.to_ascii_uppercase().contains("WVOD")
            || product_code.eq_ignore_ascii_case("GW_BE1");

        let ext_slug = slugify(&uri_slug);
        out.push(ResolvedCamera {
            external_id: format!("wyze:{ext_slug}"),
            name: display_name,
            rtsp_url,
            snapshot_url,
            manufacturer: "Wyze".into(),
            model: model.or_else(|| Some("Wyze Cam".into())),
            firmware_version,
            is_doorbell,
            is_battery,
            battery_pct,
            health,
            source_mode: RtspSourceMode::WyzeBridge,
            use_bridge_auth_for_snapshot: true,
            snapshot_username: None,
            snapshot_password: None,
        });
    }

    out.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });
    Ok(out)
}

fn parse_go2rtc_payload(
    payload: &Value,
    cfg: &RtspCamerasConfig,
    bridge_base: &str,
) -> IntegrationResult<Vec<ResolvedCamera>> {
    let Some(map) = payload.as_object() else {
        return Err(IntegrationError::Upstream(
            "go2rtc /api/streams did not return a JSON object".into(),
        ));
    };

    let rtsp_host = format_host_for_url(&resolve_rtsp_host(cfg, bridge_base));
    let rtsp_port = cfg
        .rtsp_port
        .unwrap_or_else(|| RtspSourceMode::Go2rtc.default_rtsp_port());

    let mut out = Vec::new();
    for (stream_name, meta) in map {
        let trimmed = stream_name.trim();
        if trimmed.is_empty() {
            continue;
        }
        let encoded_name = percent_encode_component(trimmed);
        let raw_rtsp = format!("rtsp://{rtsp_host}:{rtsp_port}/{encoded_name}");
        let rtsp_url =
            inject_credentials(&raw_rtsp, cfg.username.as_deref(), cfg.password.as_deref());
        let snapshot_url = resolve_bridge_snapshot_url(
            None,
            bridge_base,
            &format!("/api/frame.jpeg?src={encoded_name}"),
            None,
        );
        let display_name = prettify_slug(trimmed);
        let is_doorbell = looks_like_doorbell(&display_name, trimmed);
        let producers_empty = meta
            .get("producers")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty);

        out.push(ResolvedCamera {
            external_id: format!("go2rtc:{}", slugify(trimmed)),
            name: display_name,
            rtsp_url,
            snapshot_url,
            manufacturer: RtspSourceMode::Go2rtc.default_manufacturer().into(),
            model: Some("go2rtc Stream".into()),
            firmware_version: None,
            is_doorbell,
            is_battery: false,
            battery_pct: None,
            health: if producers_empty {
                ResourceHealth::Degraded
            } else {
                ResourceHealth::Healthy
            },
            source_mode: RtspSourceMode::Go2rtc,
            use_bridge_auth_for_snapshot: true,
            snapshot_username: None,
            snapshot_password: None,
        });
    }

    out.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });
    Ok(out)
}

fn parse_frigate_payload(
    payload: &Value,
    cfg: &RtspCamerasConfig,
    bridge_base: &str,
) -> IntegrationResult<Vec<ResolvedCamera>> {
    let Some(cams) = payload.get("cameras").and_then(Value::as_object) else {
        return Err(IntegrationError::Upstream(
            "Frigate /api/config did not contain a cameras map".into(),
        ));
    };

    let rtsp_host = format_host_for_url(&resolve_rtsp_host(cfg, bridge_base));
    let rtsp_port = cfg
        .rtsp_port
        .unwrap_or_else(|| RtspSourceMode::Frigate.default_rtsp_port());

    let mut out = Vec::new();
    for (cam_name, meta) in cams {
        if meta.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let encoded_name = percent_encode_component(cam_name);
        let raw_rtsp = format!("rtsp://{rtsp_host}:{rtsp_port}/{encoded_name}");
        let rtsp_url =
            inject_credentials(&raw_rtsp, cfg.username.as_deref(), cfg.password.as_deref());
        let snapshot_url = resolve_bridge_snapshot_url(
            None,
            bridge_base,
            &format!("/api/{encoded_name}/latest.jpg"),
            None,
        );
        let display_name = prettify_slug(cam_name);
        let is_doorbell = looks_like_doorbell(&display_name, cam_name);

        out.push(ResolvedCamera {
            external_id: format!("frigate:{}", slugify(cam_name)),
            name: display_name,
            rtsp_url,
            snapshot_url,
            manufacturer: RtspSourceMode::Frigate.default_manufacturer().into(),
            model: Some("Frigate Camera".into()),
            firmware_version: None,
            is_doorbell,
            is_battery: false,
            battery_pct: None,
            health: ResourceHealth::Healthy,
            source_mode: RtspSourceMode::Frigate,
            use_bridge_auth_for_snapshot: true,
            snapshot_username: None,
            snapshot_password: None,
        });
    }

    out.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });
    Ok(out)
}

#[async_trait]
impl IntegrationProvider for RtspCamerasProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "rtsp_cameras".to_string(),
            display_name: "RTSP, Wyze Bridge & IP Cameras".to_string(),
            description: "Connect Wyze cameras (via docker-wyze-bridge or Thingino RTSP), go2rtc, Frigate, or any direct RTSP IP camera (Reolink, Tapo, Amcrest, Hikvision, Dahua) for live HD streaming, Wall Mode, snapshots, and Apple HomeKit.".to_string(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "source_mode": {
                        "type": "string",
                        "enum": ["wyze_bridge", "go2rtc", "frigate", "manual"],
                        "default": "wyze_bridge",
                        "title": "Camera Source"
                    },
                    "bridge_url": {
                        "type": "string",
                        "title": "Bridge URL",
                        "description": "Local bridge URL (e.g. http://192.168.1.50:5000 for docker-wyze-bridge or http://192.168.1.50:1984 for go2rtc)"
                    },
                    "api_key": {
                        "type": "string",
                        "title": "Bridge API Key",
                        "format": "password"
                    },
                    "rtsp_host": {
                        "type": "string",
                        "title": "RTSP Host Override (optional)"
                    },
                    "rtsp_port": {
                        "type": "integer",
                        "title": "RTSP Port (default 8554)"
                    },
                    "username": {
                        "type": "string",
                        "title": "Username (optional)"
                    },
                    "password": {
                        "type": "string",
                        "title": "Password (optional)",
                        "format": "password"
                    },
                    "verify_tls": {
                        "type": "boolean",
                        "default": false,
                        "title": "Verify TLS certificate"
                    },
                    "cameras": {
                        "type": "array",
                        "title": "Direct RTSP Cameras",
                        "items": {
                            "type": "object",
                            "required": ["name", "rtsp_url"],
                            "properties": {
                                "name": { "type": "string" },
                                "rtsp_url": { "type": "string" },
                                "snapshot_url": { "type": "string" },
                                "username": { "type": "string" },
                                "password": { "type": "string", "format": "password" },
                                "manufacturer": { "type": "string" },
                                "model": { "type": "string" },
                                "is_doorbell": { "type": "boolean" }
                            }
                        }
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Streamable,
                CapabilityKind::Doorbell,
                CapabilityKind::BatteryMonitoring,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![],
            ui_schema: json!({
                "category": "network_security",
                "submit_label": "Connect RTSP Cameras",
                "supports_test_connection": true,
                "fields": [
                    { "key": "source_mode", "label": "Camera Source", "type": "select", "options": ["wyze_bridge", "go2rtc", "frigate", "manual"] },
                    { "key": "bridge_url", "label": "Bridge URL", "type": "url" },
                    { "key": "api_key", "label": "Bridge API Key", "type": "password" },
                    { "key": "rtsp_host", "label": "RTSP Host Override", "type": "text" },
                    { "key": "rtsp_port", "label": "RTSP Port", "type": "number" },
                    { "key": "username", "label": "Username", "type": "text" },
                    { "key": "password", "label": "Password", "type": "password" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "rtsp_cameras_form".into(),
                title: "Configure Camera Bridge or Direct RTSP".into(),
                description: "Connect docker-wyze-bridge, go2rtc, Frigate, or enter direct RTSP camera URLs.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "source_mode": { "type": "string", "enum": ["wyze_bridge", "go2rtc", "frigate", "manual"] },
                        "bridge_url": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Cameras" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Auto-discovery for docker-wyze-bridge, go2rtc, and Frigate camera bridges".into(),
                "Direct RTSP/RTSPS ingestion for Thingino, Reolink, TP-Link Tapo, Amcrest, Hikvision, Dahua, and ONVIF cameras".into(),
                "Low-latency browser live HD video with automatic codec/audio fallback (H.264/H.265 + PCM/AAC), Security Wall, and cached snapshots".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "IP Cameras & Doorbells (live RTP/SRTP video + snapshots via Sentinel HomeKit Bridge)".into(),
            ],
            vendor_app_dependencies: vec![
                "Initial Wi-Fi pairing remains in the camera vendor's app (or Thingino Web UI); Wyze Bridge handles cloud P2P-to-local-RTSP translation without flashing camera firmware.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Live video, Security Wall, snapshots, and Apple HomeKit work across all RTSP cameras. Historical NVR timeline scrubbing requires an NVR provider such as UniFi Protect.".into(),
                "H.265/HEVC cameras are automatically transcoded to H.264 by FFmpeg for universal browser playback.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP/RTSP(S)".into(),
                    port: "554 / 8554".into(),
                    multicast: false,
                    target: "Camera or local camera bridge (LAN)".into(),
                    purpose: "Live video ingestion and fallback JPEG frame capture".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP/HTTP(S)".into(),
                    port: "5000 / 1984 / 80".into(),
                    multicast: false,
                    target: "Optional bridge API (docker-wyze-bridge / go2rtc / Frigate)".into(),
                    purpose: "Automatic camera discovery, health polling, and instant JPEG snapshots".into(),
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
        let cameras = self.resolve_all_cameras(instance_id, &cfg).await?;
        Ok(cameras.iter().map(to_discovered_resource).collect())
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        let poll_interval = Duration::from_secs(cfg.poll_interval_secs);
        let mut last_health: HashMap<String, ResourceHealth> = HashMap::new();

        loop {
            tokio::select! {
                () = cancel.cancelled() => break,
                () = tokio::time::sleep(poll_interval) => {}
            }

            let cameras = match self.resolve_all_cameras(instance_id, &cfg).await {
                Ok(cams) => cams,
                Err(err) => {
                    tracing::debug!(
                        instance_id = %instance_id,
                        error = %err,
                        "rtsp_cameras watcher poll failed"
                    );
                    continue;
                }
            };

            for cam in cameras {
                let measured_health = if cam.source_mode == RtspSourceMode::Manual {
                    probe_rtsp_tcp_health(&cam.rtsp_url).await
                } else {
                    cam.health
                };

                let prev = last_health.insert(cam.external_id.clone(), measured_health);
                if prev.is_some_and(|p| p == measured_health) {
                    continue;
                }

                let online = measured_health == ResourceHealth::Healthy
                    || measured_health == ResourceHealth::Degraded;
                let event = ProviderEvent {
                    external_resource_id: Some(cam.external_id.clone()),
                    event_type: if online {
                        "camera.online".to_string()
                    } else {
                        "camera.offline".to_string()
                    },
                    state_patch: Some(json!({ "online": online })),
                    health: Some(measured_health),
                    payload: json!({
                        "source_mode": cam.source_mode.as_str(),
                        "online": online,
                    }),
                };
                if tx.send(event).await.is_err() {
                    break;
                }
            }
        }

        Ok(())
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
        command_name: &str,
        _input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        Err(IntegrationError::UnsupportedCommand(format!(
            "command '{command_name}' is not supported by rtsp_cameras"
        )))
    }

    fn as_media_provider(&self) -> Option<&dyn CameraMediaProvider> {
        Some(self)
    }
}

#[async_trait]
impl CameraMediaProvider for RtspCamerasProvider {
    async fn fetch_snapshot(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        if !lens_id.is_empty() && lens_id != "main" {
            return Err(IntegrationError::UnsupportedCommand(format!(
                "lens '{lens_id}' not supported by rtsp_cameras"
            )));
        }
        let cfg = Self::parse_config(config)?;
        let cache_key = (instance_id, external_resource_id.to_string());

        if let Some(cached) = self.snapshots.read().await.get(&cache_key)
            && cached.fetched_at.elapsed() < SNAPSHOT_CACHE_TTL
        {
            return Ok(cached.bytes.clone());
        }

        // Single-flight per camera so rapid dashboard grid refreshes never hammer a single-slot camera
        let lock = self
            .snapshot_lock_for(instance_id, external_resource_id)
            .await;
        let _guard = lock.lock().await;

        if let Some(cached) = self.snapshots.read().await.get(&cache_key)
            && cached.fetched_at.elapsed() < SNAPSHOT_CACHE_TTL
        {
            return Ok(cached.bytes.clone());
        }

        let cam = self
            .get_resolved_camera(instance_id, &cfg, external_resource_id)
            .await?;

        let bytes = if let Some(ref snap_url) = cam.snapshot_url
            && let Some(jpeg) = Self::fetch_http_snapshot(&cfg, &cam, snap_url).await
        {
            jpeg
        } else {
            Self::grab_ffmpeg_snapshot(&cam.rtsp_url).await?
        };

        self.snapshots.write().await.insert(
            cache_key,
            CachedSnapshot {
                bytes: bytes.clone(),
                fetched_at: Instant::now(),
            },
        );
        Ok(bytes)
    }

    async fn provision_stream(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        lens_id: &str,
        _quality: &str,
    ) -> IntegrationResult<StreamEndpoint> {
        if !lens_id.is_empty() && lens_id != "main" {
            return Err(IntegrationError::UnsupportedCommand(format!(
                "lens '{lens_id}' not supported by rtsp_cameras"
            )));
        }
        let cfg = Self::parse_config(config)?;
        let cam = self
            .get_resolved_camera(instance_id, &cfg, external_resource_id)
            .await?;
        validate_stream_url(&cam.rtsp_url)?;

        Ok(StreamEndpoint {
            source: StreamSource::Rtsp { url: cam.rtsp_url },
            lens_id: "main".to_string(),
            codec_video: "H264".to_string(),
            codec_audio: Some("AAC".to_string()),
            width: 1920,
            height: 1080,
            fps: 20,
        })
    }
}

async fn probe_rtsp_tcp_health(rtsp_url: &str) -> ResourceHealth {
    let Some((host, port)) = extract_host_port(rtsp_url) else {
        return ResourceHealth::Unknown;
    };
    let target = format!("{}:{port}", format_host_for_url(&host));
    match tokio::time::timeout(TCP_PROBE_TIMEOUT, tokio::net::TcpStream::connect(&target)).await {
        Ok(Ok(_)) => ResourceHealth::Healthy,
        _ => ResourceHealth::Unreachable,
    }
}

fn clean_opt(opt: Option<String>) -> Option<String> {
    opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn is_valid_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8
}

fn looks_like_doorbell(name: &str, model: &str) -> bool {
    let combined = format!("{name} {model}").to_ascii_lowercase();
    combined.contains("doorbell")
        || combined.contains("wyzedb")
        || combined.contains("gw_be1")
        || combined.contains("vdb")
}

fn infer_manufacturer(rtsp_url: &str, model: Option<&str>) -> String {
    let hay = format!("{} {}", rtsp_url, model.unwrap_or("")).to_ascii_lowercase();
    if hay.contains("wyze") || hay.contains("thingino") {
        "Wyze".into()
    } else if hay.contains("reolink") || hay.contains("h264preview_") {
        "Reolink".into()
    } else if hay.contains("tapo") || hay.contains("/stream1") {
        "TP-Link".into()
    } else if hay.contains("amcrest") || hay.contains("dahua") {
        "Amcrest".into()
    } else if hay.contains("hikvision") || hay.contains("streaming/channels") {
        "Hikvision".into()
    } else {
        "RTSP".into()
    }
}

fn slugify(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn prettify_slug(slug: &str) -> String {
    slug.split(['-', '_', '.'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn short_hash(input: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(input.as_bytes());
    hex::encode(&digest[..4])
}

/// Validates an RTSP/RTSPS stream URL and blocks dangerous schemes or FFmpeg option injection.
pub fn validate_stream_url(raw: &str) -> IntegrationResult<()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(IntegrationError::InvalidConfig(
            "rtsp_url cannot be empty".into(),
        ));
    }
    if trimmed.starts_with('-') {
        return Err(IntegrationError::InvalidConfig(
            "rtsp_url cannot start with '-'".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(IntegrationError::InvalidConfig(
            "rtsp_url cannot contain whitespace or control characters".into(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("rtsp://") && !lower.starts_with("rtsps://") {
        return Err(IntegrationError::InvalidConfig(
            "stream URL must start with rtsp:// or rtsps://".into(),
        ));
    }
    if extract_host_port(trimmed).is_none() {
        return Err(IntegrationError::InvalidConfig(
            "rtsp_url must include a valid host".into(),
        ));
    }
    Ok(())
}

/// Validates an HTTP/HTTPS bridge or snapshot URL.
pub fn validate_http_url(raw: &str) -> IntegrationResult<()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(IntegrationError::InvalidConfig(
            "URL cannot be empty".into(),
        ));
    }
    if trimmed.starts_with('-') {
        return Err(IntegrationError::InvalidConfig(
            "URL cannot start with '-'".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(IntegrationError::InvalidConfig(
            "URL cannot contain whitespace or control characters".into(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(IntegrationError::InvalidConfig(
            "URL must start with http:// or https://".into(),
        ));
    }
    if extract_host_port(trimmed).is_none() {
        return Err(IntegrationError::InvalidConfig(
            "URL must include a valid host".into(),
        ));
    }
    Ok(())
}

fn percent_encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let is_unreserved =
            byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'.' | b'_' | b'~');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Injects percent-encoded credentials into a URL if it doesn't already have userinfo.
#[must_use]
pub fn inject_credentials(url: &str, username: Option<&str>, password: Option<&str>) -> String {
    let Some(user) = username.map(str::trim).filter(|s| !s.is_empty()) else {
        return url.to_string();
    };
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_string();
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.contains('@') {
        return url.to_string();
    }
    let encoded_user = percent_encode_component(user);
    let userinfo = match password.filter(|p| !p.is_empty()) {
        Some(pass) => format!("{encoded_user}:{}", percent_encode_component(pass)),
        None => encoded_user,
    };
    format!("{scheme}://{userinfo}@{rest}")
}

/// Redacts embedded credentials from an RTSP/HTTP URL so passwords never leak in logs or metadata.
#[must_use]
pub fn redact_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_string();
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let suffix = &rest[authority_end..];
    let Some((userinfo, hostport)) = authority.rsplit_once('@') else {
        return url.to_string();
    };
    let redacted_user = match userinfo.split_once(':') {
        Some((user, _)) if !user.is_empty() => format!("{user}:***"),
        _ => "***".to_string(),
    };
    format!("{scheme}://{redacted_user}@{hostport}{suffix}")
}

fn redact_all_urls_in_text(text: &str) -> String {
    text.split_whitespace()
        .map(|tok| {
            let trimmed = tok.trim_matches(|c: char| matches!(c, '\'' | '"' | ',' | ')' | '('));
            if trimmed.contains("://") && trimmed.contains('@') {
                tok.replace(trimmed, &redact_url(trimmed))
            } else {
                tok.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Extracts `(host, port)` from an `rtsp://`, `rtsps://`, `http://`, or `https://` URL.
#[must_use]
pub fn extract_host_port(url: &str) -> Option<(String, u16)> {
    let (scheme, rest) = url.split_once("://")?;
    let default_port: u16 = match scheme.to_ascii_lowercase().as_str() {
        "rtsp" => 554,
        "rtsps" => 322,
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let hostport = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    if hostport.is_empty() {
        return None;
    }

    // Handle bracketed IPv6: [::1]:8554 or [fe80::1]
    if let Some(after_open) = hostport.strip_prefix('[') {
        let (ipv6, tail) = after_open.split_once(']')?;
        if ipv6.is_empty() {
            return None;
        }
        if tail.is_empty() {
            return Some((ipv6.to_string(), default_port));
        }
        let port = tail.strip_prefix(':')?.parse::<u16>().ok()?;
        return Some((ipv6.to_string(), port));
    }

    if let Some((host, port_str)) = hostport.rsplit_once(':') {
        if host.is_empty() {
            return None;
        }
        let port = port_str.parse::<u16>().ok()?;
        Some((host.to_string(), port))
    } else {
        Some((hostport.to_string(), default_port))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_blocks_unsafe_rtsp_urls() {
        assert!(validate_stream_url("rtsp://192.168.1.50:8554/front-door").is_ok());
        assert!(validate_stream_url("rtsps://cam.local:322/stream1").is_ok());
        assert!(validate_stream_url("-i /etc/passwd").is_err());
        assert!(validate_stream_url("file:///etc/passwd").is_err());
        assert!(validate_stream_url("pipe:0").is_err());
        assert!(validate_stream_url("http://192.168.1.50/stream").is_err());
        assert!(validate_stream_url("rtsp://192.168.1.50/stream with space").is_err());
    }

    #[test]
    fn injects_percent_encoded_credentials_and_redacts_cleanly() {
        let injected = inject_credentials(
            "rtsp://192.168.1.50:8554/front-door",
            Some("admin"),
            Some("p@ss:w/rd#1!"),
        );
        assert_eq!(
            injected,
            "rtsp://admin:p%40ss%3Aw%2Frd%231%21@192.168.1.50:8554/front-door"
        );
        assert_eq!(
            redact_url(&injected),
            "rtsp://admin:***@192.168.1.50:8554/front-door"
        );

        // Does not overwrite existing credentials
        let untouched = inject_credentials(
            "rtsp://existing:secret@192.168.1.50:554/live",
            Some("other"),
            Some("otherpass"),
        );
        assert_eq!(untouched, "rtsp://existing:secret@192.168.1.50:554/live");
        assert_eq!(
            redact_url(&untouched),
            "rtsp://existing:***@192.168.1.50:554/live"
        );
    }

    #[test]
    fn extracts_host_and_port_across_ipv4_hostname_and_ipv6() {
        assert_eq!(
            extract_host_port("rtsp://user:pass@192.168.1.25/stream1"),
            Some(("192.168.1.25".into(), 554))
        );
        assert_eq!(
            extract_host_port("rtsp://192.168.1.25:8554/front-porch"),
            Some(("192.168.1.25".into(), 8554))
        );
        assert_eq!(
            extract_host_port("http://[::1]:5000/api"),
            Some(("::1".into(), 5000))
        );
    }

    #[test]
    fn parses_wyze_bridge_map_with_doorbell_and_rewrites_localhost() {
        let payload = json!({
            "cameras": {
                "front-doorbell": {
                    "nickname": "Front Doorbell",
                    "name_uri": "front-doorbell",
                    "product_model": "WYZEDB3",
                    "model_name": "Wyze Video Doorbell Pro",
                    "firmware_ver": "1.0.73",
                    "connected": true,
                    "enabled": true,
                    "streams": {
                        "rtsp": "rtsp://0.0.0.0:8554/front-doorbell"
                    },
                    "img_url": "/img/front-doorbell.jpg"
                },
                "backyard-v3": {
                    "nickname": "Backyard Cam",
                    "name_uri": "backyard-v3",
                    "product_model": "WYZE_CAKP2JFUS",
                    "model_name": "Wyze Cam v3",
                    "connected": false,
                    "enabled": true,
                    "streams": {
                        "rtsp": "rtsp://192.168.1.50:8554/backyard-v3"
                    }
                },
                "disabled-cam": {
                    "nickname": "Bedroom",
                    "name_uri": "bedroom",
                    "enabled": false
                }
            }
        });

        let cfg = RtspCamerasProvider::parse_config(&json!({
            "source_mode": "wyze_bridge",
            "bridge_url": "http://192.168.1.50:5000",
            "api_key": "secret123",
            "username": "wb",
            "password": "p@ss"
        }))
        .expect("config should parse");

        let cams = parse_wyze_bridge_payload(&payload, &cfg, "http://192.168.1.50:5000")
            .expect("wyze payload should parse");
        assert_eq!(cams.len(), 2);

        let backyard = cams
            .iter()
            .find(|c| c.external_id == "wyze:backyard-v3")
            .unwrap();
        assert_eq!(backyard.health, ResourceHealth::Unreachable);
        assert!(!backyard.is_doorbell);

        let doorbell = cams
            .iter()
            .find(|c| c.external_id == "wyze:front-doorbell")
            .unwrap();
        assert!(doorbell.is_doorbell);
        assert_eq!(doorbell.health, ResourceHealth::Healthy);
        assert_eq!(
            doorbell.rtsp_url,
            "rtsp://wb:p%40ss@192.168.1.50:8554/front-doorbell"
        );
        assert_eq!(
            doorbell.snapshot_url.as_deref(),
            Some("http://192.168.1.50:5000/img/front-doorbell.jpg?api=secret123")
        );

        let resource = to_discovered_resource(doorbell);
        assert_eq!(resource.kind, ResourceKind::Doorbell);
        assert_eq!(
            resource.metadata.get("supports_timeline"),
            Some(&json!(false))
        );
        assert_eq!(
            resource.metadata.get("rtsp_url_redacted"),
            Some(&json!("rtsp://wb:***@192.168.1.50:8554/front-doorbell"))
        );
    }

    #[test]
    fn parses_go2rtc_and_frigate_payloads() {
        let go2rtc_cfg = RtspCamerasProvider::parse_config(&json!({
            "source_mode": "go2rtc",
            "bridge_url": "http://192.168.1.60:1984"
        }))
        .unwrap();
        let go2rtc_cams = parse_go2rtc_payload(
            &json!({
                "driveway_cam": { "producers": [{"url": "rtsp://..."}], "consumers": [] },
                "porch_doorbell": { "producers": [], "consumers": [] }
            }),
            &go2rtc_cfg,
            "http://192.168.1.60:1984",
        )
        .unwrap();
        assert_eq!(go2rtc_cams.len(), 2);
        assert_eq!(go2rtc_cams[0].name, "Driveway Cam");
        assert_eq!(
            go2rtc_cams[0].rtsp_url,
            "rtsp://192.168.1.60:8554/driveway_cam"
        );
        assert!(go2rtc_cams[1].is_doorbell);
        assert_eq!(go2rtc_cams[1].health, ResourceHealth::Degraded);

        let frigate_cfg = RtspCamerasProvider::parse_config(&json!({
            "source_mode": "frigate",
            "bridge_url": "http://192.168.1.70:5000"
        }))
        .unwrap();
        let frigate_cams = parse_frigate_payload(
            &json!({
                "cameras": {
                    "garage": { "enabled": true },
                    "disabled_cam": { "enabled": false }
                }
            }),
            &frigate_cfg,
            "http://192.168.1.70:5000",
        )
        .unwrap();
        assert_eq!(frigate_cams.len(), 1);
        assert_eq!(frigate_cams[0].external_id, "frigate:garage");
        assert_eq!(
            frigate_cams[0].snapshot_url.as_deref(),
            Some("http://192.168.1.70:5000/api/garage/latest.jpg")
        );
    }

    #[test]
    fn validates_manual_and_bridge_configs() {
        let provider = RtspCamerasProvider::new();
        assert!(
            provider
                .validate_config(&json!({
                    "source_mode": "manual",
                    "cameras": []
                }))
                .is_err()
        );
        assert!(
            provider
                .validate_config(&json!({
                    "source_mode": "manual",
                    "cameras": [{
                        "name": "Garage Wyze v3",
                        "rtsp_url": "rtsp://192.168.1.90/ch0"
                    }]
                }))
                .is_ok()
        );
        assert!(
            provider
                .validate_config(&json!({
                    "source_mode": "wyze_bridge"
                }))
                .is_err()
        );
    }
}
