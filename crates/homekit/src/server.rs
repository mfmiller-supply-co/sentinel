//! HomeKit HAP-IP Bridge Runtime: persistent identity, mDNS advertisement,
//! Pair-Setup / Pair-Verify TCP server, selective accessory publication, and diagnostics.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::Utc;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock, broadcast, oneshot};
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;

use sentinel_core::{Resource, ResourceId, StreamEndpoint, StreamSource};
use sentinel_storage::{HomeKitBridgeRecord, HomeKitPairingRecord, Store};

use crate::accessories::{
    build_bridge_accessory, build_resource_accessory, category, extract_state_hs,
};
use crate::crypto::{
    HapSessionCipher, PairVerifySession, SrpServerSession, aead_decrypt, aead_encrypt, hkdf_sha512,
};
use crate::media::{RtspStreamProbe, probe_rtsp_stream};
use crate::setup_uri::{build_setup_uri, compute_setup_hash};
use crate::tlv8;

/// Host-supplied delegate connecting the HomeKit bridge to integration providers
/// for live camera media and two-way accessory control (lights, switches, outlets).
#[async_trait]
pub trait HomeKitMediaDelegate: Send + Sync {
    async fn fetch_snapshot(&self, resource_id: ResourceId) -> anyhow::Result<Vec<u8>>;
    async fn resolve_stream_url(&self, resource_id: ResourceId) -> anyhow::Result<String>;

    /// Lens-aware snapshot fetch (defaults to `fetch_snapshot`).
    async fn fetch_snapshot_for_lens(
        &self,
        resource_id: ResourceId,
        _lens_id: &str,
    ) -> anyhow::Result<Vec<u8>> {
        self.fetch_snapshot(resource_id).await
    }

    /// Resolves a canonical `StreamEndpoint` (supporting `StreamSource`) for the given lens.
    async fn resolve_stream_endpoint(
        &self,
        resource_id: ResourceId,
        lens_id: &str,
    ) -> anyhow::Result<StreamEndpoint> {
        let url = self.resolve_stream_url(resource_id).await?;
        Ok(StreamEndpoint {
            source: StreamSource::Rtsp { url },
            lens_id: lens_id.to_string(),
            codec_video: String::new(),
            codec_audio: None,
            width: 0,
            height: 0,
            fps: 0,
        })
    }

    async fn execute_characteristic_command(
        &self,
        _resource_id: ResourceId,
        _command_name: &str,
        _input: Value,
    ) -> anyhow::Result<()> {
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct HapEventNotification {
    pub aid: i32,
    pub iid: u64,
    pub value: Value,
}

#[derive(Debug, Clone)]
struct PreparedCameraStream {
    aid: i32,
    session_id: Vec<u8>,
    controller_ip: String,
    controller_video_port: u16,
    controller_audio_port: u16,
    local_video_port: u16,
    local_audio_port: u16,
    video_srtp_b64: String,
    audio_srtp_b64: String,
    video_ssrc: u32,
    audio_ssrc: u32,
}

struct ActiveCameraStream {
    aid: i32,
    status_iid: u64,
    stop_tx: Option<oneshot::Sender<()>>,
}

struct CachedProbe {
    probe: RtspStreamProbe,
    probed_at: Instant,
}

#[derive(Default)]
struct CameraStreamManager {
    prepared_by_session: HashMap<Vec<u8>, PreparedCameraStream>,
    latest_setup_resp_by_char: HashMap<(i32, u64), String>,
    latest_selected_by_char: HashMap<(i32, u64), String>,
    streaming_status_by_char: HashMap<(i32, u64), String>,
    active_by_session: HashMap<Vec<u8>, ActiveCameraStream>,
    probes_by_resource: HashMap<ResourceId, CachedProbe>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomeKitStatus {
    pub enabled: bool,
    pub running: bool,
    pub bridge_name: String,
    pub device_id: String,
    pub setup_code: String,
    pub setup_uri: String,
    pub setup_hash: String,
    pub config_number: i32,
    pub port: u16,
    pub mdns_active: bool,
    pub ffmpeg_available: bool,
    pub paired_controllers: usize,
    pub published_accessories: usize,
}

#[derive(Clone)]
pub struct HomeKitBridge {
    store: Store,
    mdns_enabled: bool,
    ffmpeg_path: String,
    running: Arc<RwLock<bool>>,
    mdns_active: Arc<RwLock<bool>>,
    bound_addr: Arc<RwLock<Option<SocketAddr>>>,
    mdns_daemon: Arc<RwLock<Option<ServiceDaemon>>>,
    media_delegate: Arc<RwLock<Option<Arc<dyn HomeKitMediaDelegate>>>>,
    bridge_state_lock: Arc<Mutex<()>>,
    streams: Arc<Mutex<CameraStreamManager>>,
    event_tx: broadcast::Sender<HapEventNotification>,
}

impl HomeKitBridge {
    #[must_use]
    pub fn new(store: Store, mdns_enabled: bool, ffmpeg_path: impl Into<String>) -> Self {
        let (event_tx, _) = broadcast::channel(256);
        Self {
            store,
            mdns_enabled,
            ffmpeg_path: ffmpeg_path.into(),
            running: Arc::new(RwLock::new(false)),
            mdns_active: Arc::new(RwLock::new(false)),
            bound_addr: Arc::new(RwLock::new(None)),
            mdns_daemon: Arc::new(RwLock::new(None)),
            media_delegate: Arc::new(RwLock::new(None)),
            bridge_state_lock: Arc::new(Mutex::new(())),
            streams: Arc::new(Mutex::new(CameraStreamManager::default())),
            event_tx,
        }
    }

    pub async fn set_media_delegate(&self, delegate: Arc<dyn HomeKitMediaDelegate>) {
        *self.media_delegate.write().await = Some(delegate);
    }

    /// Background warmup: pre-resolves RTSP URLs and probes video/audio codecs for all
    /// published cameras so the very first tap in Apple Home launches FFmpeg in <10ms.
    pub async fn warm_camera_probes(&self) {
        let Ok(published) = self.store.list_homekit_published().await else {
            return;
        };
        let Some(delegate) = self.media_delegate.read().await.clone() else {
            return;
        };
        for p in published.into_iter().filter(|p| p.published) {
            if let Ok(endpoint) = delegate
                .resolve_stream_endpoint(p.resource_id, "main")
                .await
                && let Some(rtsp_url) = endpoint.source.rtsp_url()
                && let Some(probe) = probe_rtsp_stream(&self.ffmpeg_path, rtsp_url).await
            {
                tracing::info!(
                    aid = p.aid,
                    lens_id = %endpoint.lens_id,
                    codec = %probe.video_codec,
                    profile = ?probe.video_profile,
                    level = probe.video_level,
                    width = probe.width,
                    height = probe.height,
                    has_audio = probe.has_audio,
                    audio_codec = ?probe.audio_codec,
                    passthrough_safe = probe.is_homekit_passthrough_safe(),
                    "Probed HomeKit camera RTSP stream"
                );
                self.streams.lock().await.probes_by_resource.insert(
                    p.resource_id,
                    CachedProbe {
                        probe,
                        probed_at: Instant::now(),
                    },
                );
            }
        }
    }

    /// Broadcasts a live characteristic update (`EVENT/1.0 200 OK`) to all subscribed
    /// Apple Home controllers whenever a bridged resource emits a motion, doorbell, or contact event.
    pub async fn notify_resource_event(
        &self,
        resource_id: ResourceId,
        event_type: &str,
        state: &Value,
    ) {
        let Ok(published) = self.store.list_homekit_published().await else {
            return;
        };
        let Some(pub_rec) = published
            .iter()
            .find(|p| p.published && p.resource_id == resource_id)
        else {
            return;
        };
        let Ok(res) = self.store.get_resource(resource_id).await else {
            return;
        };
        let acc = build_resource_accessory(&res, pub_rec);

        let find_iid = |svc_type: &str, char_type: &str| -> Option<u64> {
            acc.services
                .iter()
                .find(|s| s.service_type == svc_type)
                .and_then(|s| s.characteristics.iter().find(|c| c.char_type == char_type))
                .map(|c| c.iid)
        };

        match event_type {
            "doorbell.ring" => {
                if let Some(iid) = find_iid("121", "73") {
                    let _ = self.event_tx.send(HapEventNotification {
                        aid: pub_rec.aid,
                        iid,
                        value: json!(0),
                    });
                    tracing::info!(aid = pub_rec.aid, iid, resource = %res.name, "Pushed HomeKit doorbell ring event");
                }
            }
            "motion.detected" | "smart.detected" => {
                if let Some(iid) = find_iid("85", "22") {
                    let detected = state
                        .get("motion_detected")
                        .and_then(Value::as_bool)
                        .unwrap_or(true);
                    let _ = self.event_tx.send(HapEventNotification {
                        aid: pub_rec.aid,
                        iid,
                        value: json!(detected),
                    });
                    tracing::debug!(
                        aid = pub_rec.aid,
                        iid,
                        detected,
                        "Pushed HomeKit motion event"
                    );
                }
            }
            "contact.changed" => {
                if let Some(iid) = find_iid("80", "6A") {
                    let open = state.get("open").and_then(Value::as_bool).unwrap_or(false);
                    let _ = self.event_tx.send(HapEventNotification {
                        aid: pub_rec.aid,
                        iid,
                        value: json!(u8::from(open)),
                    });
                }
            }
            "light.updated"
            | "resource.state_changed"
            | "state.changed"
            | "appliance.updated"
            | "switch.updated"
            | "sound_machine.updated" => {
                Self::push_switch_or_light_events(&self.event_tx, pub_rec.aid, &find_iid, state);
            }
            other
                if other.ends_with(".state_changed")
                    || other.ends_with(".state.updated")
                    || other.ends_with(".updated") =>
            {
                Self::push_switch_or_light_events(&self.event_tx, pub_rec.aid, &find_iid, state);
            }
            _ => {}
        }
    }

    fn push_switch_or_light_events<F>(
        event_tx: &broadcast::Sender<HapEventNotification>,
        aid: i32,
        find_iid: &F,
        state: &Value,
    ) where
        F: Fn(&str, &str) -> Option<u64>,
    {
        let svc = if find_iid("43", "25").is_some() {
            "43"
        } else {
            "49"
        };
        if let Some(on) = state.get("on").and_then(Value::as_bool)
            && let Some(iid) = find_iid(svc, "25")
        {
            let _ = event_tx.send(HapEventNotification {
                aid,
                iid,
                value: json!(on),
            });
        }
        if let Some(bri) = state.get("brightness").and_then(Value::as_f64)
            && let Some(iid) = find_iid("43", "8")
        {
            let _ = event_tx.send(HapEventNotification {
                aid,
                iid,
                value: json!(bri.round().clamp(0.0, 100.0) as i64),
            });
        }
        let has_color = state.get("hue").is_some()
            || state.get("saturation").is_some()
            || state.get("rgb").is_some();
        if has_color {
            let (hue, sat) = extract_state_hs(state);
            if let Some(iid) = find_iid("43", "13") {
                let _ = event_tx.send(HapEventNotification {
                    aid,
                    iid,
                    value: json!(hue.round()),
                });
            }
            if let Some(iid) = find_iid("43", "2F") {
                let _ = event_tx.send(HapEventNotification {
                    aid,
                    iid,
                    value: json!(sat.round()),
                });
            }
        }
        if let Some(kelvin) = state.get("color_temp_k").and_then(Value::as_f64)
            && let Some(iid) = find_iid("43", "CE")
        {
            let mireds = (1_000_000.0 / kelvin.clamp(2000.0, 7142.0))
                .round()
                .clamp(140.0, 500.0) as i64;
            let _ = event_tx.send(HapEventNotification {
                aid,
                iid,
                value: json!(mireds),
            });
        }
    }

    /// Re-registers the `_hap._tcp.local.` TXT record whenever pairing status (`sf`)
    /// or configuration number (`c#`) changes.
    pub async fn refresh_mdns(&self) {
        if !self.mdns_enabled {
            return;
        }
        let Some(port) = self.bound_addr.read().await.map(|a| a.port()) else {
            return;
        };
        let Ok(state) = self.ensure_bridge_state("Sentinel Bridge", port).await else {
            return;
        };
        let Ok(pairings) = self.store.list_homekit_pairings().await else {
            return;
        };
        let sf = if pairings.is_empty() { "1" } else { "0" };
        let daemon_guard = self.mdns_daemon.read().await;
        if let Some(daemon) = daemon_guard.as_ref() {
            if let Err(err) = register_mdns_service(daemon, &state, port, sf) {
                tracing::warn!(error = %err, "failed to refresh HomeKit mDNS TXT record");
            } else {
                tracing::info!(
                    sf = sf,
                    config_number = state.config_number,
                    "Refreshed HomeKit mDNS advertisement"
                );
            }
        }
    }

    /// Loads or deterministically initializes the persistent HomeKit bridge identity.
    pub async fn ensure_bridge_state(
        &self,
        bridge_name: &str,
        port: u16,
    ) -> anyhow::Result<HomeKitBridgeRecord> {
        let _guard = self.bridge_state_lock.lock().await;
        if let Some(existing) = self.store.load_homekit_bridge().await? {
            return Ok(existing);
        }
        let (device_id, setup_code, setup_id, seed) = {
            let mut rng = rand::rng();
            let mut mac = [0u8; 6];
            rng.fill_bytes(&mut mac);
            mac[0] = (mac[0] | 0x02) & 0xFE; // locally administered unicast
            let device_id = format!(
                "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
                mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
            );
            let setup_code = generate_valid_pin();
            let setup_id = generate_setup_id();
            let mut seed = [0u8; 32];
            rng.fill_bytes(&mut seed);
            (device_id, setup_code, setup_id, seed)
        };
        let now = Utc::now();
        let record = HomeKitBridgeRecord {
            bridge_name: bridge_name.to_string(),
            device_id,
            setup_code,
            setup_id,
            config_number: 1,
            port: i32::from(port),
            ed25519_seed: seed,
            created_at: now,
            updated_at: now,
        };
        self.store.save_homekit_bridge(&record).await?;
        Ok(record)
    }

    pub async fn status(&self) -> anyhow::Result<HomeKitStatus> {
        let rec = self.ensure_bridge_state("Sentinel Bridge", 51827).await?;
        let pairings = self.store.list_homekit_pairings().await?;
        let published = self.store.list_homekit_published().await?;
        let pub_count = published.iter().filter(|p| p.published).count();
        let ffmpeg_available = crate::media::probe_ffmpeg(&self.ffmpeg_path).await;
        let setup_uri = build_setup_uri(category::BRIDGE as u8, &rec.setup_code, &rec.setup_id);
        let setup_hash = compute_setup_hash(&rec.setup_id, &rec.device_id);
        let actual_port = self
            .bound_addr
            .read()
            .await
            .map(|a| a.port())
            .unwrap_or(rec.port as u16);

        Ok(HomeKitStatus {
            enabled: true,
            running: *self.running.read().await,
            bridge_name: rec.bridge_name,
            device_id: rec.device_id,
            setup_code: rec.setup_code,
            setup_uri,
            setup_hash,
            config_number: rec.config_number,
            port: actual_port,
            mdns_active: *self.mdns_active.read().await,
            ffmpeg_available,
            paired_controllers: pairings.len(),
            published_accessories: pub_count,
        })
    }

    pub async fn build_accessories_payload(&self) -> anyhow::Result<Value> {
        let rec = self.ensure_bridge_state("Sentinel Bridge", 51827).await?;
        let resources = self.store.list_resources().await?;
        let published = self.store.list_homekit_published().await?;
        let by_id: BTreeMap<ResourceId, &Resource> = resources.iter().map(|r| (r.id, r)).collect();

        let mut accessories = vec![build_bridge_accessory(&rec.bridge_name, &rec.device_id)];
        for p in published.iter().filter(|p| p.published) {
            if let Some(res) = by_id.get(&p.resource_id) {
                accessories.push(build_resource_accessory(res, p));
            }
        }
        Ok(json!({ "accessories": accessories }))
    }

    /// Runs the native HAP-IP TCP listener and optional mDNS `_hap._tcp.local.` advertiser.
    pub async fn run(
        &self,
        bridge_name: String,
        port: u16,
        cancel: CancellationToken,
    ) -> anyhow::Result<()> {
        let state = self.ensure_bridge_state(&bridge_name, port).await?;
        let listener = TcpListener::bind(("0.0.0.0", port)).await?;
        let local_addr = listener.local_addr()?;
        *self.bound_addr.write().await = Some(local_addr);
        *self.running.write().await = true;

        if self.mdns_enabled {
            match advertise_mdns(&state, local_addr.port(), &self.store).await {
                Ok(d) => {
                    *self.mdns_daemon.write().await = Some(d);
                    *self.mdns_active.write().await = true;
                }
                Err(err) => {
                    tracing::warn!(error = %err, "HomeKit mDNS advertisement unavailable in current environment");
                }
            }
        }

        tracing::info!(
            port = local_addr.port(),
            device_id = %state.device_id,
            "Native Rust HomeKit HAP-IP server listening"
        );

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, peer)) => {
                            let bridge = self.clone();
                            tokio::spawn(async move {
                                if let Err(e) = handle_hap_connection(stream, peer, bridge).await {
                                    tracing::debug!(peer = %peer, error = %e, "HAP connection closed");
                                }
                            });
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "HAP TCP accept error");
                        }
                    }
                }
            }
        }

        if let Some(daemon) = self.mdns_daemon.write().await.take() {
            let _ = daemon.shutdown();
        }
        *self.mdns_active.write().await = false;
        *self.running.write().await = false;
        Ok(())
    }
}

fn register_mdns_service(
    daemon: &ServiceDaemon,
    state: &HomeKitBridgeRecord,
    port: u16,
    sf: &str,
) -> anyhow::Result<()> {
    let sh = compute_setup_hash(&state.setup_id, &state.device_id);
    let props = [
        ("c#", state.config_number.to_string()),
        ("ff", "0".to_string()),
        ("id", state.device_id.clone()),
        ("md", state.bridge_name.clone()),
        ("pv", "1.1".to_string()),
        ("s#", "1".to_string()),
        ("sf", sf.to_string()),
        ("ci", category::BRIDGE.to_string()),
        ("sh", sh),
    ];
    let host = format!(
        "{}.local.",
        state.bridge_name.replace(' ', "-").to_ascii_lowercase()
    );
    let service = ServiceInfo::new(
        "_hap._tcp.local.",
        &state.bridge_name,
        &host,
        "",
        port,
        &props[..],
    )?
    .enable_addr_auto();
    daemon.register(service)?;
    Ok(())
}

async fn advertise_mdns(
    state: &HomeKitBridgeRecord,
    port: u16,
    store: &Store,
) -> anyhow::Result<ServiceDaemon> {
    let daemon = ServiceDaemon::new()?;
    let pairings = store.list_homekit_pairings().await?;
    let sf = if pairings.is_empty() { "1" } else { "0" };
    register_mdns_service(&daemon, state, port, sf)?;
    Ok(daemon)
}

/// Reads a single complete HTTP/1.1 request from either plaintext or HAP-encrypted stream,
/// properly handling TCP packet fragmentation and `Content-Length` framing.
async fn read_hap_http_request(
    stream: &mut TcpStream,
    cipher: &mut Option<HapSessionCipher>,
    wire_buf: &mut Vec<u8>,
    plain_buf: &mut Vec<u8>,
) -> anyhow::Result<Option<(String, String, Vec<u8>)>> {
    let mut tmp = [0u8; 4096];
    loop {
        if let Some(c) = cipher.as_mut() {
            // Drain all complete encrypted HAP frames from wire_buf into plain_buf
            while wire_buf.len() >= 2 {
                let chunk_len = u16::from_le_bytes([wire_buf[0], wire_buf[1]]) as usize;
                let frame_len = 2 + chunk_len + 16;
                if wire_buf.len() < frame_len {
                    break;
                }
                let decrypted = c.decrypt_frame(&wire_buf[..frame_len])?;
                plain_buf.extend_from_slice(&decrypted);
                wire_buf.drain(..frame_len);
            }
        } else if !wire_buf.is_empty() {
            plain_buf.extend_from_slice(wire_buf);
            wire_buf.clear();
        }

        if let Some(header_end) = plain_buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let header_str = String::from_utf8_lossy(&plain_buf[..header_end]);
            let content_len = header_str
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let total_len = header_end + 4 + content_len;
            if plain_buf.len() >= total_len {
                let req_bytes: Vec<u8> = plain_buf.drain(..total_len).collect();
                return Ok(Some(parse_http_request(&req_bytes)));
            }
        }

        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Ok(None);
        }
        wire_buf.extend_from_slice(&tmp[..n]);
    }
}

async fn handle_hap_connection(
    mut stream: TcpStream,
    peer: SocketAddr,
    bridge: HomeKitBridge,
) -> anyhow::Result<()> {
    let local_ip = stream
        .local_addr()
        .map(|a| a.ip())
        .unwrap_or(IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    let mut srp_session: Option<SrpServerSession> = None;
    let mut verify_session: Option<PairVerifySession> = None;
    let mut cipher: Option<HapSessionCipher> = None;
    let mut wire_buf = Vec::with_capacity(8192);
    let mut plain_buf = Vec::with_capacity(8192);
    let mut subscribed: HashSet<(i32, u64)> = HashSet::new();
    let mut event_rx = bridge.event_tx.subscribe();

    loop {
        let next_req = tokio::select! {
            res = read_hap_http_request(&mut stream, &mut cipher, &mut wire_buf, &mut plain_buf) => {
                match res? {
                    Some(req) => req,
                    None => break,
                }
            }
            ev = event_rx.recv(), if cipher.is_some() && !subscribed.is_empty() => {
                if let Ok(notif) = ev
                    && subscribed.contains(&(notif.aid, notif.iid))
                    && let Some(c) = cipher.as_mut()
                {
                    let payload = serde_json::to_vec(&json!({
                        "characteristics": [{
                            "aid": notif.aid,
                            "iid": notif.iid,
                            "value": notif.value,
                        }]
                    }))?;
                    let header = format!(
                        "EVENT/1.0 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: {}\r\n\r\n",
                        payload.len()
                    );
                    let mut wire = header.into_bytes();
                    wire.extend_from_slice(&payload);
                    let enc = c.encrypt_frame(&wire)?;
                    stream.write_all(&enc).await?;
                }
                continue;
            }
        };

        let (method, path, body) = next_req;
        let mut upgrade_cipher: Option<HapSessionCipher> = None;
        let (status, content_type, resp_body) = match (method.as_str(), path.as_str()) {
            ("POST", "/pair-setup") => {
                let res = handle_pair_setup(&bridge, peer, &mut srp_session, &body).await?;
                ("200 OK", "application/pairing+tlv8", res)
            }
            ("POST", "/pair-verify") => {
                let (res, new_cipher) =
                    handle_pair_verify(&bridge, peer, &mut verify_session, &body).await?;
                upgrade_cipher = new_cipher;
                ("200 OK", "application/pairing+tlv8", res)
            }
            ("POST", "/pairings") if cipher.is_some() => {
                let res = handle_pairings(&bridge, peer, &body).await?;
                ("200 OK", "application/pairing+tlv8", res)
            }
            ("GET", "/accessories") if cipher.is_some() => {
                let payload = bridge.build_accessories_payload().await?;
                tracing::info!(peer = %peer, "HAP GET /accessories served");
                (
                    "200 OK",
                    "application/hap+json",
                    serde_json::to_vec(&payload)?,
                )
            }
            ("GET", p) if p.starts_with("/characteristics") && cipher.is_some() => {
                if p == "/characteristics?id=1.7" {
                    tracing::debug!(peer = %peer, path = %p, "HAP GET /characteristics heartbeat");
                } else {
                    tracing::info!(peer = %peer, path = %p, "HAP GET /characteristics");
                }
                let payload = handle_get_characteristics(&bridge, p).await?;
                (
                    "200 OK",
                    "application/hap+json",
                    serde_json::to_vec(&payload)?,
                )
            }
            ("PUT", "/characteristics") if cipher.is_some() => {
                tracing::info!(peer = %peer, bytes = body.len(), "HAP PUT /characteristics");
                if let Err(err) =
                    handle_put_characteristics(&bridge, local_ip, &body, &mut subscribed).await
                {
                    tracing::warn!(peer = %peer, error = %err, "HAP PUT /characteristics failed");
                }
                ("204 No Content", "application/hap+json", Vec::new())
            }
            ("POST", "/resource") if cipher.is_some() => {
                match handle_post_resource(&bridge, &body).await {
                    Ok(jpeg) => {
                        tracing::info!(peer = %peer, bytes = jpeg.len(), "HAP POST /resource snapshot served");
                        ("200 OK", "image/jpeg", jpeg)
                    }
                    Err(err) => {
                        tracing::warn!(peer = %peer, error = %err, "HAP POST /resource snapshot failed");
                        (
                            "500 Internal Server Error",
                            "application/hap+json",
                            b"{\"status\":-70402}".to_vec(),
                        )
                    }
                }
            }
            _ => {
                tracing::info!(peer = %peer, method = %method, path = %path, encrypted = cipher.is_some(), "HAP unauthorized/unhandled request");
                (
                    "401 Unauthorized",
                    "application/hap+json",
                    b"{\"status\":-70401}".to_vec(),
                )
            }
        };

        let http_resp = if status.starts_with("204") {
            format!("HTTP/1.1 {status}\r\n\r\n")
        } else {
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\r\n",
                resp_body.len()
            )
        };
        let mut wire = http_resp.into_bytes();
        wire.extend_from_slice(&resp_body);

        if let Some(c) = cipher.as_mut() {
            let enc = c.encrypt_frame(&wire)?;
            stream.write_all(&enc).await?;
        } else {
            stream.write_all(&wire).await?;
        }
        if let Some(new_c) = upgrade_cipher {
            cipher = Some(new_c);
        }
    }
    Ok(())
}

async fn handle_post_resource(bridge: &HomeKitBridge, body: &[u8]) -> anyhow::Result<Vec<u8>> {
    let req: Value = serde_json::from_slice(body)?;
    let res_type = req
        .get("resource-type")
        .and_then(Value::as_str)
        .unwrap_or("");
    if res_type != "image" {
        anyhow::bail!("unsupported HAP resource-type: {res_type}");
    }
    let aid = req.get("aid").and_then(Value::as_i64).unwrap_or(2) as i32;
    let published = bridge.store.list_homekit_published().await?;
    let pub_rec = published
        .into_iter()
        .find(|p| p.published && p.aid == aid)
        .ok_or_else(|| anyhow::anyhow!("no published HomeKit accessory for aid {aid}"))?;
    let delegate = bridge
        .media_delegate
        .read()
        .await
        .clone()
        .ok_or_else(|| anyhow::anyhow!("HomeKit media delegate not configured"))?;
    let jpeg = delegate
        .fetch_snapshot_for_lens(pub_rec.resource_id, "main")
        .await?;
    tracing::debug!(aid, bytes = jpeg.len(), "Served HomeKit camera snapshot");
    Ok(jpeg)
}

async fn handle_put_characteristics(
    bridge: &HomeKitBridge,
    local_ip: IpAddr,
    body: &[u8],
    subscribed: &mut HashSet<(i32, u64)>,
) -> anyhow::Result<()> {
    let req: Value = serde_json::from_slice(body)?;
    let Some(items) = req.get("characteristics").and_then(Value::as_array) else {
        return Ok(());
    };
    let accessories = bridge.build_accessories_payload().await?;

    #[derive(Default)]
    struct PendingLightWrite {
        on: Option<bool>,
        brightness: Option<i64>,
        hue: Option<f64>,
        saturation: Option<f64>,
        color_temp_mireds: Option<f64>,
        events: Vec<(u64, Value)>,
    }

    let mut light_writes: std::collections::BTreeMap<i32, PendingLightWrite> =
        std::collections::BTreeMap::new();

    for item in items {
        let aid = item.get("aid").and_then(Value::as_i64).unwrap_or(0) as i32;
        let iid = item.get("iid").and_then(Value::as_u64).unwrap_or(0);
        if let Some(ev) = item.get("ev").and_then(Value::as_bool) {
            if ev {
                subscribed.insert((aid, iid));
            } else {
                subscribed.remove(&(aid, iid));
            }
        }
        let Some(val) = item.get("value") else {
            continue;
        };
        let char_type = find_char_type(&accessories, aid, iid);
        match char_type.as_deref() {
            Some("118") => {
                if let Some(b64) = val.as_str() {
                    handle_setup_endpoints(bridge, aid, iid, local_ip, b64).await?;
                }
            }
            Some("117") => {
                if let Some(b64) = val.as_str() {
                    handle_selected_rtp_config(bridge, aid, iid, b64).await?;
                }
            }
            Some("25") => {
                let on = val
                    .as_bool()
                    .or_else(|| val.as_i64().map(|n| n != 0))
                    .unwrap_or(false);
                let entry = light_writes.entry(aid).or_default();
                entry.on = Some(on);
                entry.events.push((iid, json!(on)));
            }
            Some("8") => {
                if let Some(bri) = val.as_f64() {
                    let b = bri.round().clamp(0.0, 100.0) as i64;
                    let entry = light_writes.entry(aid).or_default();
                    entry.brightness = Some(b);
                    entry.events.push((iid, json!(b)));
                }
            }
            Some("13") => {
                if let Some(h) = val.as_f64() {
                    let entry = light_writes.entry(aid).or_default();
                    entry.hue = Some(h.clamp(0.0, 360.0));
                    entry.events.push((iid, json!(h.clamp(0.0, 360.0))));
                }
            }
            Some("2F") => {
                if let Some(s) = val.as_f64() {
                    let entry = light_writes.entry(aid).or_default();
                    entry.saturation = Some(s.clamp(0.0, 100.0));
                    entry.events.push((iid, json!(s.clamp(0.0, 100.0))));
                }
            }
            Some("CE") => {
                if let Some(mireds) = val.as_f64() {
                    let clamped = mireds.clamp(140.0, 500.0);
                    let entry = light_writes.entry(aid).or_default();
                    entry.color_temp_mireds = Some(clamped);
                    entry.events.push((iid, json!(clamped.round() as i64)));
                }
            }
            _ => {}
        }
    }

    if !light_writes.is_empty() {
        let published = bridge.store.list_homekit_published().await?;
        let delegate = bridge.media_delegate.read().await.clone();
        if let Some(delegate) = delegate {
            for (aid, pending) in light_writes {
                let Some(pub_rec) = published.iter().find(|p| p.published && p.aid == aid) else {
                    continue;
                };
                let resource_id = pub_rec.resource_id;
                let existing_state = bridge
                    .store
                    .get_resource(resource_id)
                    .await
                    .map(|r| r.state)
                    .unwrap_or_else(|_| json!({}));

                let mut implicit_on = false;
                if pending.hue.is_some() || pending.saturation.is_some() {
                    let (existing_hue, existing_sat) = extract_state_hs(&existing_state);
                    let hue = pending.hue.unwrap_or(existing_hue);
                    let sat = pending.saturation.unwrap_or(if existing_sat > 0.0 {
                        existing_sat
                    } else {
                        100.0
                    });
                    let mut input = json!({ "hue": hue.round(), "saturation": sat.round() });
                    if let Some(bri) = pending.brightness {
                        input["brightness"] = json!(bri);
                    }
                    if let Err(err) = delegate
                        .execute_characteristic_command(resource_id, "light.set_color", input)
                        .await
                    {
                        tracing::warn!(aid, error = %err, "HomeKit light.set_color failed");
                    } else {
                        implicit_on = true;
                    }
                } else if let Some(mireds) = pending.color_temp_mireds {
                    let kelvin = (1_000_000.0 / mireds).round().clamp(1500.0, 9000.0) as i64;
                    let mut input = json!({ "color_temp_k": kelvin });
                    if let Some(bri) = pending.brightness {
                        input["brightness"] = json!(bri);
                    }
                    if let Err(err) = delegate
                        .execute_characteristic_command(resource_id, "light.set_color_temp", input)
                        .await
                    {
                        tracing::warn!(aid, error = %err, "HomeKit light.set_color_temp failed");
                    } else {
                        implicit_on = true;
                    }
                } else if let Some(bri) = pending.brightness {
                    if let Err(err) = delegate
                        .execute_characteristic_command(
                            resource_id,
                            "light.set_brightness",
                            json!({ "brightness": bri }),
                        )
                        .await
                    {
                        tracing::warn!(aid, error = %err, "HomeKit light.set_brightness failed");
                    } else if bri > 0 {
                        implicit_on = true;
                    }
                }

                if let Some(on) = pending.on
                    && (!on || !implicit_on)
                    && let Err(err) = delegate
                        .execute_characteristic_command(
                            resource_id,
                            "switch.set_state",
                            json!({ "on": on }),
                        )
                        .await
                {
                    tracing::warn!(aid, error = %err, "HomeKit switch.set_state failed");
                }

                for (iid, ev_val) in pending.events {
                    let _ = bridge.event_tx.send(HapEventNotification {
                        aid,
                        iid,
                        value: ev_val,
                    });
                }
            }
        }
    }
    Ok(())
}

fn find_char_type(accessories: &Value, aid: i32, iid: u64) -> Option<String> {
    accessories
        .get("accessories")
        .and_then(Value::as_array)
        .and_then(|accs| {
            accs.iter()
                .find(|a| a.get("aid").and_then(Value::as_i64) == Some(i64::from(aid)))
        })
        .and_then(|acc| acc.get("services").and_then(Value::as_array))
        .and_then(|svcs| {
            svcs.iter()
                .filter_map(|s| s.get("characteristics").and_then(Value::as_array))
                .flatten()
                .find(|c| c.get("iid").and_then(Value::as_u64) == Some(iid))
        })
        .and_then(|c| c.get("type").and_then(Value::as_str))
        .map(str::to_string)
}

async fn handle_setup_endpoints(
    bridge: &HomeKitBridge,
    aid: i32,
    iid: u64,
    local_ip: IpAddr,
    b64_tlv: &str,
) -> anyhow::Result<()> {
    let raw = B64.decode(b64_tlv)?;
    let tlvs = tlv8::decode(&raw)?;
    let session_id = tlvs
        .get(&0x01)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("SetupEndpoints missing session_id"))?;

    let ctrl_addr_tlv = tlvs
        .get(&0x03)
        .ok_or_else(|| anyhow::anyhow!("SetupEndpoints missing controller address"))?;
    let ctrl_addr = tlv8::decode(ctrl_addr_tlv)?;
    let controller_ip = std::str::from_utf8(
        ctrl_addr
            .get(&0x02)
            .map(Vec::as_slice)
            .unwrap_or(b"127.0.0.1"),
    )?
    .to_string();
    let controller_video_port = ctrl_addr
        .get(&0x03)
        .filter(|b| b.len() >= 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .unwrap_or(0);
    let controller_audio_port = ctrl_addr
        .get(&0x04)
        .filter(|b| b.len() >= 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .unwrap_or(0);

    let parse_srtp_b64 = |tag_id: u8| -> anyhow::Result<(Vec<u8>, Vec<u8>, String)> {
        let srtp_raw = tlvs
            .get(&tag_id)
            .ok_or_else(|| anyhow::anyhow!("SetupEndpoints missing SRTP tag {tag_id}"))?;
        let srtp = tlv8::decode(srtp_raw)?;
        let key = srtp.get(&0x02).cloned().unwrap_or_default();
        let salt = srtp.get(&0x03).cloned().unwrap_or_default();
        let mut combined = Vec::with_capacity(key.len() + salt.len());
        combined.extend_from_slice(&key);
        combined.extend_from_slice(&salt);
        Ok((key, salt, B64.encode(combined)))
    };

    let (v_key, v_salt, video_srtp_b64) = parse_srtp_b64(0x04)?;
    let (a_key, a_salt, audio_srtp_b64) = parse_srtp_b64(0x05)?;

    let (video_ssrc, audio_ssrc) = {
        let mut rng = rand::rng();
        (rng.next_u32().max(1), rng.next_u32().max(1))
    };

    // Allocate fresh ephemeral local UDP ports so FFmpeg uses symmetric RTP/RTCP
    // matching Accessory Address (prevents Apple Home's 30-second RTCP timeout blackout).
    let local_video_port = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.local_addr())
        .map(|a| a.port())
        .unwrap_or(51900);
    let local_audio_port = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.local_addr())
        .map(|a| a.port())
        .unwrap_or(51902);

    let ip_ver: u8 = if local_ip.is_ipv6() { 0x01 } else { 0x00 };
    let ip_str = local_ip.to_string();
    let acc_addr = tlv8::encode(&[
        (0x01, &[ip_ver]),
        (0x02, ip_str.as_bytes()),
        (0x03, &local_video_port.to_le_bytes()),
        (0x04, &local_audio_port.to_le_bytes()),
    ]);
    let v_srtp_resp = tlv8::encode(&[(0x01, &[0x00]), (0x02, &v_key), (0x03, &v_salt)]);
    let a_srtp_resp = tlv8::encode(&[(0x01, &[0x00]), (0x02, &a_key), (0x03, &a_salt)]);
    let resp_tlv = tlv8::encode(&[
        (0x01, &session_id),
        (0x02, &[0x00]),
        (0x03, &acc_addr),
        (0x04, &v_srtp_resp),
        (0x05, &a_srtp_resp),
        (0x06, &video_ssrc.to_le_bytes()),
        (0x07, &audio_ssrc.to_le_bytes()),
    ]);
    let setup_response_b64 = B64.encode(&resp_tlv);

    tracing::info!(
        aid,
        controller_ip = %controller_ip,
        video_port = controller_video_port,
        audio_port = controller_audio_port,
        local_video_port,
        local_audio_port,
        "HAP Camera SetupEndpoints negotiated"
    );

    let mut mgr = bridge.streams.lock().await;
    mgr.latest_setup_resp_by_char
        .insert((aid, iid), setup_response_b64);
    mgr.prepared_by_session.insert(
        session_id.clone(),
        PreparedCameraStream {
            aid,
            session_id,
            controller_ip,
            controller_video_port,
            controller_audio_port,
            local_video_port,
            local_audio_port,
            video_srtp_b64,
            audio_srtp_b64,
            video_ssrc,
            audio_ssrc,
        },
    );
    Ok(())
}

async fn handle_selected_rtp_config(
    bridge: &HomeKitBridge,
    aid: i32,
    iid: u64,
    b64_tlv: &str,
) -> anyhow::Result<()> {
    let raw = B64.decode(b64_tlv)?;
    let tlvs = tlv8::decode(&raw)?;
    let ctrl_raw = tlvs
        .get(&0x01)
        .ok_or_else(|| anyhow::anyhow!("SelectedRTPStreamConfiguration missing SessionControl"))?;
    let ctrl = tlv8::decode(ctrl_raw)?;
    let session_id = ctrl
        .get(&0x01)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("SessionControl missing SessionID"))?;
    let command = ctrl
        .get(&0x02)
        .and_then(|v| v.first().copied())
        .unwrap_or(0);

    // StreamingStatus (120) is always iid + 2 relative to SelectedRTPStreamConfiguration (117)
    let status_iid = iid + 2;
    let status_available = B64.encode(tlv8::encode(&[(0x01, &[0x00])]));
    let status_in_use = B64.encode(tlv8::encode(&[(0x01, &[0x01])]));

    {
        let mut mgr = bridge.streams.lock().await;
        mgr.latest_selected_by_char
            .insert((aid, iid), b64_tlv.to_string());
    }

    match command {
        0x00 | 0x02 => {
            // End or Suspend
            let stopped = {
                let mut mgr = bridge.streams.lock().await;
                if command == 0x00 {
                    mgr.prepared_by_session.remove(&session_id);
                }
                mgr.active_by_session.remove(&session_id)
            };
            if let Some(mut active) = stopped {
                if let Some(tx) = active.stop_tx.take() {
                    let _ = tx.send(());
                }
                bridge
                    .streams
                    .lock()
                    .await
                    .streaming_status_by_char
                    .insert((active.aid, active.status_iid), status_available.clone());
                let _ = bridge.event_tx.send(HapEventNotification {
                    aid: active.aid,
                    iid: active.status_iid,
                    value: json!(status_available),
                });
                tracing::info!(
                    aid = active.aid,
                    command,
                    "Stopped HomeKit FFmpeg camera stream"
                );
            }
        }
        0x04 => {
            // Reconfigure: keep an already-running healthy stream alive without disrupting playback
            let already_running = bridge
                .streams
                .lock()
                .await
                .active_by_session
                .contains_key(&session_id);
            if already_running {
                tracing::info!(
                    aid,
                    "Ignoring HAP Reconfigure on active stream to prevent blackout"
                );
                return Ok(());
            }
            // If no stream is active yet, fall through to start below
            return start_homekit_stream(
                bridge,
                aid,
                status_iid,
                &session_id,
                &tlvs,
                status_in_use,
                status_available,
            )
            .await;
        }
        0x01 | 0x03 => {
            // Start or Resume
            return start_homekit_stream(
                bridge,
                aid,
                status_iid,
                &session_id,
                &tlvs,
                status_in_use,
                status_available,
            )
            .await;
        }
        _ => {}
    }
    Ok(())
}

async fn start_homekit_stream(
    bridge: &HomeKitBridge,
    aid: i32,
    status_iid: u64,
    session_id: &[u8],
    tlvs: &BTreeMap<u8, Vec<u8>>,
    status_in_use: String,
    status_available: String,
) -> anyhow::Result<()> {
    let prepared = {
        let mut mgr = bridge.streams.lock().await;
        if let Some(mut old) = mgr.active_by_session.remove(session_id)
            && let Some(tx) = old.stop_tx.take()
        {
            let _ = tx.send(());
        }
        mgr.prepared_by_session.get(session_id).cloned()
    };
    let Some(prep) = prepared else {
        tracing::warn!(
            aid,
            "Start stream requested without prepared SetupEndpoints"
        );
        return Ok(());
    };

    let (mut width, mut fps, mut v_pt, mut v_bitrate, mut v_mtu) =
        (1280u16, 24u8, 99u8, 800u16, 1378u16);
    if let Some(v_raw) = tlvs.get(&0x02)
        && let Ok(v_map) = tlv8::decode(v_raw)
    {
        if let Some(attr_raw) = v_map.get(&0x03)
            && let Ok(attr) = tlv8::decode(attr_raw)
        {
            if let Some(w) = attr.get(&0x01).filter(|b| b.len() >= 2) {
                width = u16::from_le_bytes([w[0], w[1]]).clamp(480, 1920);
            }
            if let Some(f) = attr.get(&0x03).and_then(|b| b.first().copied()) {
                fps = f.clamp(15, 30);
            }
        }
        if let Some(rtp_raw) = v_map.get(&0x04)
            && let Ok(rtp) = tlv8::decode(rtp_raw)
        {
            if let Some(pt) = rtp.get(&0x01).and_then(|b| b.first().copied()) {
                v_pt = pt;
            }
            if let Some(br) = rtp.get(&0x03).filter(|b| b.len() >= 2) {
                v_bitrate = u16::from_le_bytes([br[0], br[1]]).clamp(200, 4000);
            }
            if let Some(m) = rtp.get(&0x05).filter(|b| b.len() >= 2) {
                v_mtu = u16::from_le_bytes([m[0], m[1]]).clamp(500, 1378);
            }
        }
    }
    let (mut a_pt, mut a_bitrate, mut a_sample_rate) = (110u8, 24u16, 24000u32);
    if let Some(a_raw) = tlvs.get(&0x03)
        && let Ok(a_map) = tlv8::decode(a_raw)
    {
        if let Some(params_raw) = a_map.get(&0x02)
            && let Ok(params) = tlv8::decode(params_raw)
            && let Some(sr_code) = params.get(&0x03).and_then(|b| b.first().copied())
        {
            a_sample_rate = match sr_code {
                0x00 => 8000,
                0x01 => 16000,
                _ => 24000,
            };
        }
        if let Some(rtp_raw) = a_map.get(&0x03)
            && let Ok(rtp) = tlv8::decode(rtp_raw)
        {
            if let Some(pt) = rtp.get(&0x01).and_then(|b| b.first().copied()) {
                a_pt = pt;
            }
            if let Some(br) = rtp.get(&0x03).filter(|b| b.len() >= 2) {
                a_bitrate = u16::from_le_bytes([br[0], br[1]]).clamp(16, 64);
            }
        }
    }

    let published = bridge.store.list_homekit_published().await?;
    let Some(pub_rec) = published
        .into_iter()
        .find(|p| p.published && p.aid == prep.aid)
    else {
        return Ok(());
    };
    let Some(delegate) = bridge.media_delegate.read().await.clone() else {
        return Ok(());
    };
    let endpoint = delegate
        .resolve_stream_endpoint(pub_rec.resource_id, "main")
        .await?;
    let rtsp_url = endpoint
        .source
        .rtsp_url()
        .ok_or_else(|| {
            anyhow::anyhow!(
                "HomeKit streaming requires an RTSP stream source for lens '{}'",
                endpoint.lens_id
            )
        })?
        .to_string();

    // Look up cached ffprobe metadata (10-minute TTL) or probe once now.
    let probe = {
        let cached = bridge
            .streams
            .lock()
            .await
            .probes_by_resource
            .get(&pub_rec.resource_id)
            .filter(|c| c.probed_at.elapsed() < Duration::from_secs(600))
            .map(|c| c.probe.clone());
        match cached {
            Some(p) => Some(p),
            None => {
                let fresh = probe_rtsp_stream(&bridge.ffmpeg_path, &rtsp_url).await;
                if let Some(ref p) = fresh {
                    tracing::info!(
                        aid = prep.aid,
                        codec = %p.video_codec,
                        profile = ?p.video_profile,
                        level = p.video_level,
                        width = p.width,
                        height = p.height,
                        has_audio = p.has_audio,
                        audio_codec = ?p.audio_codec,
                        passthrough_safe = p.is_homekit_passthrough_safe(),
                        "Probed HomeKit camera RTSP stream"
                    );
                    bridge.streams.lock().await.probes_by_resource.insert(
                        pub_rec.resource_id,
                        CachedProbe {
                            probe: p.clone(),
                            probed_at: Instant::now(),
                        },
                    );
                }
                fresh
            }
        }
    };

    let use_passthrough = probe
        .as_ref()
        .is_some_and(RtspStreamProbe::is_homekit_passthrough_safe);
    let include_audio =
        prep.controller_audio_port > 0 && probe.as_ref().map(|p| p.has_audio).unwrap_or(true);

    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "warning".to_string(),
        "-fflags".to_string(),
        "+genpts+nobuffer+discardcorrupt".to_string(),
        "-flags".to_string(),
        "low_delay".to_string(),
        "-rtsp_transport".to_string(),
        "tcp".to_string(),
        "-i".to_string(),
        rtsp_url.clone(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-an".to_string(),
        "-sn".to_string(),
        "-dn".to_string(),
    ];

    let mode_label = if use_passthrough {
        args.extend([
            "-vcodec".to_string(),
            "copy".to_string(),
            "-bsf:v".to_string(),
            "dump_extra".to_string(),
        ]);
        "h264_passthrough"
    } else {
        // High-clarity, strictly Apple-Home-compatible H.264 Main@L4.0 with 1s IDR keyframes,
        // zero B-frames, repeated SPS/PPS, and crisp 2500k bitrate (8x higher than Apple's 299k hint).
        let target_width = width.clamp(960, 1280);
        let target_fps = fps.min(24);
        args.extend([
            "-vcodec".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "ultrafast".to_string(),
            "-tune".to_string(),
            "zerolatency".to_string(),
            "-profile:v".to_string(),
            "main".to_string(),
            "-level:v".to_string(),
            "4.0".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-vf".to_string(),
            format!("scale=min({target_width}\\,iw):-2"),
            "-r".to_string(),
            target_fps.to_string(),
            "-g".to_string(),
            target_fps.to_string(),
            "-keyint_min".to_string(),
            target_fps.to_string(),
            "-sc_threshold".to_string(),
            "0".to_string(),
            "-b:v".to_string(),
            "2500k".to_string(),
            "-maxrate".to_string(),
            "2500k".to_string(),
            "-bufsize".to_string(),
            "2500k".to_string(),
            "-x264-params".to_string(),
            "repeat-headers=1:bframes=0".to_string(),
        ]);
        "h264_hd_transcode_2500k"
    };

    args.extend([
        "-payload_type".to_string(),
        v_pt.to_string(),
        "-ssrc".to_string(),
        prep.video_ssrc.to_string(),
        "-f".to_string(),
        "rtp".to_string(),
        "-srtp_out_suite".to_string(),
        "AES_CM_128_HMAC_SHA1_80".to_string(),
        "-srtp_out_params".to_string(),
        prep.video_srtp_b64.clone(),
        format!(
            "srtp://{}:{}?rtcpport={}&localrtcpport={}&pkt_size={}",
            prep.controller_ip,
            prep.controller_video_port,
            prep.controller_video_port,
            prep.local_video_port,
            v_mtu
        ),
    ]);

    if include_audio {
        let effective_a_bitrate = a_bitrate.max(32);
        args.extend([
            "-map".to_string(),
            "0:a:0?".to_string(),
            "-vn".to_string(),
            "-sn".to_string(),
            "-dn".to_string(),
            "-acodec".to_string(),
            "libopus".to_string(),
            "-application".to_string(),
            "lowdelay".to_string(),
            "-frame_duration".to_string(),
            "20".to_string(),
            "-ar".to_string(),
            a_sample_rate.to_string(),
            "-ac".to_string(),
            "1".to_string(),
            "-b:a".to_string(),
            format!("{effective_a_bitrate}k"),
            "-payload_type".to_string(),
            a_pt.to_string(),
            "-ssrc".to_string(),
            prep.audio_ssrc.to_string(),
            "-f".to_string(),
            "rtp".to_string(),
            "-srtp_out_suite".to_string(),
            "AES_CM_128_HMAC_SHA1_80".to_string(),
            "-srtp_out_params".to_string(),
            prep.audio_srtp_b64.clone(),
            format!(
                "srtp://{}:{}?rtcpport={}&localrtcpport={}&pkt_size=1200",
                prep.controller_ip,
                prep.controller_audio_port,
                prep.controller_audio_port,
                prep.local_audio_port
            ),
        ]);
    }

    let mut child = Command::new(&bridge.ffmpeg_path)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;

    let stderr = child.stderr.take();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();

    tracing::info!(
        aid = prep.aid,
        mode = mode_label,
        requested_width = width,
        requested_fps = fps,
        requested_bitrate = v_bitrate,
        audio = include_audio,
        audio_sr = a_sample_rate,
        target = %format!("{}:{}", prep.controller_ip, prep.controller_video_port),
        "Started HomeKit FFmpeg live SRTP camera stream"
    );

    {
        let mut mgr = bridge.streams.lock().await;
        mgr.streaming_status_by_char
            .insert((prep.aid, status_iid), status_in_use.clone());
        mgr.active_by_session.insert(
            prep.session_id.clone(),
            ActiveCameraStream {
                aid: prep.aid,
                status_iid,
                stop_tx: Some(stop_tx),
            },
        );
    }
    let _ = bridge.event_tx.send(HapEventNotification {
        aid: prep.aid,
        iid: status_iid,
        value: json!(status_in_use),
    });

    // Supervise FFmpeg child lifecycle: logs exit reason/stderr, cleans up map,
    // resets StreamingStatus, and guards against orphaned streams (15-min max).
    let sup_bridge = bridge.clone();
    let sup_session_id = prep.session_id;
    let sup_aid = prep.aid;
    tokio::spawn(async move {
        let started = Instant::now();
        let stderr_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(mut s) = stderr {
                let _ = s.read_to_end(&mut buf).await;
            }
            String::from_utf8_lossy(&buf).trim().to_string()
        });

        let stop_reason = tokio::select! {
            _ = stop_rx => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                "controller_stop"
            }
            status = child.wait() => {
                match status {
                    Ok(st) if st.success() => "ffmpeg_eof",
                    Ok(_) => "ffmpeg_error_exit",
                    Err(_) => "ffmpeg_wait_err",
                }
            }
            _ = tokio::time::sleep(Duration::from_secs(900)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                "watchdog_timeout"
            }
        };

        let stderr_msg = stderr_task.await.unwrap_or_default();
        let elapsed_secs = started.elapsed().as_secs_f32();
        if stop_reason != "controller_stop" || !stderr_msg.is_empty() {
            tracing::warn!(
                aid = sup_aid,
                reason = stop_reason,
                elapsed_secs,
                stderr = %stderr_msg,
                "HomeKit FFmpeg stream exited"
            );
        } else {
            tracing::info!(
                aid = sup_aid,
                reason = stop_reason,
                elapsed_secs,
                "HomeKit FFmpeg stream finished cleanly"
            );
        }

        let mut mgr = sup_bridge.streams.lock().await;
        mgr.active_by_session.remove(&sup_session_id);
        mgr.streaming_status_by_char
            .insert((sup_aid, status_iid), status_available.clone());
        drop(mgr);
        let _ = sup_bridge.event_tx.send(HapEventNotification {
            aid: sup_aid,
            iid: status_iid,
            value: json!(status_available),
        });
    });

    Ok(())
}

async fn handle_get_characteristics(bridge: &HomeKitBridge, path: &str) -> anyhow::Result<Value> {
    let accessories = bridge.build_accessories_payload().await?;
    let mgr = bridge.streams.lock().await;
    let mut results = Vec::new();
    let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
    let ids_param = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("id="))
        .unwrap_or("");
    for item in ids_param.split(',').filter(|s| !s.is_empty()) {
        let Some((aid_s, iid_s)) = item.split_once('.') else {
            continue;
        };
        let (Ok(aid), Ok(iid)) = (aid_s.parse::<i32>(), iid_s.parse::<u64>()) else {
            continue;
        };
        let char_type = find_char_type(&accessories, aid, iid);
        let dynamic_val = match char_type.as_deref() {
            Some("118") => mgr
                .latest_setup_resp_by_char
                .get(&(aid, iid))
                .map(|s| json!(s)),
            Some("117") => mgr
                .latest_selected_by_char
                .get(&(aid, iid))
                .map(|s| json!(s)),
            Some("120") => mgr
                .streaming_status_by_char
                .get(&(aid, iid))
                .map(|s| json!(s)),
            _ => None,
        };
        let val = dynamic_val.unwrap_or_else(|| {
            accessories
                .get("accessories")
                .and_then(Value::as_array)
                .and_then(|accs| {
                    accs.iter()
                        .find(|a| a.get("aid").and_then(Value::as_i64) == Some(i64::from(aid)))
                })
                .and_then(|acc| acc.get("services").and_then(Value::as_array))
                .and_then(|svcs| {
                    svcs.iter()
                        .filter_map(|s| s.get("characteristics").and_then(Value::as_array))
                        .flatten()
                        .find(|c| c.get("iid").and_then(Value::as_u64) == Some(iid))
                })
                .and_then(|c| c.get("value"))
                .cloned()
                .unwrap_or(Value::Null)
        });
        results.push(json!({ "aid": aid, "iid": iid, "value": val }));
    }
    Ok(json!({ "characteristics": results }))
}

async fn handle_pairings(
    bridge: &HomeKitBridge,
    peer: SocketAddr,
    body: &[u8],
) -> anyhow::Result<Vec<u8>> {
    let tlvs = tlv8::decode(body)?;
    let method = tlvs
        .get(&tlv8::tag::METHOD)
        .and_then(|v| v.first().copied())
        .unwrap_or(0);
    match method {
        0x03 => {
            // Add Pairing
            let ctrl_id = std::str::from_utf8(
                tlvs.get(&tlv8::tag::IDENTIFIER)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]),
            )
            .unwrap_or("")
            .to_string();
            let ctrl_ltpk = tlvs
                .get(&tlv8::tag::PUBLIC_KEY)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let perms = tlvs
                .get(&tlv8::tag::PERMISSIONS)
                .and_then(|v| v.first().copied())
                .unwrap_or(0);
            if ctrl_id.is_empty() || ctrl_ltpk.len() != 32 {
                return Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x02]),
                    (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
                ]));
            }
            bridge
                .store
                .upsert_homekit_pairing(&HomeKitPairingRecord {
                    controller_id: ctrl_id.clone(),
                    public_key_hex: hex::encode(ctrl_ltpk),
                    permissions: i32::from(perms),
                    paired_at: Utc::now(),
                })
                .await?;
            tracing::info!(peer = %peer, controller_id = %ctrl_id, "HAP Add Pairing succeeded");
            Ok(tlv8::encode(&[(tlv8::tag::STATE, &[0x02])]))
        }
        0x04 => {
            // Remove Pairing
            let ctrl_id = std::str::from_utf8(
                tlvs.get(&tlv8::tag::IDENTIFIER)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]),
            )
            .unwrap_or("")
            .to_string();
            if !ctrl_id.is_empty() {
                bridge.store.remove_homekit_pairing(ctrl_id.clone()).await?;
                bridge.refresh_mdns().await;
                tracing::info!(peer = %peer, controller_id = %ctrl_id, "HAP Remove Pairing succeeded");
            }
            Ok(tlv8::encode(&[(tlv8::tag::STATE, &[0x02])]))
        }
        0x05 => {
            // List Pairings
            let pairings = bridge.store.list_homekit_pairings().await?;
            let mut items: Vec<(u8, Vec<u8>)> = vec![(tlv8::tag::STATE, vec![0x02])];
            for (idx, p) in pairings.iter().enumerate() {
                if idx > 0 {
                    items.push((tlv8::tag::SEPARATOR, Vec::new()));
                }
                items.push((tlv8::tag::IDENTIFIER, p.controller_id.as_bytes().to_vec()));
                if let Ok(pk) = hex::decode(&p.public_key_hex) {
                    items.push((tlv8::tag::PUBLIC_KEY, pk));
                }
                items.push((tlv8::tag::PERMISSIONS, vec![p.permissions as u8]));
            }
            let refs: Vec<(u8, &[u8])> = items.iter().map(|(t, v)| (*t, v.as_slice())).collect();
            Ok(tlv8::encode(&refs))
        }
        _ => Ok(tlv8::encode(&[
            (tlv8::tag::STATE, &[0x02]),
            (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
        ])),
    }
}

async fn handle_pair_setup(
    bridge: &HomeKitBridge,
    peer: SocketAddr,
    srp_slot: &mut Option<SrpServerSession>,
    body: &[u8],
) -> anyhow::Result<Vec<u8>> {
    let tlvs = tlv8::decode(body)?;
    let state_step = tlvs
        .get(&tlv8::tag::STATE)
        .and_then(|v| v.first().copied())
        .unwrap_or(0);
    let rec = bridge.ensure_bridge_state("Sentinel Bridge", 51827).await?;
    tracing::info!(peer = %peer, state = state_step, "HAP Pair-Setup request");

    match state_step {
        1 => {
            let srp = SrpServerSession::start(&rec.setup_code);
            let resp = tlv8::encode(&[
                (tlv8::tag::STATE, &[0x02]),
                (tlv8::tag::PUBLIC_KEY, &srp.public_key_bytes()),
                (tlv8::tag::SALT, srp.salt()),
            ]);
            *srp_slot = Some(srp);
            Ok(resp)
        }
        3 => {
            let Some(srp) = srp_slot.as_mut() else {
                return Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x04]),
                    (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
                ]));
            };
            let a_pub = tlvs
                .get(&tlv8::tag::PUBLIC_KEY)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let proof = tlvs
                .get(&tlv8::tag::PROOF)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            match srp.verify_client(a_pub, proof) {
                Ok(m2) => Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x04]),
                    (tlv8::tag::PROOF, &m2),
                ])),
                Err(_) => {
                    tracing::warn!(peer = %peer, "HAP Pair-Setup M3 SRP proof failed");
                    Ok(tlv8::encode(&[
                        (tlv8::tag::STATE, &[0x04]),
                        (tlv8::tag::ERROR, &[tlv8::hap_err::AUTHENTICATION]),
                    ]))
                }
            }
        }
        5 => {
            let Some(srp) = srp_slot.as_ref() else {
                return Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x06]),
                    (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
                ]));
            };
            let k_sess = srp.session_key()?;
            let enc_key = hkdf_sha512(
                k_sess,
                b"Pair-Setup-Encrypt-Salt",
                b"Pair-Setup-Encrypt-Info",
            );
            let enc_data = tlvs
                .get(&tlv8::tag::ENCRYPTED_DATA)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let Ok(plain) = aead_decrypt(&enc_key, b"PS-Msg05", &[], enc_data) else {
                return Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x06]),
                    (tlv8::tag::ERROR, &[tlv8::hap_err::AUTHENTICATION]),
                ]));
            };
            let sub = tlv8::decode(&plain)?;
            let ctrl_id = std::str::from_utf8(
                sub.get(&tlv8::tag::IDENTIFIER)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]),
            )
            .unwrap_or("")
            .to_string();
            let ctrl_ltpk = sub
                .get(&tlv8::tag::PUBLIC_KEY)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let ctrl_sig = sub
                .get(&tlv8::tag::SIGNATURE)
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            let ctrl_x = hkdf_sha512(
                k_sess,
                b"Pair-Setup-Controller-Sign-Salt",
                b"Pair-Setup-Controller-Sign-Info",
            );
            let mut ctrl_info = Vec::new();
            ctrl_info.extend_from_slice(&ctrl_x);
            ctrl_info.extend_from_slice(ctrl_id.as_bytes());
            ctrl_info.extend_from_slice(ctrl_ltpk);

            let pk_arr: [u8; 32] = ctrl_ltpk
                .try_into()
                .map_err(|_| anyhow::anyhow!("bad controller public key"))?;
            let sig_arr: [u8; 64] = ctrl_sig
                .try_into()
                .map_err(|_| anyhow::anyhow!("bad controller signature"))?;
            let vk = VerifyingKey::from_bytes(&pk_arr)?;
            if vk
                .verify(&ctrl_info, &Signature::from_bytes(&sig_arr))
                .is_err()
            {
                return Ok(tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x06]),
                    (tlv8::tag::ERROR, &[tlv8::hap_err::AUTHENTICATION]),
                ]));
            }

            bridge
                .store
                .upsert_homekit_pairing(&HomeKitPairingRecord {
                    controller_id: ctrl_id.clone(),
                    public_key_hex: hex::encode(pk_arr),
                    permissions: 1,
                    paired_at: Utc::now(),
                })
                .await?;
            bridge.refresh_mdns().await;
            tracing::info!(peer = %peer, controller_id = %ctrl_id, "HAP Pair-Setup M6 completed");

            // Sign accessory identity and return encrypted M6
            let signing_key = SigningKey::from_bytes(&rec.ed25519_seed);
            let acc_ltpk = signing_key.verifying_key().to_bytes();
            let acc_x = hkdf_sha512(
                k_sess,
                b"Pair-Setup-Accessory-Sign-Salt",
                b"Pair-Setup-Accessory-Sign-Info",
            );
            let mut acc_info = Vec::new();
            acc_info.extend_from_slice(&acc_x);
            acc_info.extend_from_slice(rec.device_id.as_bytes());
            acc_info.extend_from_slice(&acc_ltpk);
            let acc_sig = signing_key.sign(&acc_info);

            let resp_sub = tlv8::encode(&[
                (tlv8::tag::IDENTIFIER, rec.device_id.as_bytes()),
                (tlv8::tag::PUBLIC_KEY, &acc_ltpk),
                (tlv8::tag::SIGNATURE, &acc_sig.to_bytes()),
            ]);
            let resp_enc = aead_encrypt(&enc_key, b"PS-Msg06", &[], &resp_sub)?;
            Ok(tlv8::encode(&[
                (tlv8::tag::STATE, &[0x06]),
                (tlv8::tag::ENCRYPTED_DATA, &resp_enc),
            ]))
        }
        _ => Ok(tlv8::encode(&[
            (tlv8::tag::STATE, &[0x02]),
            (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
        ])),
    }
}

async fn handle_pair_verify(
    bridge: &HomeKitBridge,
    peer: SocketAddr,
    verify_slot: &mut Option<PairVerifySession>,
    body: &[u8],
) -> anyhow::Result<(Vec<u8>, Option<HapSessionCipher>)> {
    let tlvs = tlv8::decode(body)?;
    let state_step = tlvs
        .get(&tlv8::tag::STATE)
        .and_then(|v| v.first().copied())
        .unwrap_or(0);
    let rec = bridge.ensure_bridge_state("Sentinel Bridge", 51827).await?;
    tracing::info!(peer = %peer, state = state_step, "HAP Pair-Verify request");

    match state_step {
        1 => {
            let ctrl_pub = tlvs
                .get(&tlv8::tag::PUBLIC_KEY)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let signing_key = SigningKey::from_bytes(&rec.ed25519_seed);
            let (sess, acc_pub, enc) =
                PairVerifySession::handle_m1(&rec.device_id, &signing_key, ctrl_pub)?;
            *verify_slot = Some(sess);
            Ok((
                tlv8::encode(&[
                    (tlv8::tag::STATE, &[0x02]),
                    (tlv8::tag::PUBLIC_KEY, &acc_pub),
                    (tlv8::tag::ENCRYPTED_DATA, &enc),
                ]),
                None,
            ))
        }
        3 => {
            let Some(sess) = verify_slot.take() else {
                return Ok((
                    tlv8::encode(&[
                        (tlv8::tag::STATE, &[0x04]),
                        (tlv8::tag::ERROR, &[tlv8::hap_err::AUTHENTICATION]),
                    ]),
                    None,
                ));
            };
            let enc_m3 = tlvs
                .get(&tlv8::tag::ENCRYPTED_DATA)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let pairings = bridge.store.list_homekit_pairings().await?;
            match sess.handle_m3(enc_m3, |ctrl_id| {
                pairings
                    .iter()
                    .find(|p| p.controller_id == ctrl_id)
                    .and_then(|p| hex::decode(&p.public_key_hex).ok())
                    .and_then(|b| b.try_into().ok())
            }) {
                Ok((ctrl_id, session_cipher)) => {
                    tracing::info!(peer = %peer, controller_id = %ctrl_id, "HAP Pair-Verify established encrypted session");
                    Ok((
                        tlv8::encode(&[(tlv8::tag::STATE, &[0x04])]),
                        Some(session_cipher),
                    ))
                }
                Err(_) => {
                    tracing::warn!(peer = %peer, "HAP Pair-Verify M3 verification failed");
                    Ok((
                        tlv8::encode(&[
                            (tlv8::tag::STATE, &[0x04]),
                            (tlv8::tag::ERROR, &[tlv8::hap_err::AUTHENTICATION]),
                        ]),
                        None,
                    ))
                }
            }
        }
        _ => Ok((
            tlv8::encode(&[
                (tlv8::tag::STATE, &[0x02]),
                (tlv8::tag::ERROR, &[tlv8::hap_err::UNKNOWN]),
            ]),
            None,
        )),
    }
}

fn parse_http_request(raw: &[u8]) -> (String, String, Vec<u8>) {
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .unwrap_or(raw.len());
    let header_str = String::from_utf8_lossy(&raw[..header_end]);
    let mut first_line = header_str.lines().next().unwrap_or("").split_whitespace();
    let method = first_line.next().unwrap_or("").to_string();
    let path = first_line.next().unwrap_or("").to_string();
    let body = if header_end + 4 <= raw.len() {
        raw[header_end + 4..].to_vec()
    } else {
        Vec::new()
    };
    (method, path, body)
}

fn generate_valid_pin() -> String {
    let mut rng = rand::rng();
    let a = (rng.next_u32() % 899) + 100;
    let b = (rng.next_u32() % 89) + 10;
    let c = (rng.next_u32() % 899) + 100;
    format!("{a:03}-{b:02}-{c:03}")
}

fn generate_setup_id() -> String {
    const CHARS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut rng = rand::rng();
    (0..4)
        .map(|_| CHARS[(rng.next_u32() as usize) % CHARS.len()] as char)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct StubMediaDelegate;

    #[async_trait]
    impl HomeKitMediaDelegate for StubMediaDelegate {
        async fn fetch_snapshot(&self, _resource_id: ResourceId) -> anyhow::Result<Vec<u8>> {
            Ok(vec![0xFF, 0xD8, 0xFF])
        }

        async fn resolve_stream_url(&self, _resource_id: ResourceId) -> anyhow::Result<String> {
            Ok("rtsp://127.0.0.1:7447/main".to_string())
        }
    }

    #[tokio::test]
    async fn ensure_bridge_state_concurrent_calls_produce_identical_identity() {
        let dir = tempfile::tempdir().ok();
        let db_path = dir
            .as_ref()
            .map(|d| d.path().join("hap-bridge-race-test.sqlite"))
            .unwrap_or_default();
        let Ok(db) =
            sentinel_storage::Database::open(&sentinel_storage::DatabaseConfig::file(&db_path))
        else {
            panic!("failed to open test sqlite db");
        };
        let store = Store::new(
            db,
            sentinel_storage::SecretBox::new(sentinel_storage::MasterKey::generate()),
        );
        let bridge = HomeKitBridge::new(store, false, "ffmpeg");
        let (r1, r2, r3, r4) = tokio::join!(
            bridge.ensure_bridge_state("Bridge A", 0),
            bridge.ensure_bridge_state("Bridge B", 51827),
            bridge.ensure_bridge_state("Bridge C", 51827),
            bridge.ensure_bridge_state("Bridge D", 51827),
        );
        let a = r1.unwrap_or_else(|e| panic!("r1 failed: {e}"));
        let b = r2.unwrap_or_else(|e| panic!("r2 failed: {e}"));
        let c = r3.unwrap_or_else(|e| panic!("r3 failed: {e}"));
        let d = r4.unwrap_or_else(|e| panic!("r4 failed: {e}"));
        assert_eq!(a.setup_code, b.setup_code);
        assert_eq!(a.setup_code, c.setup_code);
        assert_eq!(a.setup_code, d.setup_code);
        assert_eq!(a.device_id, b.device_id);
        assert_eq!(a.ed25519_seed, b.ed25519_seed);
    }

    #[tokio::test]
    async fn media_delegate_defaults_map_to_main_lens_stream_endpoint() {
        let delegate = StubMediaDelegate;
        let rid = ResourceId::new();
        let snap = delegate.fetch_snapshot_for_lens(rid, "main").await;
        assert_eq!(snap.ok(), Some(vec![0xFF, 0xD8, 0xFF]));

        let endpoint = delegate.resolve_stream_endpoint(rid, "main").await;
        assert!(endpoint.is_ok());
        if let Ok(ep) = endpoint {
            assert_eq!(ep.lens_id, "main");
            assert_eq!(ep.source.rtsp_url(), Some("rtsp://127.0.0.1:7447/main"));
        }
    }
}
