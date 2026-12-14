//! Isolated media processing boundary for HomeKit Camera RTP/SRTP streaming,
//! two-way audio, and HomeKit Secure Video (HKSV) fMP4 pre-buffering & HDS delivery.

use std::collections::VecDeque;
use std::net::IpAddr;

use rand::RngCore;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::process::Command;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("invalid RTP setup parameters: {0}")]
    InvalidSetup(String),
    #[error("failed to launch ffmpeg media worker: {0}")]
    FfmpegSpawn(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SrtpParameters {
    pub ssrc: u32,
    pub master_key: [u8; 16],
    pub master_salt: [u8; 14],
    pub target_ip: IpAddr,
    pub target_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraStreamSession {
    pub session_id: [u8; 16],
    pub source_rtsp_url: String,
    pub passthrough_video: bool,
    pub video: SrtpParameters,
    pub audio: SrtpParameters,
    pub two_way_audio_enabled: bool,
}

impl CameraStreamSession {
    /// Negotiates accessory-side SRTP parameters and determines whether video passthrough is viable.
    #[must_use]
    pub fn negotiate(
        session_id: [u8; 16],
        source_rtsp_url: String,
        source_codec_video: &str,
        controller_ip: IpAddr,
        video_port: u16,
        audio_port: u16,
        two_way_audio_enabled: bool,
    ) -> Self {
        let mut v_key = [0u8; 16];
        let mut v_salt = [0u8; 14];
        let mut a_key = [0u8; 16];
        let mut a_salt = [0u8; 14];
        let mut rng = rand::rng();
        rng.fill_bytes(&mut v_key);
        rng.fill_bytes(&mut v_salt);
        rng.fill_bytes(&mut a_key);
        rng.fill_bytes(&mut a_salt);

        let passthrough_video = source_codec_video.eq_ignore_ascii_case("H264");

        Self {
            session_id,
            source_rtsp_url,
            passthrough_video,
            video: SrtpParameters {
                ssrc: rng.next_u32().max(1),
                master_key: v_key,
                master_salt: v_salt,
                target_ip: controller_ip,
                target_port: video_port,
            },
            audio: SrtpParameters {
                ssrc: rng.next_u32().max(1),
                master_key: a_key,
                master_salt: a_salt,
                target_ip: controller_ip,
                target_port: audio_port,
            },
            two_way_audio_enabled,
        }
    }

    /// Negotiates accessory-side SRTP parameters from a canonical `StreamEndpoint`.
    pub fn negotiate_from_endpoint(
        session_id: [u8; 16],
        endpoint: &sentinel_core::StreamEndpoint,
        controller_ip: IpAddr,
        video_port: u16,
        audio_port: u16,
        two_way_audio_enabled: bool,
    ) -> Result<Self, MediaError> {
        let rtsp_url = endpoint.source.rtsp_url().ok_or_else(|| {
            MediaError::InvalidSetup(format!(
                "stream for lens '{}' does not expose an RTSP source",
                endpoint.lens_id
            ))
        })?;
        Ok(Self::negotiate(
            session_id,
            rtsp_url.to_string(),
            &endpoint.codec_video,
            controller_ip,
            video_port,
            audio_port,
            two_way_audio_enabled,
        ))
    }

    /// Generates the exact FFmpeg command-line arguments for isolated SRTP delivery
    /// (preferring `-vcodec copy` passthrough when the camera already outputs HomeKit-compatible H.264).
    #[must_use]
    pub fn build_ffmpeg_args(&self) -> Vec<String> {
        use base64::Engine;
        use base64::engine::general_purpose::STANDARD;

        let mut video_key_salt = Vec::with_capacity(30);
        video_key_salt.extend_from_slice(&self.video.master_key);
        video_key_salt.extend_from_slice(&self.video.master_salt);
        let video_srtp = STANDARD.encode(video_key_salt);

        let mut args = vec![
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "warning".to_string(),
            "-rtsp_transport".to_string(),
            "tcp".to_string(),
            "-i".to_string(),
            self.source_rtsp_url.clone(),
            "-map".to_string(),
            "0:v:0".to_string(),
        ];

        if self.passthrough_video {
            args.extend(["-vcodec".into(), "copy".into()]);
        } else {
            args.extend([
                "-vcodec".into(),
                "libx264".into(),
                "-preset".into(),
                "veryfast".into(),
                "-tune".into(),
                "zerolatency".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }

        args.extend([
            "-payload_type".into(),
            "99".into(),
            "-ssrc".into(),
            self.video.ssrc.to_string(),
            "-f".into(),
            "rtp".into(),
            "-srtp_out_suite".into(),
            "AES_CM_128_HMAC_SHA1_80".into(),
            "-srtp_out_params".into(),
            video_srtp,
            format!(
                "srtp://{}:{}?rtcpport={}",
                self.video.target_ip, self.video.target_port, self.video.target_port
            ),
        ]);
        args
    }
}

/// Checks whether an external `ffmpeg` binary is available on the host for transcoding fallback.
pub async fn probe_ffmpeg(ffmpeg_path: &str) -> bool {
    Command::new(ffmpeg_path)
        .arg("-version")
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Probed codec & geometry characteristics of an upstream camera RTSP stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RtspStreamProbe {
    pub video_codec: String,
    pub video_profile: Option<String>,
    pub video_level: i32,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub audio_codec: Option<String>,
}

impl RtspStreamProbe {
    /// Returns true only when the upstream stream is guaranteed decodable by Apple HomeKit's
    /// iOS/tvOS H.264 RTP decoder without re-encoding (`h264`, <= 1920x1080, <= Level 4.2).
    #[must_use]
    pub fn is_homekit_passthrough_safe(&self) -> bool {
        self.video_codec.eq_ignore_ascii_case("h264")
            && self.width > 0
            && self.width <= 1920
            && self.height > 0
            && self.height <= 1080
            && (self.video_level <= 0 || self.video_level <= 42)
    }
}

/// Probes an RTSP stream with `ffprobe` (4s timeout) to inspect video/audio codecs and geometry.
pub async fn probe_rtsp_stream(ffmpeg_path: &str, rtsp_url: &str) -> Option<RtspStreamProbe> {
    let ffprobe_bin = if let Some(prefix) = ffmpeg_path.strip_suffix("ffmpeg") {
        format!("{prefix}ffprobe")
    } else {
        "ffprobe".to_string()
    };

    let output = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        Command::new(&ffprobe_bin)
            .args([
                "-v",
                "quiet",
                "-rtsp_transport",
                "tcp",
                "-print_format",
                "json",
                "-show_streams",
                rtsp_url,
            ])
            .output(),
    )
    .await
    .ok()?
    .ok()?;

    if !output.status.success() {
        return None;
    }

    let doc: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let streams = doc.get("streams")?.as_array()?;
    let video = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(serde_json::Value::as_str) == Some("video"))?;
    let audio = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(serde_json::Value::as_str) == Some("audio"));

    Some(RtspStreamProbe {
        video_codec: video
            .get("codec_name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        video_profile: video
            .get("profile")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
        video_level: video
            .get("level")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0) as i32,
        width: video
            .get("width")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0) as u32,
        height: video
            .get("height")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0) as u32,
        has_audio: audio.is_some(),
        audio_codec: audio
            .and_then(|a| a.get("codec_name"))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
    })
}

/// HomeKit Secure Video (HKSV) bounded fMP4 pre-buffer ring.
/// Retains the latest `init_segment` (`ftyp` + `moov`) and up to `max_fragments` (`moof` + `mdat`)
/// so motion-triggered HDS uploads include pre-roll frames with strictly bounded RAM usage.
#[derive(Debug, Clone)]
pub struct HksvRecordingBuffer {
    init_segment: Option<Vec<u8>>,
    fragments: VecDeque<HksvFragment>,
    max_fragments: usize,
    max_total_bytes: usize,
    current_bytes: usize,
}

#[derive(Debug, Clone)]
pub struct HksvFragment {
    pub sequence_number: u64,
    pub duration_ms: u32,
    pub is_keyframe: bool,
    pub data: Vec<u8>,
}

impl HksvRecordingBuffer {
    #[must_use]
    pub fn new(max_fragments: usize, max_total_bytes: usize) -> Self {
        Self {
            init_segment: None,
            fragments: VecDeque::with_capacity(max_fragments),
            max_fragments: max_fragments.max(1),
            max_total_bytes: max_total_bytes.max(64 * 1024),
            current_bytes: 0,
        }
    }

    pub fn set_init_segment(&mut self, bytes: Vec<u8>) {
        self.init_segment = Some(bytes);
    }

    pub fn push_fragment(&mut self, fragment: HksvFragment) {
        self.current_bytes += fragment.data.len();
        self.fragments.push_back(fragment);
        while self.fragments.len() > self.max_fragments || self.current_bytes > self.max_total_bytes
        {
            if let Some(evicted) = self.fragments.pop_front() {
                self.current_bytes = self.current_bytes.saturating_sub(evicted.data.len());
            } else {
                break;
            }
        }
    }

    /// Extracts an ordered HDS delivery stream starting with the init segment and the earliest keyframe.
    #[must_use]
    pub fn drain_for_hds_clip(&self) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        if let Some(init) = &self.init_segment {
            out.push(init.clone());
        }
        let start_idx = self
            .fragments
            .iter()
            .position(|f| f.is_keyframe)
            .unwrap_or(0);
        for frag in self.fragments.iter().skip(start_idx) {
            out.push(frag.data.clone());
        }
        out
    }

    #[must_use]
    pub fn buffered_bytes(&self) -> usize {
        self.current_bytes
    }

    #[must_use]
    pub fn fragment_count(&self) -> usize {
        self.fragments.len()
    }
}
