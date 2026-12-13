use std::sync::Arc;

use axum::Json;
use axum::extract::{Extension, Path, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::CameraTimelineEvent;
use sentinel_core::{CapabilityKind, CorrelationId, Resource, ResourceId, ResourceKind};

use crate::camera_hub::CameraStreamHub;
use crate::media_cache::{ClipCache, SnapshotFrameCache, extract_jpeg_frame_from_mp4};
use crate::{ApiError, ApiState, authenticate};

#[utoipa::path(get, path = "/api/v1/resources", responses((status = 200, body = Vec<Resource>)))]
pub(crate) async fn list_resources(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Resource>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_resources(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(get, path = "/api/v1/resources/{id}", params(("id" = ResourceId, Path)), responses((status = 200, body = Resource)))]
pub(crate) async fn get_resource(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let item = state
        .app
        .get_resource(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(item))
}

#[derive(Debug, Clone, Deserialize, Default)]
pub(crate) struct CameraLensQuery {
    #[serde(default)]
    lens: Option<String>,
}

impl CameraLensQuery {
    fn is_package(&self) -> bool {
        self.lens
            .as_deref()
            .is_some_and(|l| l.eq_ignore_ascii_case("package"))
    }
}

pub(crate) async fn get_resource_snapshot(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<CameraLensQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let jpeg = state
        .app
        .fetch_resource_snapshot_lens(&actor, id, q.is_package())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, no-store, max-age=0"),
        ],
        jpeg,
    )
        .into_response())
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct TimelineRangeQuery {
    start: i64,
    end: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SnapshotAtQuery {
    ts: i64,
}

pub(crate) async fn get_resource_timeline(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<TimelineRangeQuery>,
) -> Result<Json<Vec<CameraTimelineEvent>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let events = state
        .app
        .list_camera_timeline(&actor, id, q.start, q.end)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(events))
}

pub(crate) async fn get_resource_snapshot_at(
    State(state): State<ApiState>,
    Extension(clip_cache): Extension<Arc<ClipCache>>,
    Extension(snapshot_cache): Extension<Arc<SnapshotFrameCache>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<SnapshotAtQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let now_ms = Utc::now().timestamp_millis();

    // Near-live timestamps (within 8s of now) or sandbox demo mode use the fast live snapshot endpoint.
    if state.demo_mode || q.ts >= now_ms - 8_000 {
        let jpeg = state
            .app
            .fetch_resource_snapshot(&actor, id)
            .await
            .map_err(|e| ApiError::from_domain(e, corr))?;
        return Ok((
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "private, max-age=2"),
            ],
            jpeg,
        )
            .into_response());
    }

    // UniFi Protect's `/cameras/{id}/snapshot?ts=...` ignores historical timestamps and returns
    // the live image. Extract a true historical frame from recorded footage (reusing cached MP4s
    // when available) and cache the decoded JPEG in 2-second buckets for instant scrubbing.
    let bucket_ts = (q.ts / 2_000) * 2_000;
    let app = state.app.clone();
    let clip_cache_c = clip_cache.clone();
    let actor_c = actor.clone();
    let jpeg = snapshot_cache
        .get_or_fetch((id, bucket_ts), || async move {
            if let Some((clip_start, mp4)) = clip_cache_c.find_covering(id, bucket_ts).await {
                let offset_secs = ((bucket_ts - clip_start).max(0) as f64) / 1000.0;
                if let Ok(frame) = extract_jpeg_frame_from_mp4(&mp4, offset_secs).await {
                    return Ok(frame);
                }
            }
            let slice_start = bucket_ts - 1_500;
            let slice_end = (bucket_ts + 2_500).min(Utc::now().timestamp_millis() - 500);
            let mp4 = app
                .export_camera_clip(&actor_c, id, slice_start, slice_end)
                .await
                .map_err(|e| format!("no_recording:{e}"))?;
            extract_jpeg_frame_from_mp4(&mp4, 1.5).await
        })
        .await
        .map_err(|msg| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "no_recording_at_timestamp",
                format!("No recorded frame available at requested timestamp ({msg})"),
                corr,
            )
        })?;

    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=300"),
        ],
        jpeg,
    )
        .into_response())
}

pub(crate) async fn get_resource_event_thumbnail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path((id, event_id)): Path<(ResourceId, String)>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let jpeg = state
        .app
        .fetch_camera_event_thumbnail(&actor, id, &event_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=600"),
        ],
        jpeg,
    )
        .into_response())
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct PushImageQuery {
    exp: i64,
    sig: String,
    #[serde(default)]
    event_id: Option<String>,
}

pub(crate) async fn get_pwa_push_image(
    State(state): State<ApiState>,
    Path(id): Path<ResourceId>,
    Query(q): Query<PushImageQuery>,
) -> Result<Response, ApiError> {
    let corr = CorrelationId::new().to_string();
    let jpeg = state
        .app
        .fetch_signed_push_image(id, q.event_id.as_deref(), q.exp, &q.sig)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=300"),
        ],
        jpeg,
    )
        .into_response())
}

pub(crate) async fn get_resource_clip(
    State(state): State<ApiState>,
    Extension(clip_cache): Extension<Arc<ClipCache>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<TimelineRangeQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let app = state.app.clone();
    let start_ms = q.start;
    let end_ms = q.end;
    let mp4 = clip_cache
        .get_or_fetch((id, start_ms, end_ms), || async move {
            app.export_camera_clip(&actor, id, start_ms, end_ms)
                .await
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|msg| ApiError::new(StatusCode::BAD_GATEWAY, "clip_export_failed", msg, corr))?;
    let total = mp4.len();
    if total == 0 {
        return Ok((StatusCode::NO_CONTENT, Vec::<u8>::new()).into_response());
    }

    if let Some(range_str) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some(spec) = range_str.strip_prefix("bytes=")
        && let Some((start_s, end_s)) = spec.split_once('-')
    {
        let start = start_s.trim().parse::<usize>().unwrap_or(0);
        let end = end_s
            .trim()
            .parse::<usize>()
            .unwrap_or(total.saturating_sub(1))
            .min(total.saturating_sub(1));
        if start < total && start <= end {
            let slice = mp4.slice(start..=end);
            let slice_len = slice.len();
            let mut resp = (StatusCode::PARTIAL_CONTENT, slice).into_response();
            let h = resp.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
            h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            if let Ok(cl) = HeaderValue::from_str(&slice_len.to_string()) {
                h.insert(header::CONTENT_LENGTH, cl);
            }
            if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
                h.insert(header::CONTENT_RANGE, cr);
            }
            h.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            return Ok(resp);
        }
    }

    let mut resp = (StatusCode::OK, mp4).into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(cl) = HeaderValue::from_str(&total.to_string()) {
        h.insert(header::CONTENT_LENGTH, cl);
    }
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=300"),
    );
    Ok(resp)
}

#[derive(Debug, Clone, Deserialize, Default)]
pub(crate) struct WarmCamerasRequest {
    #[serde(default)]
    resource_ids: Vec<ResourceId>,
}

pub(crate) async fn ws_resource_live(
    State(state): State<ApiState>,
    Extension(hub): Extension<Arc<CameraStreamHub>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<CameraLensQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let package_lens = q.is_package();
    let rtsp_url = if hub.has_live_channel(id, package_lens).await {
        None
    } else {
        Some(
            state
                .app
                .resolve_resource_stream_url_lens(&actor, id, package_lens)
                .await
                .map_err(|e| ApiError::from_domain(e, corr))?,
        )
    };

    Ok(ws.on_upgrade(move |socket| async move {
        hub.serve_websocket(id, package_lens, rtsp_url, socket)
            .await;
    }))
}

pub(crate) async fn post_cameras_warm(
    State(state): State<ApiState>,
    Extension(hub): Extension<Arc<CameraStreamHub>>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<WarmCamerasRequest>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let requested = body.map(|Json(req)| req.resource_ids).unwrap_or_default();

    let target_ids: Vec<ResourceId> = if requested.is_empty() {
        let resources = state
            .app
            .list_resources(&actor)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        resources
            .into_iter()
            .filter(|r| {
                let is_camera = r.kind == ResourceKind::Camera
                    || r.kind == ResourceKind::Doorbell
                    || r.capabilities
                        .iter()
                        .any(|c| c.kind == CapabilityKind::Streamable);
                let is_battery = r
                    .metadata
                    .get("is_battery")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                is_camera && !is_battery
            })
            .take(12)
            .map(|r| r.id)
            .collect()
    } else {
        requested.into_iter().take(12).collect()
    };

    let warming = target_ids.len();
    for id in target_ids {
        let app = state.app.clone();
        let actor = actor.clone();
        let hub = hub.clone();
        tokio::spawn(async move {
            if let Ok(rtsp_url) = app.resolve_resource_stream_url(&actor, id).await {
                hub.warm(id, rtsp_url).await;
            }
        });
    }

    Ok(Json(json!({ "warming": warming })))
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct StreamQualityQuery {
    quality: Option<String>,
    #[serde(default)]
    lens: Option<String>,
}

pub(crate) async fn get_resource_stream(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<StreamQualityQuery>,
) -> Result<Response, ApiError> {
    use tokio::io::AsyncReadExt;

    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let package_lens = q
        .lens
        .as_deref()
        .is_some_and(|l| l.eq_ignore_ascii_case("package"));
    let rtsp_url = state
        .app
        .resolve_resource_stream_url_lens(&actor, id, package_lens)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;

    // Tune resolution, FPS, and JPEG quantizer for fast, smooth mobile Wi-Fi playback
    // (cuts bandwidth ~10x from 37 Mbps down to ~3 Mbps while keeping crisp clarity)
    let (scale_vf, fps, qv) = match q.quality.as_deref() {
        Some("hd") => ("scale=min(1280\\,iw):-2", "18", "6"),
        _ => ("scale=min(960\\,iw):-2", "15", "8"),
    };

    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-timeout",
        "10000000",
        "-fflags",
        "nobuffer+discardcorrupt",
        "-flags",
        "low_delay",
        "-rtsp_transport",
        "tcp",
        "-i",
        &rtsp_url,
        "-an",
        "-vf",
        scale_vf,
    ]);
    if !package_lens {
        cmd.args(["-r", fps]);
    }
    let mut child = cmd
        .args(["-q:v", qv, "-f", "mpjpeg", "-boundary_tag", "frame", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            ApiError::from_domain(
                sentinel_core::DomainError::Internal(format!("ffmpeg stream failed: {e}")),
                corr.clone(),
            )
        })?;

    let mut stdout = child.stdout.take().ok_or_else(|| {
        ApiError::from_domain(
            sentinel_core::DomainError::Internal("ffmpeg stdout unavailable".into()),
            corr,
        )
    })?;

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let _guard = child;
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx
                        .send(Ok(axum::body::Bytes::copy_from_slice(&buf[..n])))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    Ok((
        [
            (
                header::CONTENT_TYPE,
                "multipart/x-mixed-replace; boundary=frame",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        axum::body::Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)),
    )
        .into_response())
}
