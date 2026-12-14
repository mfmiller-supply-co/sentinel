use std::path::{Path, PathBuf};
use std::time::Duration;

use sentinel_integrations::{IntegrationError, IntegrationResult};

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Returns `true` when `bytes` begins with a recognized JPEG or PNG image signature.
#[must_use]
pub fn is_valid_image(bytes: &[u8]) -> bool {
    let is_jpeg = bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8;
    let is_png = bytes.len() >= 8 && &bytes[0..4] == b"\x89PNG";
    is_jpeg || is_png
}

pub(crate) async fn run_ffmpeg_jpeg_extract(
    path: &Path,
    seek_secs: Option<f64>,
) -> Option<Vec<u8>> {
    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(s) = seek_secs
        && s > 0.05
    {
        cmd.args(["-ss", &format!("{s:.2}")]);
    }
    cmd.arg("-i")
        .arg(path)
        .args([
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
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(6), cmd.output())
        .await
        .ok()?
        .ok()?;
    if output.status.success()
        && output.stdout.len() > 2
        && output.stdout[0] == 0xFF
        && output.stdout[1] == 0xD8
    {
        Some(output.stdout)
    } else {
        None
    }
}

/// Extracts a single JPEG frame from an MP4 clip buffer at `seek_secs` using `ffmpeg`.
pub async fn extract_jpeg_frame_from_mp4(mp4: &[u8], seek_secs: f64) -> IntegrationResult<Vec<u8>> {
    if mp4.is_empty() {
        return Err(IntegrationError::Upstream("empty MP4 clip".into()));
    }
    let tmp_path = std::env::temp_dir().join(format!("sentinel-snap-{}.mp4", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp_path, mp4)
        .await
        .map_err(|e| IntegrationError::Upstream(format!("temp MP4 write failed: {e}")))?;
    let _guard = TempFileGuard(tmp_path.clone());

    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, Some(seek_secs)).await {
        return Ok(jpeg);
    }
    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, None).await {
        return Ok(jpeg);
    }
    Err(IntegrationError::Upstream(
        "ffmpeg frame extraction from MP4 clip failed".into(),
    ))
}
