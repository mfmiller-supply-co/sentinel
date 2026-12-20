//! Shared zero-transcode fMP4 live camera streaming hub.
//!
//! Remuxes each active camera's RTSP H.264 + AAC stream (`-c:v copy -c:a copy`, ~0.3% CPU)
//! into ultra-low-latency fragmented MP4 (`ftyp` + `moov`, followed by ~30–40ms `moof` + `mdat`
//! fragments, or per-frame fragments for video-only lenses), caches the initialization segment
//! and latest keyframe GOP in RAM, and fans out binary fragments over WebSocket to
//! browser `ManagedMediaSource` (iOS Safari 17.1+) / `MediaSource` players for
//! hardware-decoded 30fps live video with sub-second glass-to-glass latency.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use futures_util::StreamExt;
use serde_json::json;
use tokio::io::AsyncReadExt;
use tokio::sync::{Mutex, Notify, RwLock, broadcast};
use tracing::{debug, info, warn};

use sentinel_core::ResourceId;

/// Keep on-demand hubs (e.g. package lens) alive for 5 minutes after the last viewer leaves.
/// Primary camera streams marked `keep_warm` remain hot continuously in RAM for instant (<150ms) playback.
const HUB_IDLE_TTL: Duration = Duration::from_secs(300);
/// Cap the in-memory GOP ring buffer per camera so a camera with a long keyframe
/// interval can never grow RAM unboundedly.
const MAX_GOP_CACHE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum top-level MP4 box size we will buffer in RAM (guard against corrupt framing).
const MAX_MP4_BOX_BYTES: usize = 16 * 1024 * 1024;
/// Maximum time a WebSocket write may block before assuming a dead mobile/proxy socket.
const WS_SEND_TIMEOUT: Duration = Duration::from_secs(8);
/// If ffmpeg stops emitting fMP4 fragments for this long, kill & auto-heal the RTSP session.
const WORKER_STALL_TIMEOUT_MAIN: Duration = Duration::from_secs(20);
const WORKER_STALL_TIMEOUT_PACKAGE: Duration = Duration::from_secs(35);

#[derive(Debug, Clone)]
pub struct Fmp4Init {
    pub mime: String,
    pub segment: Bytes,
    pub video_track_id: u32,
    pub has_avc: bool,
    pub has_unsupported_audio: bool,
}

#[derive(Debug, Clone)]
struct LiveFragment {
    data: Bytes,
    is_keyframe: bool,
    generation: u64,
    seq: u64,
}

#[derive(Debug)]
struct GopCache {
    fragments: Vec<Bytes>,
    total_bytes: usize,
    last_seq: u64,
}

impl GopCache {
    fn new() -> Self {
        Self {
            fragments: Vec::new(),
            total_bytes: 0,
            last_seq: 0,
        }
    }

    fn clear(&mut self) {
        self.fragments.clear();
        self.total_bytes = 0;
        self.last_seq = 0;
    }

    fn push(&mut self, fragment: Bytes, is_keyframe: bool, seq: u64) {
        if is_keyframe {
            self.fragments.clear();
            self.total_bytes = 0;
        } else if self.fragments.is_empty() {
            // Never seed the GOP cache with a non-keyframe or audio-only fragment;
            // MSE requires every burst to begin on an IDR video keyframe.
            return;
        }
        if self.total_bytes + fragment.len() > MAX_GOP_CACHE_BYTES {
            // Avoid growing past cap if camera hasn't sent an IDR frame yet.
            if !is_keyframe {
                return;
            }
            self.fragments.clear();
            self.total_bytes = 0;
        }
        self.total_bytes += fragment.len();
        self.fragments.push(fragment);
        self.last_seq = seq;
    }

    /// Concatenates the current GOP (latest IDR keyframe through the newest live fragment)
    /// into one contiguous ISO BMFF media buffer so a newly connected browser appends the
    /// entire GOP in a single `SourceBuffer.appendBuffer()` call and jumps straight to the
    /// exact live edge (`buffered.end`) without ever playing seconds in the past.
    fn coalesced_snapshot(&self) -> Option<(Bytes, u64)> {
        if self.fragments.is_empty() {
            return None;
        }
        if self.fragments.len() == 1 {
            return Some((self.fragments[0].clone(), self.last_seq));
        }
        let mut merged = Vec::with_capacity(self.total_bytes);
        for frag in &self.fragments {
            merged.extend_from_slice(frag);
        }
        Some((Bytes::from(merged), self.last_seq))
    }
}

struct CameraChannel {
    resource_id: ResourceId,
    rtsp_url: RwLock<String>,
    init: RwLock<Option<(u64, Fmp4Init)>>,
    init_notify: Notify,
    wake_notify: Notify,
    gop: RwLock<GopCache>,
    tx: broadcast::Sender<LiveFragment>,
    viewers: AtomicUsize,
    last_touch: Mutex<Instant>,
    keep_warm: AtomicBool,
    alive: AtomicBool,
    generation: AtomicU64,
    next_seq: AtomicU64,
}

impl CameraChannel {
    fn new(resource_id: ResourceId, rtsp_url: String, keep_warm: bool) -> Self {
        // 128 slots covers ~4–5 seconds of burst headroom at ~30–40ms fragment cadence
        // without pinning hundreds of megabytes of idle video frames in RAM.
        let (tx, _) = broadcast::channel(128);
        Self {
            resource_id,
            rtsp_url: RwLock::new(rtsp_url),
            init: RwLock::new(None),
            init_notify: Notify::new(),
            wake_notify: Notify::new(),
            gop: RwLock::new(GopCache::new()),
            tx,
            viewers: AtomicUsize::new(0),
            last_touch: Mutex::new(Instant::now()),
            keep_warm: AtomicBool::new(keep_warm),
            alive: AtomicBool::new(true),
            generation: AtomicU64::new(0),
            next_seq: AtomicU64::new(0),
        }
    }

    async fn touch(&self) {
        *self.last_touch.lock().await = Instant::now();
    }

    async fn wait_for_init(&self, timeout: Duration) -> Option<(u64, Fmp4Init)> {
        if let Some(init) = self.init.read().await.clone() {
            return Some(init);
        }
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(init) = self.init.read().await.clone() {
                return Some(init);
            }
            if !self.alive.load(Ordering::Acquire) {
                return None;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return None;
            }
            let notified = self.init_notify.notified();
            if tokio::time::timeout(remaining.min(Duration::from_millis(500)), notified)
                .await
                .is_err()
                && !self.alive.load(Ordering::Acquire)
            {
                return None;
            }
        }
    }
}

struct ViewerGuard {
    channel: Arc<CameraChannel>,
}

impl ViewerGuard {
    fn attach(channel: Arc<CameraChannel>) -> Self {
        channel.viewers.fetch_add(1, Ordering::AcqRel);
        Self { channel }
    }
}

impl Drop for ViewerGuard {
    fn drop(&mut self) {
        self.channel.viewers.fetch_sub(1, Ordering::AcqRel);
        let ch = self.channel.clone();
        tokio::spawn(async move {
            ch.touch().await;
        });
    }
}

type CameraChannelMap = HashMap<(ResourceId, bool), Arc<CameraChannel>>;

#[derive(Clone, Default)]
pub struct CameraStreamHub {
    channels: Arc<Mutex<CameraChannelMap>>,
}

impl CameraStreamHub {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns true if `(resource_id, package_lens)` already has an active live hub in RAM.
    pub async fn has_live_channel(&self, resource_id: ResourceId, package_lens: bool) -> bool {
        let map = self.channels.lock().await;
        map.get(&(resource_id, package_lens))
            .is_some_and(|ch| ch.alive.load(Ordering::Acquire))
    }

    /// Returns true ONLY when `(resource_id, package_lens)` is alive AND already has a ready
    /// fMP4 init segment cached in RAM. A worker stuck in retry backoff returns `false` so
    /// incoming viewers immediately re-resolve a fresh RTSP URL and wake the worker.
    pub async fn has_ready_channel(&self, resource_id: ResourceId, package_lens: bool) -> bool {
        let ch = {
            let map = self.channels.lock().await;
            map.get(&(resource_id, package_lens))
                .filter(|ch| ch.alive.load(Ordering::Acquire))
                .cloned()
        };
        match ch {
            Some(ch) => ch.init.read().await.is_some(),
            None => false,
        }
    }

    /// Warms a camera's zero-transcode fMP4 hub in the background so subsequent
    /// viewers receive `ftyp+moov` + the latest keyframe GOP in <50ms.
    pub async fn warm(&self, resource_id: ResourceId, rtsp_url: String) {
        let _ = self.get_or_start(resource_id, false, rtsp_url, false).await;
    }

    /// Keeps a camera lens's zero-transcode fMP4 hub permanently hot in RAM
    /// (with automatic self-healing reconnect on RTSP hiccups) so tapping any
    /// camera or swapping to a Doorbell's Package lens opens live video
    /// instantaneously without waiting for RTSP handshake or the next keyframe.
    pub async fn warm_persistent(&self, resource_id: ResourceId, rtsp_url: String) {
        let _ = self.get_or_start(resource_id, false, rtsp_url, true).await;
    }

    /// Keeps a specific lens (`package_lens = true` or `false`) hot in RAM.
    pub async fn warm_persistent_lens(
        &self,
        resource_id: ResourceId,
        package_lens: bool,
        rtsp_url: String,
    ) {
        let _ = self
            .get_or_start(resource_id, package_lens, rtsp_url, true)
            .await;
    }

    /// Ensures a zero-transcode fMP4 remuxer is running for `(resource_id, package_lens)`,
    /// returning the shared channel immediately.
    async fn get_or_start(
        &self,
        resource_id: ResourceId,
        package_lens: bool,
        rtsp_url: String,
        keep_warm: bool,
    ) -> Arc<CameraChannel> {
        let key = (resource_id, package_lens);
        let mut map = self.channels.lock().await;
        if let Some(existing) = map.get(&key)
            && existing.alive.load(Ordering::Acquire)
        {
            if keep_warm {
                existing.keep_warm.store(true, Ordering::Release);
            }
            let ch = existing.clone();
            drop(map);
            *ch.rtsp_url.write().await = rtsp_url;
            ch.touch().await;
            // Immediately wake a worker sleeping in reconnect backoff if a viewer or refresher arrived.
            if ch.init.read().await.is_none() {
                ch.wake_notify.notify_one();
            }
            return ch;
        }

        let channel = Arc::new(CameraChannel::new(resource_id, rtsp_url, keep_warm));
        map.insert(key, channel.clone());
        drop(map);

        let hub_map = self.channels.clone();
        let worker_ch = channel.clone();
        tokio::spawn(async move {
            let mut backoff_secs = 1u64;
            let mut seen_non_avc = false;
            // UniFi Protect doorbell package lenses stream low-FPS/non-standard video parameters
            // that fMP4 `-c:v copy` rejects; start directly in zerolatency H.264 transcode so
            // package lenses warm instantaneously without a failed CopyVideoOnly probe.
            let mut mode = if package_lens {
                Fmp4WorkerMode::TranscodeH264
            } else {
                Fmp4WorkerMode::CopyDirect
            };
            loop {
                let started = Instant::now();
                let current_url = worker_ch.rtsp_url.read().await.clone();
                let outcome =
                    run_ffmpeg_fmp4_worker(worker_ch.clone(), package_lens, mode, current_url)
                        .await;
                // Clear stale GOP frames between worker generations so new viewers never get pre-crash fragments.
                worker_ch.gop.write().await.clear();
                *worker_ch.init.write().await = None;

                if matches!(outcome, WorkerOutcome::NonAvcCodec) {
                    seen_non_avc = true;
                }

                // Automatic codec/audio fallback for third-party RTSP cameras (Wyze, Tapo, Reolink, etc.):
                // 1) CopyDirect (-c:v copy -c:a copy) is zero-CPU & zero-priming-delay for Protect/AAC cameras.
                // 2) If audio isn't Safari-compatible AAC (e.g. G.711/Opus), transcode audio only.
                // 3) If audio m-line stalled/failed before init, drop audio and retry at 0% video CPU.
                // 4) If video codec isn't browser-universal H.264 (e.g. H.265/HEVC or MJPEG), transcode to H.264.
                let next_fallback = match outcome {
                    WorkerOutcome::NonAvcCodec => Some(Fmp4WorkerMode::TranscodeH264),
                    WorkerOutcome::UnsupportedAudio => match mode {
                        Fmp4WorkerMode::CopyDirect => Some(Fmp4WorkerMode::CopyTranscodeAudio),
                        _ => Some(Fmp4WorkerMode::CopyVideoOnly),
                    },
                    WorkerOutcome::FailedBeforeInit => match mode {
                        Fmp4WorkerMode::CopyDirect => Some(Fmp4WorkerMode::CopyTranscodeAudio),
                        Fmp4WorkerMode::CopyTranscodeAudio => Some(Fmp4WorkerMode::CopyVideoOnly),
                        Fmp4WorkerMode::CopyVideoOnly => Some(Fmp4WorkerMode::TranscodeH264),
                        Fmp4WorkerMode::TranscodeH264 => None,
                    },
                    WorkerOutcome::Streamed => None,
                };

                if let Some(fallback_mode) = next_fallback
                    && fallback_mode != mode
                {
                    warn!(
                        resource_id = %worker_ch.resource_id,
                        from_mode = ?mode,
                        to_mode = ?fallback_mode,
                        "RTSP camera failed init or used non-H.264 codec; retrying with compatibility fallback"
                    );
                    mode = fallback_mode;
                    continue;
                }

                if !worker_ch.keep_warm.load(Ordering::Acquire) {
                    break;
                }
                // Reset backoff if stream stayed healthy for >= 30s
                if started.elapsed() >= Duration::from_secs(30) {
                    backoff_secs = 1;
                }
                // After exhausting fallback attempts on a transient RTSP outage, restore zero-CPU
                // CopyDirect for standard H.264 main lenses so one boot hiccup never permanently
                // pins a Protect camera in TranscodeH264.
                if !package_lens
                    && !seen_non_avc
                    && matches!(outcome, WorkerOutcome::FailedBeforeInit)
                {
                    mode = Fmp4WorkerMode::CopyDirect;
                }
                warn!(
                    resource_id = %worker_ch.resource_id,
                    package_lens,
                    ?mode,
                    backoff_secs,
                    "Persistent live fMP4 worker exited; auto-healing stream"
                );
                let woke_by_viewer = tokio::select! {
                    () = tokio::time::sleep(Duration::from_secs(backoff_secs)) => false,
                    () = worker_ch.wake_notify.notified() => true,
                };
                if woke_by_viewer {
                    backoff_secs = 1;
                } else {
                    backoff_secs = (backoff_secs * 2).min(30);
                }
            }
            worker_ch.alive.store(false, Ordering::Release);
            worker_ch.init_notify.notify_waiters();
            let mut guard = hub_map.lock().await;
            if let Some(cur) = guard.get(&key)
                && Arc::ptr_eq(cur, &worker_ch)
            {
                guard.remove(&key);
            }
        });

        channel
    }

    /// Streams live fMP4 frames over an already-upgraded Axum WebSocket.
    /// When `rtsp_url` is `None`, attaches directly to an already-hot channel in RAM
    /// with zero upstream Protect API latency.
    pub async fn serve_websocket(
        &self,
        resource_id: ResourceId,
        package_lens: bool,
        rtsp_url: Option<String>,
        mut socket: WebSocket,
    ) {
        let channel = match rtsp_url {
            Some(url) => {
                self.get_or_start(resource_id, package_lens, url, false)
                    .await
            }
            None => {
                let maybe = {
                    let map = self.channels.lock().await;
                    map.get(&(resource_id, package_lens))
                        .filter(|ch| ch.alive.load(Ordering::Acquire))
                        .cloned()
                };
                match maybe {
                    Some(ch) => {
                        ch.touch().await;
                        ch
                    }
                    None => {
                        let _ = socket
                            .send(Message::Text(
                                json!({
                                    "type": "error",
                                    "message": "Camera live stream closed before attach"
                                })
                                .to_string()
                                .into(),
                            ))
                            .await;
                        return;
                    }
                }
            }
        };
        let _viewer_guard = ViewerGuard::attach(channel.clone());
        channel.touch().await;

        let Some((init_generation, init)) = channel.wait_for_init(Duration::from_secs(12)).await
        else {
            let _ = tokio::time::timeout(
                WS_SEND_TIMEOUT,
                socket.send(Message::Text(
                    json!({
                        "type": "error",
                        "message": "Camera live fMP4 stream timed out waiting for init segment"
                    })
                    .to_string()
                    .into(),
                )),
            )
            .await;
            return;
        };

        // Subscribe BEFORE reading GOP snapshot so we never miss a fragment between
        // the coalesced GOP burst and live broadcast forwarding, and use `burst_last_seq`
        // to drop any overlapping fragment cleanly.
        let mut rx = channel.tx.subscribe();
        let gop_snapshot = channel.gop.read().await.coalesced_snapshot();
        let burst_last_seq = gop_snapshot.as_ref().map_or(0, |(_, seq)| *seq);

        if !send_ws_bounded(
            &mut socket,
            Message::Text(
                json!({
                    "type": "init",
                    "mime": init.mime,
                })
                .to_string()
                .into(),
            ),
        )
        .await
        {
            return;
        }

        if !send_ws_bounded(&mut socket, Message::Binary(init.segment)).await {
            return;
        }

        if let Some((merged_gop, _)) = gop_snapshot
            && !send_ws_bounded(&mut socket, Message::Binary(merged_gop)).await
        {
            return;
        }

        // Tell the browser the cached GOP burst is complete so it immediately seeks
        // to the exact live edge (`buffered.end`) before painting frame #1.
        if !send_ws_bounded(
            &mut socket,
            Message::Text(json!({ "type": "live" }).to_string().into()),
        )
        .await
        {
            return;
        }

        let mut keepalive = tokio::time::interval(Duration::from_secs(20));
        keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut awaiting_keyframe = false;

        loop {
            tokio::select! {
                recv = rx.recv() => {
                    match recv {
                        Ok(frag) => {
                            if frag.generation != init_generation {
                                // Camera worker auto-healed with a fresh ftyp+moov init segment;
                                // notify client to crossfade cleanly onto the new generation.
                                let _ = send_ws_bounded(
                                    &mut socket,
                                    Message::Text(json!({"type": "reset"}).to_string().into()),
                                )
                                .await;
                                break;
                            }
                            if frag.seq <= burst_last_seq {
                                continue;
                            }
                            if awaiting_keyframe {
                                if !frag.is_keyframe {
                                    continue;
                                }
                                awaiting_keyframe = false;
                            }
                            if !send_ws_bounded(&mut socket, Message::Binary(frag.data)).await {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                            debug!(%resource_id, skipped, "live fMP4 viewer lagged; waiting for next keyframe");
                            awaiting_keyframe = true;
                        }
                        Err(broadcast::error::RecvError::Closed) => {
                            break;
                        }
                    }
                }
                incoming = socket.next() => {
                    match incoming {
                        Some(Ok(Message::Ping(payload))) => {
                            if !send_ws_bounded(&mut socket, Message::Pong(payload)).await {
                                break;
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Ok(_)) => {}
                        Some(Err(_)) => break,
                    }
                }
                _ = keepalive.tick() => {
                    channel.touch().await;
                    if !channel.alive.load(Ordering::Acquire) {
                        break;
                    }
                    // Active WebSocket Ping keeps mobile/reverse-proxy paths alive and prunes zombie sockets.
                    if !send_ws_bounded(&mut socket, Message::Ping(Bytes::from_static(b"k"))).await {
                        break;
                    }
                }
            }
        }
    }
}

async fn send_ws_bounded(socket: &mut WebSocket, msg: Message) -> bool {
    matches!(
        tokio::time::timeout(WS_SEND_TIMEOUT, socket.send(msg)).await,
        Ok(Ok(()))
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fmp4WorkerMode {
    CopyDirect,
    CopyTranscodeAudio,
    CopyVideoOnly,
    TranscodeH264,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkerOutcome {
    Streamed,
    FailedBeforeInit,
    NonAvcCodec,
    UnsupportedAudio,
}

async fn run_ffmpeg_fmp4_worker(
    channel: Arc<CameraChannel>,
    package_lens: bool,
    mode: Fmp4WorkerMode,
    rtsp_url: String,
) -> WorkerOutcome {
    info!(
        resource_id = %channel.resource_id,
        package_lens,
        ?mode,
        "Starting ultra-low-latency fMP4 live camera hub"
    );

    let mut cmd = tokio::process::Command::new("ffmpeg");
    match mode {
        Fmp4WorkerMode::CopyDirect => {
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-timeout",
                "10000000",
                "-probesize",
                "131072",
                "-analyzeduration",
                "350000",
                "-fflags",
                "+nobuffer+genpts+discardcorrupt",
                "-flags",
                "low_delay",
                "-max_delay",
                "0",
                "-rtsp_transport",
                "tcp",
                "-i",
                &rtsp_url,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                "-muxdelay",
                "0",
                "-muxpreload",
                "0",
                "-movflags",
                "+empty_moov+default_base_moof+omit_tfhd_offset",
                "-frag_duration",
                "40000",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "-",
            ]);
        }
        Fmp4WorkerMode::CopyTranscodeAudio => {
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-timeout",
                "10000000",
                "-probesize",
                "131072",
                "-analyzeduration",
                "350000",
                "-fflags",
                "+nobuffer+genpts+discardcorrupt",
                "-flags",
                "low_delay",
                "-max_delay",
                "0",
                "-rtsp_transport",
                "tcp",
                "-i",
                &rtsp_url,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-ac",
                "1",
                "-b:a",
                "64k",
                "-avoid_negative_ts",
                "make_zero",
                "-muxdelay",
                "0",
                "-muxpreload",
                "0",
                "-movflags",
                "+empty_moov+default_base_moof+omit_tfhd_offset",
                "-frag_duration",
                "40000",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "-",
            ]);
        }
        Fmp4WorkerMode::CopyVideoOnly => {
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-timeout",
                "10000000",
                "-probesize",
                "262144",
                "-analyzeduration",
                "500000",
                "-fflags",
                "+nobuffer+genpts+discardcorrupt",
                "-flags",
                "low_delay",
                "-max_delay",
                "0",
                "-rtsp_transport",
                "tcp",
                "-i",
                &rtsp_url,
                "-map",
                "0:v:0",
                "-an",
                "-c:v",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                "-muxdelay",
                "0",
                "-muxpreload",
                "0",
                "-movflags",
                "+frag_every_frame+empty_moov+default_base_moof+omit_tfhd_offset",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "-",
            ]);
        }
        Fmp4WorkerMode::TranscodeH264 => {
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-timeout",
                "10000000",
                "-probesize",
                "262144",
                "-analyzeduration",
                "500000",
                "-fflags",
                "+nobuffer+genpts+discardcorrupt",
                "-flags",
                "low_delay",
                "-max_delay",
                "0",
                "-rtsp_transport",
                "tcp",
                "-i",
                &rtsp_url,
                "-map",
                "0:v:0",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-pix_fmt",
                "yuv420p",
                "-profile:v",
                "main",
                "-g",
                "30",
                "-avoid_negative_ts",
                "make_zero",
                "-muxdelay",
                "0",
                "-muxpreload",
                "0",
                "-movflags",
                "+frag_every_frame+empty_moov+default_base_moof+omit_tfhd_offset",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "-",
            ]);
        }
    }

    let mut child = match cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(c) => c,
        Err(err) => {
            warn!(resource_id = %channel.resource_id, package_lens, ?mode, error = %err, "Failed to spawn ffmpeg fMP4 hub");
            return WorkerOutcome::FailedBeforeInit;
        }
    };

    let Some(mut stdout) = child.stdout.take() else {
        return WorkerOutcome::FailedBeforeInit;
    };
    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        tokio::spawn(async move {
            // Keep only the last 4 KiB of stderr so long-running persistent ffmpeg
            // workers can never leak memory if RTSP logs warnings over days/weeks.
            let mut tail = Vec::with_capacity(4096);
            let mut tmp = [0u8; 2048];
            while let Ok(n) = err_pipe.read(&mut tmp).await {
                if n == 0 {
                    break;
                }
                tail.extend_from_slice(&tmp[..n]);
                if tail.len() > 8192 {
                    let drop_n = tail.len() - 4096;
                    tail.drain(..drop_n);
                }
            }
            String::from_utf8_lossy(&tail)
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(|s| s.trim().to_string())
        })
    });

    let mut parser = Mp4StreamSplitter::new();
    let mut read_buf = vec![0u8; 64 * 1024];
    let mut idle_tick = tokio::time::interval(Duration::from_secs(10));
    idle_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let stall_timeout = if package_lens {
        WORKER_STALL_TIMEOUT_PACKAGE
    } else {
        WORKER_STALL_TIMEOUT_MAIN
    };
    let mut last_activity_at = Instant::now();
    let generation = channel.generation.fetch_add(1, Ordering::AcqRel) + 1;
    let mut got_init = false;
    let mut non_avc = false;
    let mut unsupported_audio = false;

    loop {
        tokio::select! {
            res = stdout.read(&mut read_buf) => {
                match res {
                    Ok(0) => {
                        debug!(resource_id = %channel.resource_id, "ffmpeg fMP4 stream reached EOF");
                        break;
                    }
                    Ok(n) => {
                        last_activity_at = Instant::now();
                        for event in parser.push(&read_buf[..n]) {
                            match event {
                                Mp4Event::Init(init) => {
                                    // If stream is H.265/HEVC (hev1/hvc1) instead of browser-universal H.264 (avc1),
                                    // switch immediately to H.264 transcode fallback so Firefox/Chrome/Safari all play.
                                    if mode != Fmp4WorkerMode::TranscodeH264 && !init.has_avc {
                                        warn!(
                                            resource_id = %channel.resource_id,
                                            mime = %init.mime,
                                            "Non-H.264 camera stream detected; switching to H.264 transcode"
                                        );
                                        non_avc = true;
                                        break;
                                    }
                                    // If CopyDirect copied a non-AAC audio codec (e.g. G.711/Opus),
                                    // immediately fall back to CopyTranscodeAudio so Safari/Chrome MSE play audio.
                                    if mode == Fmp4WorkerMode::CopyDirect && init.has_unsupported_audio {
                                        warn!(
                                            resource_id = %channel.resource_id,
                                            mime = %init.mime,
                                            "Non-AAC audio track detected in CopyDirect; switching to AAC audio transcode"
                                        );
                                        unsupported_audio = true;
                                        break;
                                    }
                                    got_init = true;
                                    info!(
                                        resource_id = %channel.resource_id,
                                        mime = %init.mime,
                                        init_bytes = init.segment.len(),
                                        video_track_id = init.video_track_id,
                                        generation,
                                        ?mode,
                                        "fMP4 init segment ready"
                                    );
                                    *channel.init.write().await = Some((generation, init));
                                    channel.init_notify.notify_waiters();
                                }
                                Mp4Event::Fragment { data, is_keyframe } => {
                                    let seq = channel.next_seq.fetch_add(1, Ordering::AcqRel) + 1;
                                    let has_viewers = channel.tx.receiver_count() > 0;
                                    if has_viewers {
                                        channel.gop.write().await.push(data.clone(), is_keyframe, seq);
                                        let _ = channel.tx.send(LiveFragment {
                                            data,
                                            is_keyframe,
                                            generation,
                                            seq,
                                        });
                                    } else {
                                        // Still keep the latest GOP hot in RAM for instant viewer attach,
                                        // without pinning idle fragments inside the broadcast ring buffer.
                                        channel.gop.write().await.push(data, is_keyframe, seq);
                                    }
                                }
                            }
                        }
                        if non_avc || unsupported_audio {
                            break;
                        }
                    }
                    Err(err) => {
                        warn!(resource_id = %channel.resource_id, error = %err, "ffmpeg fMP4 stdout read error");
                        break;
                    }
                }
            }
            _ = idle_tick.tick() => {
                if last_activity_at.elapsed() >= stall_timeout {
                    warn!(
                        resource_id = %channel.resource_id,
                        package_lens,
                        stalled_secs = last_activity_at.elapsed().as_secs(),
                        "ffmpeg fMP4 worker stalled with no output; restarting RTSP session"
                    );
                    break;
                }
                if !channel.keep_warm.load(Ordering::Acquire)
                    && channel.viewers.load(Ordering::Acquire) == 0
                {
                    let elapsed = channel.last_touch.lock().await.elapsed();
                    if elapsed >= HUB_IDLE_TTL {
                        info!(resource_id = %channel.resource_id, "Stopping idle fMP4 camera hub");
                        break;
                    }
                }
            }
        }
    }

    let _ = child.kill().await;
    if let Some(h) = stderr_handle
        && let Ok(Some(last_err)) = tokio::time::timeout(Duration::from_secs(1), h)
            .await
            .unwrap_or(Ok(None))
    {
        warn!(resource_id = %channel.resource_id, ?mode, stderr = %last_err, "ffmpeg fMP4 worker stderr");
    }

    if non_avc {
        WorkerOutcome::NonAvcCodec
    } else if unsupported_audio {
        WorkerOutcome::UnsupportedAudio
    } else if got_init {
        WorkerOutcome::Streamed
    } else {
        WorkerOutcome::FailedBeforeInit
    }
}

// ==================== ISO BMFF / fMP4 BOX PARSER ====================

#[derive(Debug)]
enum Mp4Event {
    Init(Fmp4Init),
    Fragment { data: Bytes, is_keyframe: bool },
}

struct Mp4StreamSplitter {
    buf: Vec<u8>,
    ftyp: Option<Vec<u8>>,
    pending_moof: Option<Vec<u8>>,
    video_track_id: u32,
    init_emitted: bool,
}

impl Mp4StreamSplitter {
    fn new() -> Self {
        Self {
            buf: Vec::with_capacity(128 * 1024),
            ftyp: None,
            pending_moof: None,
            video_track_id: 1,
            init_emitted: false,
        }
    }

    fn push(&mut self, chunk: &[u8]) -> Vec<Mp4Event> {
        self.buf.extend_from_slice(chunk);
        let mut events = Vec::new();

        loop {
            if self.buf.len() < 8 {
                break;
            }
            let size32 = u32::from_be_bytes([self.buf[0], self.buf[1], self.buf[2], self.buf[3]]);
            let box_type: [u8; 4] = [self.buf[4], self.buf[5], self.buf[6], self.buf[7]];

            let box_size: usize = if size32 == 1 {
                if self.buf.len() < 16 {
                    break;
                }
                let size64 = u64::from_be_bytes([
                    self.buf[8],
                    self.buf[9],
                    self.buf[10],
                    self.buf[11],
                    self.buf[12],
                    self.buf[13],
                    self.buf[14],
                    self.buf[15],
                ]);
                usize::try_from(size64).unwrap_or(MAX_MP4_BOX_BYTES + 1)
            } else {
                size32 as usize
            };

            if !(8..=MAX_MP4_BOX_BYTES).contains(&box_size) {
                // Corrupt/unknown box framing; reset buffer to avoid wedging forever.
                self.buf.clear();
                break;
            }
            if self.buf.len() < box_size {
                break;
            }

            let raw_box: Vec<u8> = self.buf.drain(..box_size).collect();
            match &box_type {
                b"ftyp" => {
                    self.ftyp = Some(raw_box);
                }
                b"moov" => {
                    let parsed = parse_moov_codecs(&raw_box);
                    self.video_track_id = parsed.video_track_id;
                    let mut segment =
                        Vec::with_capacity(self.ftyp.as_ref().map_or(0, Vec::len) + raw_box.len());
                    if let Some(ftyp) = self.ftyp.as_ref() {
                        segment.extend_from_slice(ftyp);
                    }
                    segment.extend_from_slice(&raw_box);
                    self.init_emitted = true;
                    events.push(Mp4Event::Init(Fmp4Init {
                        mime: parsed.mime,
                        segment: Bytes::from(segment),
                        video_track_id: parsed.video_track_id,
                        has_avc: parsed.has_avc,
                        has_unsupported_audio: parsed.has_unsupported_audio,
                    }));
                }
                b"moof" => {
                    self.pending_moof = Some(raw_box);
                }
                b"mdat" => {
                    if self.init_emitted
                        && let Some(moof) = self.pending_moof.take()
                    {
                        let is_keyframe = moof_has_video_keyframe(&moof, self.video_track_id);
                        let mut frag = Vec::with_capacity(moof.len() + raw_box.len());
                        frag.extend_from_slice(&moof);
                        frag.extend_from_slice(&raw_box);
                        events.push(Mp4Event::Fragment {
                            data: Bytes::from(frag),
                            is_keyframe,
                        });
                    }
                }
                _ => {}
            }
        }

        if self.buf.is_empty() && self.buf.capacity() > 512 * 1024 {
            self.buf.shrink_to(128 * 1024);
        }

        events
    }
}

struct MoovCodecInfo {
    mime: String,
    video_track_id: u32,
    has_avc: bool,
    has_unsupported_audio: bool,
}

fn iter_child_boxes(data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    let mut offset = 0usize;
    std::iter::from_fn(move || {
        if offset + 8 > data.len() {
            return None;
        }
        let size32 = u32::from_be_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]);
        let typ = [
            data[offset + 4],
            data[offset + 5],
            data[offset + 6],
            data[offset + 7],
        ];
        let (header_len, total_size) = if size32 == 1 {
            if offset + 16 > data.len() {
                return None;
            }
            let sz = u64::from_be_bytes([
                data[offset + 8],
                data[offset + 9],
                data[offset + 10],
                data[offset + 11],
                data[offset + 12],
                data[offset + 13],
                data[offset + 14],
                data[offset + 15],
            ]);
            (16usize, usize::try_from(sz).ok()?)
        } else if size32 == 0 {
            (8usize, data.len() - offset)
        } else {
            (8usize, size32 as usize)
        };
        if total_size < header_len || offset + total_size > data.len() {
            return None;
        }
        let payload = &data[offset + header_len..offset + total_size];
        offset += total_size;
        Some((typ, payload))
    })
}

fn parse_tkhd_track_id(payload: &[u8]) -> Option<u32> {
    if payload.len() < 20 {
        return None;
    }
    let version = payload[0];
    let id_offset = if version == 1 { 20 } else { 12 };
    if payload.len() < id_offset + 4 {
        return None;
    }
    Some(u32::from_be_bytes([
        payload[id_offset],
        payload[id_offset + 1],
        payload[id_offset + 2],
        payload[id_offset + 3],
    ]))
}

fn scan_stsd_for_codecs(
    stsd_payload: &[u8],
    avc_out: &mut Option<String>,
    has_aac: &mut bool,
    has_unsupported_audio: &mut bool,
) -> bool {
    // FullBox: 4 bytes version/flags + 4 bytes entry_count
    if stsd_payload.len() < 8 {
        return false;
    }
    let mut found_video = false;
    for (entry_type, entry_payload) in iter_child_boxes(&stsd_payload[8..]) {
        match &entry_type {
            b"avc1" | b"avc3" => {
                found_video = true;
                // VisualSampleEntry has 78 bytes of fixed header before child boxes (`avcC`, etc.)
                if entry_payload.len() > 78 {
                    for (sub_type, sub_payload) in iter_child_boxes(&entry_payload[78..]) {
                        if &sub_type == b"avcC" && sub_payload.len() >= 4 {
                            *avc_out = Some(format!(
                                "avc1.{:02x}{:02x}{:02x}",
                                sub_payload[1], sub_payload[2], sub_payload[3]
                            ));
                        }
                    }
                }
            }
            b"mp4a" => {
                *has_aac = true;
            }
            b"Opus" | b"ulaw" | b"alaw" | b"samr" | b"sawb" | b"ipcm" | b"fpcm" | b"sowt"
            | b"twos" | b"raw " | b"ac-3" | b"ec-3" => {
                *has_unsupported_audio = true;
            }
            _ => {}
        }
    }
    found_video
}

fn parse_moov_codecs(moov_box: &[u8]) -> MoovCodecInfo {
    let payload = if moov_box.len() > 8 {
        &moov_box[8..]
    } else {
        &[]
    };
    let mut avc_codec: Option<String> = None;
    let mut has_aac = false;
    let mut has_unsupported_audio = false;
    let mut video_track_id = 1u32;

    for (typ, trak_payload) in iter_child_boxes(payload) {
        if &typ != b"trak" {
            continue;
        }
        let mut this_track_id = None;
        let mut this_is_video = false;
        for (sub_typ, sub_payload) in iter_child_boxes(trak_payload) {
            match &sub_typ {
                b"tkhd" => {
                    this_track_id = parse_tkhd_track_id(sub_payload);
                }
                b"mdia" => {
                    for (m_typ, m_payload) in iter_child_boxes(sub_payload) {
                        if &m_typ == b"minf" {
                            for (minf_typ, minf_payload) in iter_child_boxes(m_payload) {
                                if &minf_typ == b"stbl" {
                                    for (s_typ, s_payload) in iter_child_boxes(minf_payload) {
                                        if &s_typ == b"stsd"
                                            && scan_stsd_for_codecs(
                                                s_payload,
                                                &mut avc_codec,
                                                &mut has_aac,
                                                &mut has_unsupported_audio,
                                            )
                                        {
                                            this_is_video = true;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if this_is_video && let Some(tid) = this_track_id {
            video_track_id = tid;
        }
    }

    let has_avc = avc_codec.is_some();
    let video = avc_codec.unwrap_or_else(|| "avc1.4d4028".to_string());
    let mime = if has_aac {
        format!("video/mp4; codecs=\"{video}, mp4a.40.2\"")
    } else {
        format!("video/mp4; codecs=\"{video}\"")
    };
    MoovCodecInfo {
        mime,
        video_track_id,
        has_avc,
        has_unsupported_audio,
    }
}

/// Returns true if the `moof` box contains a sync sample (IDR keyframe) on `video_track_id`.
fn moof_has_video_keyframe(moof_box: &[u8], video_track_id: u32) -> bool {
    if moof_box.len() <= 8 {
        return false;
    }
    for (typ, traf_payload) in iter_child_boxes(&moof_box[8..]) {
        if &typ != b"traf" {
            continue;
        }
        let mut track_id = None;
        let mut default_sample_flags: Option<u32> = None;
        let mut found_sync_in_trun: Option<bool> = None;

        for (sub_typ, sub_payload) in iter_child_boxes(traf_payload) {
            match &sub_typ {
                b"tfhd" if sub_payload.len() >= 8 => {
                    let tf_flags =
                        u32::from_be_bytes([0, sub_payload[1], sub_payload[2], sub_payload[3]]);
                    track_id = Some(u32::from_be_bytes([
                        sub_payload[4],
                        sub_payload[5],
                        sub_payload[6],
                        sub_payload[7],
                    ]));
                    let mut pos = 8usize;
                    if (tf_flags & 0x0000_0001) != 0 {
                        pos += 8; // base_data_offset
                    }
                    if (tf_flags & 0x0000_0002) != 0 {
                        pos += 4; // sample_description_index
                    }
                    if (tf_flags & 0x0000_0008) != 0 {
                        pos += 4; // default_sample_duration
                    }
                    if (tf_flags & 0x0000_0010) != 0 {
                        pos += 4; // default_sample_size
                    }
                    if (tf_flags & 0x0000_0020) != 0 && sub_payload.len() >= pos + 4 {
                        default_sample_flags = Some(u32::from_be_bytes([
                            sub_payload[pos],
                            sub_payload[pos + 1],
                            sub_payload[pos + 2],
                            sub_payload[pos + 3],
                        ]));
                    }
                }
                b"trun" if sub_payload.len() >= 8 => {
                    let tr_flags =
                        u32::from_be_bytes([0, sub_payload[1], sub_payload[2], sub_payload[3]]);
                    let sample_count = u32::from_be_bytes([
                        sub_payload[4],
                        sub_payload[5],
                        sub_payload[6],
                        sub_payload[7],
                    ]);
                    if sample_count == 0 {
                        continue;
                    }
                    let mut pos = 8usize;
                    if (tr_flags & 0x0000_0001) != 0 {
                        pos += 4; // data_offset
                    }
                    if (tr_flags & 0x0000_0004) != 0 && sub_payload.len() >= pos + 4 {
                        let flags = u32::from_be_bytes([
                            sub_payload[pos],
                            sub_payload[pos + 1],
                            sub_payload[pos + 2],
                            sub_payload[pos + 3],
                        ]);
                        pos += 4;
                        if (flags & 0x0001_0000) == 0 {
                            found_sync_in_trun = Some(true);
                        } else {
                            found_sync_in_trun.get_or_insert(false);
                        }
                    }
                    if (tr_flags & 0x0000_0400) != 0 {
                        let has_dur = (tr_flags & 0x0000_0100) != 0;
                        let has_sz = (tr_flags & 0x0000_0200) != 0;
                        let has_cto = (tr_flags & 0x0000_0800) != 0;
                        let mut any_sync = found_sync_in_trun.unwrap_or(false);
                        for _ in 0..sample_count.min(256) {
                            if has_dur {
                                pos += 4;
                            }
                            if has_sz {
                                pos += 4;
                            }
                            if sub_payload.len() < pos + 4 {
                                break;
                            }
                            let flags = u32::from_be_bytes([
                                sub_payload[pos],
                                sub_payload[pos + 1],
                                sub_payload[pos + 2],
                                sub_payload[pos + 3],
                            ]);
                            pos += 4;
                            if has_cto {
                                pos += 4;
                            }
                            if (flags & 0x0001_0000) == 0 {
                                any_sync = true;
                                break;
                            }
                        }
                        found_sync_in_trun = Some(any_sync);
                    }
                }
                _ => {}
            }
        }

        if track_id == Some(video_track_id) {
            if let Some(is_sync) = found_sync_in_trun {
                return is_sync;
            }
            if let Some(flags) = default_sample_flags {
                // ISO BMFF sample_flags bit 16 = sample_is_non_sync_sample (0 => IDR keyframe)
                return (flags & 0x0001_0000) == 0;
            }
        }
    }
    false
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn make_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let len = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(len as usize);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn mp4_splitter_extracts_avc_aac_mime_and_detects_keyframes() {
        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00");

        // Build minimal avc1 -> avcC (Main Profile 0x4d, 0x40, Level 4.0 0x28)
        let avcc = make_box(b"avcC", &[0x01, 0x4d, 0x40, 0x28, 0xff]);
        let mut avc1_payload = vec![0u8; 78];
        avc1_payload.extend_from_slice(&avcc);
        let avc1 = make_box(b"avc1", &avc1_payload);
        let mp4a = make_box(b"mp4a", &[0u8; 28]);

        let mut stsd_payload = vec![0u8; 8];
        stsd_payload[7] = 2;
        stsd_payload.extend_from_slice(&avc1);
        stsd_payload.extend_from_slice(&mp4a);
        let stsd = make_box(b"stsd", &stsd_payload);
        let stbl = make_box(b"stbl", &stsd);
        let minf = make_box(b"minf", &stbl);
        let mdia = make_box(b"mdia", &minf);

        let mut tkhd_payload = vec![0u8; 20];
        tkhd_payload[12..16].copy_from_slice(&1u32.to_be_bytes());
        let tkhd = make_box(b"tkhd", &tkhd_payload);

        let mut trak_payload = tkhd;
        trak_payload.extend_from_slice(&mdia);
        let trak = make_box(b"trak", &trak_payload);
        let moov = make_box(b"moov", &trak);

        // Keyframe moof (first_sample_flags = 0x0200_0000 -> sync sample)
        let mut tfhd_p = vec![0, 0, 0, 0x20];
        tfhd_p.extend_from_slice(&1u32.to_be_bytes()); // track_id = 1
        tfhd_p.extend_from_slice(&0x0101_0000u32.to_be_bytes()); // default non-sync
        let tfhd = make_box(b"tfhd", &tfhd_p);

        let mut trun_key_p = vec![0, 0, 0, 0x04]; // first_sample_flags_present
        trun_key_p.extend_from_slice(&5u32.to_be_bytes());
        trun_key_p.extend_from_slice(&0x0200_0000u32.to_be_bytes()); // sync!
        let trun_key = make_box(b"trun", &trun_key_p);

        let mut traf_key_p = tfhd.clone();
        traf_key_p.extend_from_slice(&trun_key);
        let moof_key = make_box(b"moof", &make_box(b"traf", &traf_key_p));
        let mdat = make_box(b"mdat", &[1, 2, 3, 4]);

        // Non-keyframe moof (uses tfhd default non-sync 0x0101_0000)
        let mut trun_p_p = vec![0, 0, 0, 0x00];
        trun_p_p.extend_from_slice(&5u32.to_be_bytes());
        let trun_p = make_box(b"trun", &trun_p_p);
        let mut traf_p_p = tfhd;
        traf_p_p.extend_from_slice(&trun_p);
        let moof_p = make_box(b"moof", &make_box(b"traf", &traf_p_p));

        let mut stream = Vec::new();
        stream.extend_from_slice(&ftyp);
        stream.extend_from_slice(&moov);
        stream.extend_from_slice(&moof_key);
        stream.extend_from_slice(&mdat);
        stream.extend_from_slice(&moof_p);
        stream.extend_from_slice(&mdat);

        // Feed in small fragmented chunks to prove streaming parser handles arbitrary splits
        let mut splitter = Mp4StreamSplitter::new();
        let mut events = Vec::new();
        for chunk in stream.chunks(17) {
            events.extend(splitter.push(chunk));
        }

        assert_eq!(events.len(), 3);
        match &events[0] {
            Mp4Event::Init(init) => {
                assert_eq!(init.mime, "video/mp4; codecs=\"avc1.4d4028, mp4a.40.2\"");
                assert_eq!(init.video_track_id, 1);
                assert!(init.has_avc);
                assert!(!init.has_unsupported_audio);
            }
            _ => panic!("expected Init"),
        }
        match &events[1] {
            Mp4Event::Fragment { is_keyframe, .. } => assert!(*is_keyframe),
            _ => panic!("expected keyframe Fragment"),
        }
        match &events[2] {
            Mp4Event::Fragment { is_keyframe, .. } => assert!(!*is_keyframe),
            _ => panic!("expected non-keyframe Fragment"),
        }
    }

    #[test]
    fn gop_cache_coalesces_single_buffer_and_tracks_last_seq() {
        let mut cache = GopCache::new();
        assert!(cache.coalesced_snapshot().is_none());

        // Pre-keyframe / audio-only fragments must never seed an empty GOP cache
        cache.push(Bytes::from_static(b"audio_only"), false, 9);
        assert!(cache.coalesced_snapshot().is_none());

        cache.push(Bytes::from_static(b"key1"), true, 10);
        cache.push(Bytes::from_static(b"p1"), false, 11);
        cache.push(Bytes::from_static(b"p2"), false, 12);

        let (merged, seq) = cache.coalesced_snapshot().unwrap();
        assert_eq!(merged.as_ref(), b"key1p1p2");
        assert_eq!(seq, 12);

        // Next keyframe resets the GOP cleanly
        cache.push(Bytes::from_static(b"key2"), true, 13);
        let (merged2, seq2) = cache.coalesced_snapshot().unwrap();
        assert_eq!(merged2.as_ref(), b"key2");
        assert_eq!(seq2, 13);
    }
}
