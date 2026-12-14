use std::collections::HashMap;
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
/// Keyed by `(resource_id, lens_id, quantized_ts_ms)` so scrubbing back and forth across timelines
/// hits RAM in milliseconds without repeatedly asking the media provider to export segments.
#[derive(Default)]
pub(crate) struct SnapshotFrameCache {
    entries: tokio::sync::Mutex<HashMap<(ResourceId, String, i64), ClipCacheEntry>>,
}

impl SnapshotFrameCache {
    const TTL: Duration = Duration::from_secs(600);
    const MAX_ENTRIES: usize = 160;

    pub(crate) async fn get_or_fetch<F, Fut>(
        &self,
        key: (ResourceId, String, i64),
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
                    if let Some(oldest_key) = map
                        .iter()
                        .min_by_key(|(_, v)| v.touched)
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    key.clone(),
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
