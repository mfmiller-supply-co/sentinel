use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

fn default_lens_main() -> String {
    "main".to_string()
}

/// Transport-tagged media stream endpoint returned by `CameraMediaProvider`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(tag = "transport", rename_all = "snake_case")]
pub enum StreamSource {
    Rtsp { url: String },
    Hls { url: String },
    WebRtc { signaling_url: String },
    Mjpeg { url: String },
}

impl StreamSource {
    #[must_use]
    pub fn rtsp_url(&self) -> Option<&str> {
        match self {
            Self::Rtsp { url } => Some(url.as_str()),
            Self::Hls { .. } | Self::WebRtc { .. } | Self::Mjpeg { .. } => None,
        }
    }

    #[must_use]
    pub fn url(&self) -> &str {
        match self {
            Self::Rtsp { url } | Self::Hls { url } | Self::Mjpeg { url } => url.as_str(),
            Self::WebRtc { signaling_url } => signaling_url.as_str(),
        }
    }
}

/// Canonical provisioned stream descriptor for a camera lens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct StreamEndpoint {
    pub source: StreamSource,
    #[serde(default = "default_lens_main")]
    pub lens_id: String,
    #[serde(default)]
    pub codec_video: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codec_audio: Option<String>,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub fps: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct DetectedObjectBox {
    pub object_type: String,
    /// Normalized horizontal center in `[0.0, 1.0]` (left -> right)
    pub u: f32,
    /// Normalized bottom edge in `[0.0, 1.0]` (top -> bottom, i.e., feet / tires on ground)
    pub v_bottom: f32,
    /// Normalized width in `[0.0, 1.0]`
    pub w: f32,
    /// Normalized height in `[0.0, 1.0]`
    pub h: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CameraTimelineEvent {
    pub id: String,
    pub event_type: String,
    pub start_ms: i64,
    pub end_ms: Option<i64>,
    pub score: Option<u32>,
    pub smart_detect_types: Vec<String>,
    pub has_thumbnail: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub detected_boxes: Vec<DetectedObjectBox>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CameraClipExport {
    pub data: Vec<u8>,
    pub content_type: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_source_accessors_and_endpoint_defaults() {
        let rtsp = StreamSource::Rtsp {
            url: "rtsps://192.168.1.2:7441/abc".to_string(),
        };
        assert_eq!(rtsp.rtsp_url(), Some("rtsps://192.168.1.2:7441/abc"));
        assert_eq!(rtsp.url(), "rtsps://192.168.1.2:7441/abc");

        let hls = StreamSource::Hls {
            url: "https://example.local/stream.m3u8".to_string(),
        };
        assert_eq!(hls.rtsp_url(), None);
        assert_eq!(hls.url(), "https://example.local/stream.m3u8");

        let json = r#"{"source":{"transport":"rtsp","url":"rtsp://cam/1"},"codec_video":"h264"}"#;
        let Ok(ep) = serde_json::from_str::<StreamEndpoint>(json) else {
            panic!("deserialize StreamEndpoint failed");
        };
        assert_eq!(ep.lens_id, "main");
        assert_eq!(ep.source.rtsp_url(), Some("rtsp://cam/1"));
    }
}
