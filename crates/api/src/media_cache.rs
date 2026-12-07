use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use sentinel_core::ResourceId;

pub(crate) struct ClipCacheEntry {
    cell: Arc<tokio::sync::OnceCell<Result<axum::body::Bytes, String>>>,
    touched: Instant,
}

/// In-memory single-flight LRU/TTL cache for exported camera MP4 clips.
/// Prevents Safari/Chrome `<video>` Range probes (`bytes=0-1`, `bytes=0-65535`, seeks)
/// from re-exporting the entire MP4 from UniFi Protect on every HTTP Range request.
#[derive(Default)]
pub(crate) struct ClipCache {
    entries: tokio::sync::Mutex<HashMap<(ResourceId, i64, i64), ClipCacheEntry>>,
}

impl ClipCache {
    const TTL: Duration = Duration::from_secs(600);
    const MAX_ENTRIES: usize = 24;

    /// Returns a cached MP4 clip covering `ts_ms` (along with its `start_ms`), if already decoded in RAM.
    pub(crate) async fn find_covering(
        &self,
        id: ResourceId,
        ts_ms: i64,
    ) -> Option<(i64, axum::body::Bytes)> {
        let map = self.entries.lock().await;
        let now = Instant::now();
        for ((res_id, start, end), entry) in map.iter() {
            if *res_id == id
                && ts_ms >= *start
                && ts_ms <= *end
                && now.saturating_duration_since(entry.touched) < Self::TTL
                && let Some(Ok(bytes)) = entry.cell.get()
                && !bytes.is_empty()
            {
                return Some((*start, bytes.clone()));
            }
        }
        None
    }

    pub(crate) async fn get_or_fetch<F, Fut>(
        &self,
        key: (ResourceId, i64, i64),
        fetch: F,
    ) -> Result<axum::body::Bytes, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let cell = {
            let mut map = self.entries.lock().await;
            let now = Instant::now();
            map.retain(|_, v| now.saturating_duration_since(v.touched) < Self::TTL);
            if let Some(existing) = map.get_mut(&key) {
                existing.touched = now;
                existing.cell.clone()
            } else {
                while map.len() >= Self::MAX_ENTRIES {
                    if let Some(oldest_key) =
                        map.iter().min_by_key(|(_, v)| v.touched).map(|(k, _)| *k)
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    key,
                    ClipCacheEntry {
                        cell: cell.clone(),
                        touched: now,
                    },
                );
                cell
            }
        };

        let result = cell
            .get_or_init(|| async move { fetch().await.map(axum::body::Bytes::from) })
            .await
            .clone();

        // Don't permanently cache transient upstream errors
        if result.is_err() {
            let mut map = self.entries.lock().await;
            if let Some(cur) = map.get(&key)
                && Arc::ptr_eq(&cur.cell, &cell)
            {
                map.remove(&key);
            }
        }
        result
    }
}

/// In-memory single-flight LRU/TTL cache for extracted historical timeline JPEG frames.
/// Keyed by `(resource_id, quantized_ts_ms)` so scrubbing back and forth across timelines
/// hits RAM in milliseconds without repeatedly asking UniFi Protect to export segments.
#[derive(Default)]
pub(crate) struct SnapshotFrameCache {
    entries: tokio::sync::Mutex<HashMap<(ResourceId, i64), ClipCacheEntry>>,
}

impl SnapshotFrameCache {
    const TTL: Duration = Duration::from_secs(600);
    const MAX_ENTRIES: usize = 160;

    pub(crate) async fn get_or_fetch<F, Fut>(
        &self,
        key: (ResourceId, i64),
        fetch: F,
    ) -> Result<axum::body::Bytes, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let cell = {
            let mut map = self.entries.lock().await;
            let now = Instant::now();
            map.retain(|_, v| now.saturating_duration_since(v.touched) < Self::TTL);
            if let Some(existing) = map.get_mut(&key) {
                existing.touched = now;
                existing.cell.clone()
            } else {
                while map.len() >= Self::MAX_ENTRIES {
                    if let Some(oldest_key) =
                        map.iter().min_by_key(|(_, v)| v.touched).map(|(k, _)| *k)
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    key,
                    ClipCacheEntry {
                        cell: cell.clone(),
                        touched: now,
                    },
                );
                cell
            }
        };

        let result = cell
            .get_or_init(|| async move { fetch().await.map(axum::body::Bytes::from) })
            .await
            .clone();

        if result.is_err() {
            let mut map = self.entries.lock().await;
            if let Some(cur) = map.get(&key)
                && Arc::ptr_eq(&cur.cell, &cell)
            {
                map.remove(&key);
            }
        }
        result
    }
}

pub(crate) struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(crate) async fn run_ffmpeg_jpeg_extract(
    path: &std::path::Path,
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

pub(crate) async fn extract_jpeg_frame_from_mp4(
    mp4: &[u8],
    seek_secs: f64,
) -> Result<Vec<u8>, String> {
    if mp4.is_empty() {
        return Err("empty_clip".into());
    }
    let tmp_path = std::env::temp_dir().join(format!("sentinel-snap-{}.mp4", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp_path, mp4)
        .await
        .map_err(|e| format!("temp write failed: {e}"))?;
    let _guard = TempFileGuard(tmp_path.clone());

    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, Some(seek_secs)).await {
        return Ok(jpeg);
    }
    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, None).await {
        return Ok(jpeg);
    }
    Err("ffmpeg_frame_extract_failed".into())
}
