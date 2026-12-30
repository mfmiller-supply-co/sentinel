//! Local visual recognition & self-improving memory engine for household people, pets,
//! wildlife, and regulars.
//!
//! - Extracts subject crops from Protect event thumbnails/snapshots using Protect's `detected_boxes`
//! - Auto-classifies `day` vs `night_ir` lighting from crop chroma divergence
//! - Computes L2-normalized embeddings via the lean local `sentinel-vision` ONNX sidecar
//!   (`http://127.0.0.1:5582`, ~90–140 MB RAM on AVX2 CPU) with automatic zero-config fallback
//!   to a built-in pure-Rust 192-dim spatial color/gradient descriptor (`builtin-spatial-v1`)
//! - Supports 1-tap tagging, confirmation, hard-negative correction, re-indexing on model upgrade,
//!   and per-subject smart push alert filtering (`always` / `normal` / `quiet` / `mute`).

use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64_STD;
use chrono::{Timelike, Utc};
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tracing::{debug, warn};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, DetectedObjectBox, DomainError, DomainEvent, DomainResult, PermissionScope,
    ResourceId,
};
use sentinel_storage::{
    NewVisionEventMatch, NewVisionSample, NewVisionSubject, VisionEventMatchRecord,
    VisionSampleRecord, VisionSubjectRecord,
};

use crate::AppService;

pub const DEFAULT_VISION_SIDECAR_URL: &str = "http://127.0.0.1:5582";
pub const BUILTIN_EMBEDDER_ID: &str = "builtin-spatial-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionSidecarHealth {
    pub ok: bool,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub embedder_id: String,
    #[serde(default)]
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionStatusResponse {
    pub onnx_sidecar_url: String,
    pub onnx_sidecar_ready: bool,
    pub onnx_models: Vec<String>,
    pub active_embedder: String,
    pub subject_count: usize,
    pub sample_count: usize,
    pub needs_reindex_count: usize,
    pub untagged_count: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct NormalizedCropBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionSubjectView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub household_member_id: Option<String>,
    pub notify_mode: String,
    pub notes: Option<String>,
    pub sample_count: usize,
    pub day_sample_count: usize,
    pub night_ir_sample_count: usize,
    pub negative_count: usize,
    pub preview_crops: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionSampleView {
    pub id: String,
    pub subject_id: String,
    pub resource_id: Option<String>,
    pub event_id: Option<String>,
    pub detection_kind: String,
    pub lighting: String,
    pub embedder_id: String,
    pub crop_b64: String,
    pub is_negative: bool,
    pub source: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionEventMatchView {
    pub id: String,
    pub event_id: String,
    pub box_index: i32,
    pub box_x: Option<f64>,
    pub box_y: Option<f64>,
    pub box_w: Option<f64>,
    pub box_h: Option<f64>,
    pub resource_id: String,
    pub camera_name: String,
    pub detection_kind: String,
    pub lighting: String,
    pub subject_id: Option<String>,
    pub subject_name: Option<String>,
    pub subject_kind: Option<String>,
    pub confidence: f64,
    pub status: String,
    pub crop_b64: Option<String>,
    pub embedder_id: String,
    pub event_ts_ms: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveVisionSubjectRequest {
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_subject_kind")]
    pub kind: String,
    pub household_member_id: Option<String>,
    #[serde(default = "default_notify_mode")]
    pub notify_mode: String,
    pub notes: Option<String>,
}

fn default_subject_kind() -> String {
    "person".into()
}

fn default_notify_mode() -> String {
    "normal".into()
}

#[derive(Debug, Clone, Deserialize)]
pub struct TagVisionEventRequest {
    pub resource_id: ResourceId,
    pub match_id: Option<String>,
    pub box_index: Option<i32>,
    pub crop_box: Option<NormalizedCropBox>,
    pub image_source: Option<String>,
    pub subject_id: Option<String>,
    pub create_subject_name: Option<String>,
    pub create_subject_kind: Option<String>,
    pub negative_subject_id: Option<String>,
    #[serde(default)]
    pub ignore: bool,
    pub detection_kind: Option<String>,
    pub start_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionReindexReport {
    pub embedder_id: String,
    pub total_samples: usize,
    pub reindexed: usize,
    pub failed: usize,
}

#[derive(Debug, Clone)]
pub struct VisionRecognitionOutcome {
    pub event_id: String,
    pub subject_id: Option<String>,
    pub subject_name: Option<String>,
    pub subject_kind: Option<String>,
    pub notify_mode: Option<String>,
    pub confidence: f64,
    pub status: String,
    pub lighting: String,
}

#[derive(Debug, Clone)]
pub struct PreparedCrop {
    pub image: DynamicImage,
    pub jpeg_bytes: Vec<u8>,
    pub crop_b64: String,
    pub lighting: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MatchDecision {
    pub subject_id: Option<String>,
    pub subject_name: Option<String>,
    pub subject_kind: Option<String>,
    pub notify_mode: Option<String>,
    pub confidence: f64,
    pub status: String,
}

#[must_use]
pub fn vision_sidecar_url() -> String {
    std::env::var("SENTINEL_VISION_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_VISION_SIDECAR_URL.to_string())
}

#[must_use]
pub fn normalize_subject_kind(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pet" | "animal" | "dog" | "cat" => "pet".into(),
        "wildlife" => "wildlife".into(),
        "regular" | "delivery" | "guest" => "regular".into(),
        _ => "person".into(),
    }
}

#[must_use]
pub fn normalize_notify_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "always" => "always".into(),
        "quiet" | "quiet_day" => "quiet".into(),
        "mute" | "muted" | "off" => "mute".into(),
        _ => "normal".into(),
    }
}

#[must_use]
pub fn normalize_detection_kind(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "animal" | "pet" => "animal".into(),
        "face" => "face".into(),
        _ => "person".into(),
    }
}

fn detection_kinds_compatible(sample_kind: &str, query_kind: &str) -> bool {
    let s = normalize_detection_kind(sample_kind);
    let q = normalize_detection_kind(query_kind);
    if s == q {
        return true;
    }
    matches!(
        (s.as_str(), q.as_str()),
        ("person", "face") | ("face", "person")
    )
}

#[must_use]
pub fn pack_embedding(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[must_use]
pub fn unpack_embedding(bytes: &[u8]) -> Vec<f32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&c| f32::from_le_bytes(c))
        .collect()
}

pub fn l2_normalize(vec: &mut [f32]) {
    let norm_sq: f64 = vec.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    if norm_sq > 1e-12 {
        let inv = (1.0 / norm_sq.sqrt()) as f32;
        for v in vec.iter_mut() {
            *v *= inv;
        }
    }
}

#[must_use]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = f64::from(x);
        let yf = f64::from(y);
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    if na <= 1e-12 || nb <= 1e-12 {
        return 0.0;
    }
    (dot / (na.sqrt() * nb.sqrt())).clamp(-1.0, 1.0)
}

/// Classifies an image crop as `"night_ir"` (monochrome IR) vs `"day"` (color) from RGB channel divergence.
#[must_use]
pub fn classify_crop_lighting(img: &DynamicImage) -> String {
    let small = img.resize_exact(32, 32, FilterType::Triangle).to_rgb8();
    let mut diff_sum = 0.0f64;
    let mut count = 0u64;
    for px in small.pixels() {
        let [r, g, b] = px.0;
        let d = (i32::from(r) - i32::from(g)).abs()
            + (i32::from(g) - i32::from(b)).abs()
            + (i32::from(r) - i32::from(b)).abs();
        diff_sum += f64::from(d) / 3.0;
        count += 1;
    }
    let mean_chroma = if count > 0 {
        diff_sum / count as f64
    } else {
        0.0
    };
    if mean_chroma < 8.5 {
        "night_ir".into()
    } else {
        "day".into()
    }
}

fn crop_box_iou(a: &NormalizedCropBox, b: &NormalizedCropBox) -> f64 {
    let x0 = a.x.max(b.x);
    let y0 = a.y.max(b.y);
    let x1 = (a.x + a.w).min(b.x + b.w);
    let y1 = (a.y + a.h).min(b.y + b.h);
    let inter = (x1 - x0).max(0.0) * (y1 - y0).max(0.0);
    if inter <= 0.0 {
        return 0.0;
    }
    let area_a = (a.w * a.h).max(1e-6);
    let area_b = (b.w * b.h).max(1e-6);
    inter / (area_a + area_b - inter).max(1e-6)
}

/// Converts Protect `detected_boxes` into up to 6 deduplicated `(detection_kind, NormalizedCropBox)`
/// entries covering every `person`, `face`, and `animal` in the frame.
#[must_use]
pub fn extract_subject_boxes(
    detected_boxes: &[DetectedObjectBox],
) -> Vec<(String, NormalizedCropBox)> {
    let mut candidates: Vec<(String, NormalizedCropBox, f64)> = detected_boxes
        .iter()
        .filter_map(|b| {
            let raw_t = b.object_type.trim().to_ascii_lowercase();
            let norm = match raw_t.as_str() {
                "person" => "person",
                "face" => "face",
                "animal" | "pet" => "animal",
                _ => return None,
            };
            let bw = f64::from(b.w).clamp(0.04, 1.0);
            let bh = f64::from(b.h).clamp(0.04, 1.0);
            let pad_x = bw * 0.08;
            let pad_y = bh * 0.08;
            let left = (f64::from(b.u) - bw * 0.5 - pad_x).clamp(0.0, 0.96);
            let top = (f64::from(b.v_bottom) - bh - pad_y).clamp(0.0, 0.96);
            let right = (f64::from(b.u) + bw * 0.5 + pad_x).clamp(left + 0.04, 1.0);
            let bottom = (f64::from(b.v_bottom) + pad_y).clamp(top + 0.04, 1.0);
            let score = f64::from(b.confidence.unwrap_or(50)) + (bw * bh) * 10.0;
            Some((
                norm.to_string(),
                NormalizedCropBox {
                    x: left,
                    y: top,
                    w: (right - left).clamp(0.04, 1.0),
                    h: (bottom - top).clamp(0.04, 1.0),
                },
                score,
            ))
        })
        .collect();

    candidates.sort_by(|a, b| b.2.total_cmp(&a.2));

    let mut kept: Vec<(String, NormalizedCropBox)> = Vec::new();
    for (kind, box_rect, _) in candidates {
        let dup = kept.iter().any(|(k, existing)| {
            detection_kinds_compatible(k, &kind) && crop_box_iou(existing, &box_rect) > 0.65
        });
        if !dup {
            kept.push((kind, box_rect));
            if kept.len() >= 6 {
                break;
            }
        }
    }
    kept
}

/// Crops an already-decoded image using an optional normalized `(x, y, w, h)` box (`0..1`),
/// generates a 160×160 JPEG preview, and classifies `day` vs `night_ir`.
pub fn crop_image_by_box(
    img: &DynamicImage,
    crop_box: Option<&NormalizedCropBox>,
) -> Result<PreparedCrop, String> {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image dimensions".into());
    }

    let cropped = if let Some(b) = crop_box {
        let bx = b.x.clamp(0.0, 0.95);
        let by = b.y.clamp(0.0, 0.95);
        let bw = b.w.clamp(0.04, 1.0 - bx);
        let bh = b.h.clamp(0.04, 1.0 - by);
        let x0 = (bx * f64::from(w)).floor() as u32;
        let y0 = (by * f64::from(h)).floor() as u32;
        let x1 = ((bx + bw).clamp(0.04, 1.0) * f64::from(w)).ceil() as u32;
        let y1 = ((by + bh).clamp(0.04, 1.0) * f64::from(h)).ceil() as u32;
        let cw = x1.saturating_sub(x0).max(16).min(w.saturating_sub(x0));
        let ch = y1.saturating_sub(y0).max(16).min(h.saturating_sub(y0));
        if cw >= 16 && ch >= 16 {
            img.crop_imm(x0, y0, cw, ch)
        } else {
            img.clone()
        }
    } else {
        img.clone()
    };

    let lighting = classify_crop_lighting(&cropped);
    let thumb = cropped.resize_exact(160, 160, FilterType::Triangle);
    let mut out_buf = Cursor::new(Vec::new());
    thumb
        .write_to(&mut out_buf, ImageFormat::Jpeg)
        .map_err(|e| format!("encode crop jpeg: {e}"))?;
    let out_bytes = out_buf.into_inner();
    let crop_b64 = format!("data:image/jpeg;base64,{}", B64_STD.encode(&out_bytes));
    Ok(PreparedCrop {
        image: thumb,
        jpeg_bytes: out_bytes,
        crop_b64,
        lighting,
    })
}

/// Decodes raw JPEG bytes, crops tightly around the best matching Protect bounding box (if present),
/// generates a compact 160×160 JPEG preview, and classifies `day` vs `night_ir`.
pub fn prepare_subject_crop(
    jpeg_bytes: &[u8],
    detected_boxes: &[DetectedObjectBox],
    target_kind: &str,
) -> Result<PreparedCrop, String> {
    let img = image::load_from_memory(jpeg_bytes).map_err(|e| format!("decode image: {e}"))?;
    let wanted = normalize_detection_kind(target_kind);
    let extracted = extract_subject_boxes(detected_boxes);
    let chosen = extracted
        .iter()
        .find(|(k, _)| detection_kinds_compatible(k, &wanted))
        .or_else(|| extracted.first())
        .map(|(_, b)| b);
    crop_image_by_box(&img, chosen)
}

/// Pure-Rust zero-dependency 192-dim spatial color + luminance + edge-orientation descriptor.
/// Runs in <3ms on CPU with 0 MB extra RAM as an always-available baseline before ONNX is installed.
#[must_use]
pub fn compute_builtin_embedding(img: &DynamicImage) -> Vec<f32> {
    let rgb = img.resize_exact(64, 64, FilterType::Triangle).to_rgb8();
    let mut luma = [0.0f32; 64 * 64];
    for y in 0..64usize {
        for x in 0..64usize {
            let [r, g, b] = rgb.get_pixel(x as u32, y as u32).0;
            luma[y * 64 + x] =
                (0.299 * f32::from(r) + 0.587 * f32::from(g) + 0.114 * f32::from(b)) / 255.0;
        }
    }

    let mut feat = Vec::with_capacity(192);
    // 4x4 grid (each cell 16x16)
    for gy in 0..4usize {
        for gx in 0..4usize {
            let mut sum_r = 0.0f32;
            let mut sum_g = 0.0f32;
            let mut sum_b = 0.0f32;
            let mut sum_l = 0.0f32;
            let mut sum_l2 = 0.0f32;
            let mut sum_sat = 0.0f32;
            let mut hog = [0.0f32; 6];
            let count = 256.0f32;

            for ly in 0..16usize {
                let y = gy * 16 + ly;
                for lx in 0..16usize {
                    let x = gx * 16 + lx;
                    let [r8, g8, b8] = rgb.get_pixel(x as u32, y as u32).0;
                    let rf = f32::from(r8) / 255.0;
                    let gf = f32::from(g8) / 255.0;
                    let bf = f32::from(b8) / 255.0;
                    let l = luma[y * 64 + x];
                    let mx = rf.max(gf).max(bf);
                    let mn = rf.min(gf).min(bf);
                    let sat = if mx > 1e-4 { (mx - mn) / mx } else { 0.0 };

                    sum_r += rf;
                    sum_g += gf;
                    sum_b += bf;
                    sum_l += l;
                    sum_l2 += l * l;
                    sum_sat += sat;

                    let xm = x.saturating_sub(1);
                    let xp = (x + 1).min(63);
                    let ym = y.saturating_sub(1);
                    let yp = (y + 1).min(63);
                    let dx = luma[y * 64 + xp] - luma[y * 64 + xm];
                    let dy = luma[yp * 64 + x] - luma[ym * 64 + x];
                    let mag = (dx * dx + dy * dy).sqrt();
                    let angle = dy.atan2(dx).rem_euclid(std::f32::consts::PI);
                    let bin = ((angle / std::f32::consts::PI) * 6.0).floor() as usize;
                    hog[bin.min(5)] += mag;
                }
            }

            let mean_l = sum_l / count;
            let var_l = (sum_l2 / count - mean_l * mean_l).max(0.0);
            feat.push(sum_r / count);
            feat.push(sum_g / count);
            feat.push(sum_b / count);
            feat.push(mean_l);
            feat.push(var_l.sqrt());
            feat.push(sum_sat / count);
            for h in hog {
                feat.push((h / count) * 2.5);
            }
        }
    }

    l2_normalize(&mut feat);
    feat
}

/// Matches a query embedding against all stored positive & hard-negative samples for the same embedder.
#[must_use]
pub fn match_embedding_against_samples(
    query: &[f32],
    embedder_id: &str,
    detection_kind: &str,
    lighting: &str,
    subjects: &[VisionSubjectRecord],
    samples: &[VisionSampleRecord],
    active_member_ids: &HashSet<String>,
) -> MatchDecision {
    let subject_map: HashMap<&str, &VisionSubjectRecord> =
        subjects.iter().map(|s| (s.id.as_str(), s)).collect();

    let mut pos_by_subject: HashMap<&str, Vec<(f64, Vec<f32>)>> = HashMap::new();
    let mut neg_by_subject: HashMap<&str, Vec<f64>> = HashMap::new();

    for sample in samples {
        if sample.embedder_id != embedder_id {
            continue;
        }
        if !detection_kinds_compatible(&sample.detection_kind, detection_kind) {
            continue;
        }
        if !subject_map.contains_key(sample.subject_id.as_str()) {
            continue;
        }
        let emb = unpack_embedding(&sample.embedding_blob);
        if emb.len() != query.len() {
            continue;
        }
        let raw_sim = cosine_similarity(query, &emb);
        let light_weight = if sample.lighting == lighting {
            1.0
        } else {
            0.88
        };
        let weighted_sim = raw_sim * light_weight;
        if sample.is_negative != 0 {
            neg_by_subject
                .entry(sample.subject_id.as_str())
                .or_default()
                .push(weighted_sim);
        } else {
            pos_by_subject
                .entry(sample.subject_id.as_str())
                .or_default()
                .push((weighted_sim, emb));
        }
    }

    let mut scored: Vec<(&VisionSubjectRecord, f64)> = Vec::new();
    for (sid, entries) in pos_by_subject {
        let Some(&subj) = subject_map.get(sid) else {
            continue;
        };
        if entries.is_empty() {
            continue;
        }
        let mut sims: Vec<f64> = entries.iter().map(|(s, _)| *s).collect();
        sims.sort_by(|a, b| b.total_cmp(a));
        let top_k = sims.len().min(3);
        let top_k_mean = sims[..top_k].iter().sum::<f64>() / top_k as f64;

        // Compute normalized subject centroid
        let mut centroid = vec![0.0f32; query.len()];
        for (_, emb) in &entries {
            for (c, &v) in centroid.iter_mut().zip(emb.iter()) {
                *c += v;
            }
        }
        l2_normalize(&mut centroid);
        let centroid_sim = cosine_similarity(query, &centroid);

        let mut score = 0.65 * top_k_mean + 0.35 * centroid_sim;

        // Hard-negative penalty if user previously rejected a very similar crop for this subject
        if let Some(negs) = neg_by_subject.get(sid)
            && let Some(&max_neg) = negs.iter().max_by(|a, b| a.total_cmp(b))
            && max_neg > 0.78
        {
            score -= (max_neg - 0.72) * 0.45;
        }

        // Small calibrated Wi-Fi presence context boost for known people currently on home LAN
        if detection_kinds_compatible(detection_kind, "person")
            && let Some(ref mid) = subj.household_member_id
            && active_member_ids.contains(mid)
            && score >= 0.58
        {
            score = (score + 0.04).min(0.99);
        }

        scored.push((subj, score.clamp(0.0, 1.0)));
    }

    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    let Some((best, best_score)) = scored.first().copied() else {
        return MatchDecision {
            subject_id: None,
            subject_name: None,
            subject_kind: None,
            notify_mode: None,
            confidence: 0.0,
            status: "unknown".into(),
        };
    };
    let runner_up = scored.get(1).map(|(_, s)| *s).unwrap_or(0.0);
    let margin = best_score - runner_up;

    let is_onnx = embedder_id.starts_with("onnx-");
    let (auto_thresh, suggest_thresh, min_margin) = if is_onnx {
        (0.76, 0.62, 0.04)
    } else {
        (0.88, 0.78, 0.03)
    };

    if best_score >= auto_thresh && (scored.len() == 1 || margin >= min_margin) {
        MatchDecision {
            subject_id: Some(best.id.clone()),
            subject_name: Some(best.name.clone()),
            subject_kind: Some(best.kind.clone()),
            notify_mode: Some(best.notify_mode.clone()),
            confidence: best_score,
            status: "auto_matched".into(),
        }
    } else if best_score >= suggest_thresh {
        MatchDecision {
            subject_id: Some(best.id.clone()),
            subject_name: Some(best.name.clone()),
            subject_kind: Some(best.kind.clone()),
            notify_mode: Some(best.notify_mode.clone()),
            confidence: best_score,
            status: "suggested".into(),
        }
    } else {
        MatchDecision {
            subject_id: None,
            subject_name: None,
            subject_kind: None,
            notify_mode: None,
            confidence: best_score,
            status: "unknown".into(),
        }
    }
}

/// Evaluates whether a recognized subject's `notify_mode` should suppress a push notification right now.
#[must_use]
pub fn should_suppress_push_for_notify_mode(notify_mode: &str, local_hour: u32) -> bool {
    match normalize_notify_mode(notify_mode).as_str() {
        "mute" => true,
        // "quiet" suppresses daytime notifications (07:00–21:59), still alerts overnight
        "quiet" => (7..22).contains(&local_hour),
        _ => false,
    }
}

/// Evaluates push suppression and force-alert policy across all recognized subjects in an event.
/// - Suppresses ONLY when every detected subject in the frame is auto-matched AND muted/quiet.
/// - Forces an alert when any auto-matched subject has `notify_mode == "always"`.
#[must_use]
pub fn evaluate_multi_subject_push_policy(
    outcomes: &[VisionRecognitionOutcome],
    local_hour: u32,
) -> (bool, bool) {
    if outcomes.is_empty() {
        return (false, false);
    }
    let force_alert = outcomes
        .iter()
        .any(|o| o.status == "auto_matched" && o.notify_mode.as_deref() == Some("always"));
    let all_suppressed = outcomes.iter().all(|o| {
        o.status == "auto_matched"
            && o.notify_mode
                .as_deref()
                .is_some_and(|m| should_suppress_push_for_notify_mode(m, local_hour))
    });
    (all_suppressed && !force_alert, force_alert)
}

/// Formats a clean push notification `(title, body)` for one or more recognized subjects in a clip.
#[must_use]
pub fn format_multi_subject_push_copy(
    outcomes: &[VisionRecognitionOutcome],
    camera_label: &str,
) -> Option<(String, String)> {
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut matched: Vec<(&str, f64)> = Vec::new();
    let mut unknown_count = 0usize;

    for o in outcomes {
        if o.status == "auto_matched"
            && let Some(ref name) = o.subject_name
        {
            let key = o
                .subject_id
                .clone()
                .unwrap_or_else(|| name.to_ascii_lowercase());
            if seen_ids.insert(key) {
                matched.push((name.as_str(), o.confidence));
            }
        } else {
            unknown_count += 1;
        }
    }

    if matched.is_empty() {
        return None;
    }

    let names: Vec<&str> = matched.iter().map(|(n, _)| *n).collect();
    let joined_title = match names.as_slice() {
        [only] => (*only).to_string(),
        [a, b] => format!("{a} & {b}"),
        many => {
            let head = &many[..many.len() - 1];
            let last = many[many.len() - 1];
            format!("{} & {last}", head.join(", "))
        }
    };

    if unknown_count > 0 {
        let suffix = if unknown_count == 1 {
            "+ 1 other".to_string()
        } else {
            format!("+ {unknown_count} others")
        };
        let title = format!("{joined_title} {suffix} · {camera_label}");
        let body = format!(
            "{joined_title} and {unknown_count} unrecognized {} spotted at {camera_label}. Tap to view clip.",
            if unknown_count == 1 {
                "subject"
            } else {
                "subjects"
            }
        );
        return Some((title, body));
    }

    if matched.len() == 1 {
        let (only, conf) = matched[0];
        let pct = (conf * 100.0).round() as u32;
        return Some((
            format!("{only} · {camera_label}"),
            format!("{only} spotted at {camera_label} ({pct}% match). Tap to view clip."),
        ));
    }

    Some((
        format!("{joined_title} · {camera_label}"),
        format!("{joined_title} spotted at {camera_label}. Tap to view clip."),
    ))
}

fn decode_data_url_jpeg(data_url: &str) -> Option<Vec<u8>> {
    let b64 = data_url
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(data_url);
    B64_STD.decode(b64.trim()).ok()
}

fn match_record_to_view(r: VisionEventMatchRecord) -> VisionEventMatchView {
    VisionEventMatchView {
        id: r.id,
        event_id: r.event_id,
        box_index: r.box_index,
        box_x: r.box_x,
        box_y: r.box_y,
        box_w: r.box_w,
        box_h: r.box_h,
        resource_id: r.resource_id,
        camera_name: r.camera_name,
        detection_kind: r.detection_kind,
        lighting: r.lighting,
        subject_id: r.subject_id,
        subject_name: r.subject_name,
        subject_kind: r.subject_kind,
        confidence: r.confidence,
        status: r.status,
        crop_b64: r.crop_b64,
        embedder_id: r.embedder_id,
        event_ts_ms: r.event_ts_ms,
        updated_at: r.updated_at,
    }
}

fn sample_record_to_view(r: VisionSampleRecord) -> VisionSampleView {
    VisionSampleView {
        id: r.id,
        subject_id: r.subject_id,
        resource_id: r.resource_id,
        event_id: r.event_id,
        detection_kind: r.detection_kind,
        lighting: r.lighting,
        embedder_id: r.embedder_id,
        crop_b64: r.crop_b64,
        is_negative: r.is_negative != 0,
        source: r.source,
        created_at: r.created_at,
    }
}

impl AppService {
    async fn fetch_vision_sidecar_health(&self) -> Option<VisionSidecarHealth> {
        let url = format!("{}/health", vision_sidecar_url());
        let resp = self
            .push_http
            .get(&url)
            .timeout(Duration::from_millis(900))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.json::<VisionSidecarHealth>().await.ok()
    }

    async fn embed_crop_best_effort(
        &self,
        crop: &PreparedCrop,
        detection_kind: &str,
    ) -> (String, Vec<f32>) {
        let url = format!("{}/embed", vision_sidecar_url());
        let req_body = json!({
            "image_base64": B64_STD.encode(&crop.jpeg_bytes),
            "kind": normalize_detection_kind(detection_kind),
        });
        if let Ok(resp) = self
            .push_http
            .post(&url)
            .timeout(Duration::from_millis(1400))
            .json(&req_body)
            .send()
            .await
            && resp.status().is_success()
            && let Ok(body) = resp.json::<Value>().await
            && let Some(arr) = body.get("embedding").and_then(Value::as_array)
            && !arr.is_empty()
        {
            let mut vec: Vec<f32> = arr
                .iter()
                .filter_map(|v| v.as_f64().map(|f| f as f32))
                .collect();
            if !vec.is_empty() {
                l2_normalize(&mut vec);
                let emb_id = body
                    .get("embedder_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("onnx-mobilenetv3-v1")
                    .to_string();
                return (emb_id, vec);
            }
        }
        (
            BUILTIN_EMBEDDER_ID.to_string(),
            compute_builtin_embedding(&crop.image),
        )
    }

    async fn active_home_member_ids(&self) -> HashSet<String> {
        let mut out = HashSet::new();
        let clients = self.runtime.list_lan_clients();
        if clients.is_empty() {
            return out;
        }
        let active_ips: HashSet<String> = clients
            .iter()
            .filter_map(|c| c.ip.as_deref())
            .map(|ip| ip.trim().to_string())
            .filter(|ip| !ip.is_empty())
            .collect();
        if active_ips.is_empty() {
            return out;
        }
        if let Ok(devices) = self.store.list_linked_devices(None).await {
            for dev in devices {
                if let Some(ref ip) = dev.last_ip
                    && active_ips.contains(ip.trim())
                {
                    out.insert(dev.user_id.to_string());
                }
            }
        }
        out
    }

    /// Runs local visual recognition for a live Protect `smart.detected` (`person`/`face`/`animal`) event.
    /// Crops and evaluates EVERY detected person/animal bounding box independently so multi-subject
    /// frames (e.g. a household member walking two dogs) produce separate crops, embeddings, and matches.
    pub async fn recognize_camera_event(
        &self,
        event: &DomainEvent,
        fallback_kind: &str,
    ) -> Vec<VisionRecognitionOutcome> {
        let Some(rid) = event.resource_id else {
            return Vec::new();
        };
        let norm_fallback = normalize_detection_kind(fallback_kind);
        let Some(event_id) = event
            .payload
            .get("event_id")
            .or_else(|| event.payload.pointer("/raw/event_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            return Vec::new();
        };

        // Event-gated ONNX backpressure: dedupe rapid motion bursts per camera (6s cooldown)
        // and cap concurrent ONNX sidecar embedding calls to 2 so camera storms never starve the host.
        static VISION_COOLDOWNS: std::sync::OnceLock<
            std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
        > = std::sync::OnceLock::new();
        static VISION_SEMAPHORE: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
            std::sync::OnceLock::new();

        {
            let map_lock = VISION_COOLDOWNS.get_or_init(|| {
                std::sync::Mutex::new(std::collections::HashMap::new())
            });
            if let Ok(mut map) = map_lock.lock() {
                let key = format!("{rid}:{norm_fallback}");
                let now_inst = std::time::Instant::now();
                if let Some(prev) = map.get(&key)
                    && now_inst.duration_since(*prev) < std::time::Duration::from_secs(6)
                {
                    debug!(
                        resource_id = %rid,
                        event_id = %event_id,
                        "Skipping bursty vision inference within 6s per-camera cooldown"
                    );
                    return Vec::new();
                }
                map.insert(key, now_inst);
            }
        }
        let sem = VISION_SEMAPHORE
            .get_or_init(|| std::sync::Arc::new(tokio::sync::Semaphore::new(2)));
        let Ok(_permit) = sem.try_acquire() else {
            debug!(
                resource_id = %rid,
                event_id = %event_id,
                "Dropping overflow vision frame (2 concurrent ONNX passes already active)"
            );
            return Vec::new();
        };

        let event_ts_ms = event
            .payload
            .get("start_ms")
            .and_then(Value::as_i64)
            .unwrap_or_else(|| event.timestamp.timestamp_millis());

        let raw_boxes: Vec<DetectedObjectBox> = event
            .payload
            .get("detected_boxes")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let extracted_boxes = extract_subject_boxes(&raw_boxes);

        let sys = ActorContext::system("vision-recognizer");
        // Protect's event thumbnail is the exact 16:9 detection keyframe aligned with
        // detected_boxes and returns in <50ms without triggering an MP4 export; fall back
        // to snapshot-at or live snapshot if unavailable.
        let jpeg_bytes = match self
            .fetch_camera_event_thumbnail(&sys, rid, &event_id)
            .await
        {
            Ok(b) if !b.is_empty() => b,
            _ => match self
                .fetch_resource_snapshot_at(&sys, rid, Some("main"), event_ts_ms)
                .await
            {
                Ok(b) if !b.is_empty() => b,
                _ => match self.fetch_resource_snapshot(&sys, rid, Some("main")).await {
                    Ok(b) if !b.is_empty() => b,
                    _ => return Vec::new(),
                },
            },
        };

        let img = match image::load_from_memory(&jpeg_bytes) {
            Ok(i) => i,
            Err(e) => {
                debug!(error = %e, "Failed to decode frame for vision event {event_id}");
                return Vec::new();
            }
        };

        let subjects = self.store.list_vision_subjects().await.unwrap_or_default();
        let samples = self
            .store
            .list_vision_samples(None)
            .await
            .unwrap_or_default();
        let active_members = self.active_home_member_ids().await;

        let camera_name = event
            .payload
            .get("resource_name")
            .or_else(|| event.payload.get("camera"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| "Camera".to_string());
        let now = Utc::now().to_rfc3339();

        let targets: Vec<(String, Option<NormalizedCropBox>)> = if extracted_boxes.is_empty() {
            vec![(norm_fallback, None)]
        } else {
            extracted_boxes
                .into_iter()
                .map(|(k, b)| (k, Some(b)))
                .collect()
        };

        let mut outcomes = Vec::with_capacity(targets.len());
        for (idx, (det_kind, box_opt)) in targets.into_iter().enumerate() {
            let crop = match crop_image_by_box(&img, box_opt.as_ref()) {
                Ok(c) => c,
                Err(e) => {
                    debug!(error = %e, "Failed to crop box #{idx} for event {event_id}");
                    continue;
                }
            };
            let (embedder_id, embedding) = self.embed_crop_best_effort(&crop, &det_kind).await;
            let decision = match_embedding_against_samples(
                &embedding,
                &embedder_id,
                &det_kind,
                &crop.lighting,
                &subjects,
                &samples,
                &active_members,
            );

            let box_index = idx as i32;
            let match_id = format!("{event_id}#{box_index}");
            let record = NewVisionEventMatch {
                id: match_id,
                event_id: event_id.clone(),
                box_index,
                box_x: box_opt.map(|b| b.x),
                box_y: box_opt.map(|b| b.y),
                box_w: box_opt.map(|b| b.w),
                box_h: box_opt.map(|b| b.h),
                resource_id: rid.to_string(),
                camera_name: camera_name.clone(),
                detection_kind: det_kind,
                lighting: crop.lighting.clone(),
                subject_id: decision.subject_id.clone(),
                subject_name: decision.subject_name.clone(),
                subject_kind: decision.subject_kind.clone(),
                confidence: decision.confidence,
                status: decision.status.clone(),
                crop_b64: Some(crop.crop_b64),
                embedder_id,
                embedding_blob: Some(pack_embedding(&embedding)),
                event_ts_ms,
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            if let Err(e) = self.store.upsert_vision_event_match(record).await {
                warn!(error = %e, "Failed to persist vision event match");
            }

            outcomes.push(VisionRecognitionOutcome {
                event_id: event_id.clone(),
                subject_id: decision.subject_id,
                subject_name: decision.subject_name,
                subject_kind: decision.subject_kind,
                notify_mode: decision.notify_mode,
                confidence: decision.confidence,
                status: decision.status,
                lighting: crop.lighting,
            });
        }

        outcomes
    }

    pub async fn get_vision_status(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<VisionStatusResponse> {
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let health = self.fetch_vision_sidecar_health().await;
        let onnx_ready = health.as_ref().is_some_and(|h| h.ok && h.ready);
        let active_embedder = health
            .as_ref()
            .filter(|h| h.ok && h.ready && !h.embedder_id.trim().is_empty())
            .map(|h| h.embedder_id.clone())
            .unwrap_or_else(|| BUILTIN_EMBEDDER_ID.to_string());
        let onnx_models = health.map(|h| h.models).unwrap_or_default();

        let subjects = self.store.list_vision_subjects().await.unwrap_or_default();
        let samples = self
            .store
            .list_vision_samples(None)
            .await
            .unwrap_or_default();
        let needs_reindex_count = samples
            .iter()
            .filter(|s| s.embedder_id != active_embedder)
            .count();
        let recent_unknown = self
            .store
            .list_vision_event_matches(None, None, Some("unknown".into()), 100)
            .await
            .unwrap_or_default();
        let recent_suggested = self
            .store
            .list_vision_event_matches(None, None, Some("suggested".into()), 100)
            .await
            .unwrap_or_default();

        Ok(VisionStatusResponse {
            onnx_sidecar_url: vision_sidecar_url(),
            onnx_sidecar_ready: onnx_ready,
            onnx_models,
            active_embedder,
            subject_count: subjects.len(),
            sample_count: samples.len(),
            needs_reindex_count,
            untagged_count: recent_unknown.len() + recent_suggested.len(),
        })
    }

    pub async fn list_vision_subjects(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<VisionSubjectView>> {
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let subjects = self
            .store
            .list_vision_subjects()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        let samples = self
            .store
            .list_vision_samples(None)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let mut by_subj: HashMap<String, Vec<&VisionSampleRecord>> = HashMap::new();
        for s in &samples {
            by_subj.entry(s.subject_id.clone()).or_default().push(s);
        }

        let views = subjects
            .into_iter()
            .map(|subj| {
                let list = by_subj.get(&subj.id).cloned().unwrap_or_default();
                let pos_count = list.iter().filter(|s| s.is_negative == 0).count();
                let day_count = list
                    .iter()
                    .filter(|s| s.is_negative == 0 && s.lighting != "night_ir")
                    .count();
                let night_ir_count = list
                    .iter()
                    .filter(|s| s.is_negative == 0 && s.lighting == "night_ir")
                    .count();
                let neg_count = list.iter().filter(|s| s.is_negative != 0).count();
                let preview_crops: Vec<String> = list
                    .iter()
                    .filter(|s| s.is_negative == 0 && !s.crop_b64.is_empty())
                    .take(4)
                    .map(|s| s.crop_b64.clone())
                    .collect();
                VisionSubjectView {
                    id: subj.id,
                    name: subj.name,
                    kind: subj.kind,
                    household_member_id: subj.household_member_id,
                    notify_mode: subj.notify_mode,
                    notes: subj.notes,
                    sample_count: pos_count,
                    day_sample_count: day_count,
                    night_ir_sample_count: night_ir_count,
                    negative_count: neg_count,
                    preview_crops,
                    created_at: subj.created_at,
                    updated_at: subj.updated_at,
                }
            })
            .collect();
        Ok(views)
    }

    pub async fn save_vision_subject(
        &self,
        actor: &ActorContext,
        req: SaveVisionSubjectRequest,
    ) -> DomainResult<VisionSubjectView> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        let clean_name = req.name.trim().to_string();
        if clean_name.is_empty() {
            return Err(DomainError::Validation("subject name is required".into()));
        }
        let now = Utc::now().to_rfc3339();
        let existing = if let Some(ref id) = req.id {
            self.store
                .get_vision_subject(id)
                .await
                .map_err(|e| DomainError::Internal(e.to_string()))?
        } else {
            None
        };
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let saved = self
            .store
            .upsert_vision_subject(NewVisionSubject {
                id: id.clone(),
                name: clean_name,
                kind: normalize_subject_kind(&req.kind),
                household_member_id: req.household_member_id.filter(|s| !s.trim().is_empty()),
                notify_mode: normalize_notify_mode(&req.notify_mode),
                notes: req.notes.filter(|s| !s.trim().is_empty()),
                created_at: existing
                    .map(|e| e.created_at)
                    .unwrap_or_else(|| now.clone()),
                updated_at: now,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let samples = self
            .store
            .list_vision_samples(Some(saved.id.clone()))
            .await
            .unwrap_or_default();
        Ok(VisionSubjectView {
            id: saved.id,
            name: saved.name,
            kind: saved.kind,
            household_member_id: saved.household_member_id,
            notify_mode: saved.notify_mode,
            notes: saved.notes,
            sample_count: samples.iter().filter(|s| s.is_negative == 0).count(),
            day_sample_count: samples
                .iter()
                .filter(|s| s.is_negative == 0 && s.lighting != "night_ir")
                .count(),
            night_ir_sample_count: samples
                .iter()
                .filter(|s| s.is_negative == 0 && s.lighting == "night_ir")
                .count(),
            negative_count: samples.iter().filter(|s| s.is_negative != 0).count(),
            preview_crops: samples
                .iter()
                .filter(|s| s.is_negative == 0)
                .take(4)
                .map(|s| s.crop_b64.clone())
                .collect(),
            created_at: saved.created_at,
            updated_at: saved.updated_at,
        })
    }

    pub async fn delete_vision_subject(&self, actor: &ActorContext, id: &str) -> DomainResult<()> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        self.store
            .delete_vision_subject(id)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    /// Seeds Vision Subjects from existing Sentinel Household Members (family, children, pets, guests)
    /// without duplicating any member already linked or matching by name.
    pub async fn sync_household_vision_subjects(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<VisionSubjectView>> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        let members = self.list_household_members(actor).await?;
        let existing = self
            .store
            .list_vision_subjects()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        let now = Utc::now().to_rfc3339();

        for m in members {
            let already = existing.iter().any(|s| {
                s.household_member_id.as_deref() == Some(m.id.as_str())
                    || s.name.eq_ignore_ascii_case(&m.name)
            });
            if already {
                continue;
            }
            let kind = if m.member_kind.eq_ignore_ascii_case("pet") {
                "pet"
            } else {
                "person"
            };
            let _ = self
                .store
                .upsert_vision_subject(NewVisionSubject {
                    id: Uuid::new_v4().to_string(),
                    name: m.name,
                    kind: kind.into(),
                    household_member_id: Some(m.id),
                    notify_mode: "normal".into(),
                    notes: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                })
                .await;
        }
        self.list_vision_subjects(actor).await
    }

    pub async fn list_vision_samples(
        &self,
        actor: &ActorContext,
        subject_id: Option<String>,
    ) -> DomainResult<Vec<VisionSampleView>> {
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let rows = self
            .store
            .list_vision_samples(subject_id)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(rows.into_iter().map(sample_record_to_view).collect())
    }

    pub async fn delete_vision_sample(
        &self,
        actor: &ActorContext,
        sample_id: &str,
    ) -> DomainResult<()> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        self.store
            .delete_vision_sample(sample_id)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn list_vision_event_matches(
        &self,
        actor: &ActorContext,
        event_ids: Option<Vec<String>>,
        subject_id: Option<String>,
        status: Option<String>,
        limit: i64,
    ) -> DomainResult<Vec<VisionEventMatchView>> {
        if !actor.has_scope(PermissionScope::Observe) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let rows = self
            .store
            .list_vision_event_matches(event_ids, subject_id, status, limit)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(rows.into_iter().map(match_record_to_view).collect())
    }

    pub async fn delete_vision_event_match(
        &self,
        actor: &ActorContext,
        match_id: &str,
    ) -> DomainResult<()> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        self.store
            .delete_vision_event_match(match_id)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    /// 1-tap tagging, confirmation, multi-subject crop-box tagging, or correction on any camera event clip.
    /// Supports tagging multiple people/pets in the same clip by passing `crop_box` or `match_id` / `box_index`.
    pub async fn tag_vision_event(
        &self,
        actor: &ActorContext,
        event_id: &str,
        req: TagVisionEventRequest,
    ) -> DomainResult<VisionEventMatchView> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        let clean_event_id = event_id.trim().to_string();
        if clean_event_id.is_empty() {
            return Err(DomainError::Validation("event_id is required".into()));
        }

        let event_matches = self
            .store
            .list_vision_event_matches_for_event(&clean_event_id)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let existing_match = if let Some(ref mid) = req.match_id {
            event_matches.iter().find(|m| m.id == *mid).cloned()
        } else if let Some(bidx) = req.box_index {
            event_matches.iter().find(|m| m.box_index == bidx).cloned()
        } else if req.crop_box.is_none() {
            event_matches.first().cloned()
        } else {
            None
        };

        let det_kind = req
            .detection_kind
            .as_deref()
            .or_else(|| existing_match.as_ref().map(|m| m.detection_kind.as_str()))
            .map(normalize_detection_kind)
            .unwrap_or_else(|| "person".into());

        // Determine target match row id & box index (multi-subject safe: new crop boxes get a fresh index)
        let (target_match_id, target_box_index) = if let Some(ref em) = existing_match {
            (em.id.clone(), em.box_index)
        } else if let Some(bidx) = req.box_index {
            (format!("{clean_event_id}#{bidx}"), bidx)
        } else if req.crop_box.is_some() {
            let next_idx = event_matches
                .iter()
                .map(|m| m.box_index)
                .max()
                .map_or(0, |max_i| max_i + 1);
            (format!("{clean_event_id}#{next_idx}"), next_idx)
        } else {
            (format!("{clean_event_id}#0"), 0)
        };

        let stored_box = req.crop_box.or_else(|| {
            existing_match.as_ref().and_then(|em| {
                Some(NormalizedCropBox {
                    x: em.box_x?,
                    y: em.box_y?,
                    w: em.box_w?,
                    h: em.box_h?,
                })
            })
        });

        // Resolve or compute crop + embedding. If an explicit crop_box was passed, always re-crop from the
        // matching source image so user-drawn / box-selected crops are pixel-accurate.
        let reuse_cached = req.crop_box.is_none();
        let (crop_b64, lighting, embedder_id, embedding_blob) = if reuse_cached
            && let Some(ref em) = existing_match
            && let Some(ref crop) = em.crop_b64
            && let Some(ref blob) = em.embedding_blob
            && !blob.is_empty()
        {
            (
                crop.clone(),
                em.lighting.clone(),
                em.embedder_id.clone(),
                blob.clone(),
            )
        } else {
            let prefer_snapshot_at = matches!(req.image_source.as_deref(), Some("snapshot_at"))
                && req.start_ms.is_some();
            let jpeg = if prefer_snapshot_at && let Some(ts) = req.start_ms {
                match self
                    .fetch_resource_snapshot_at(actor, req.resource_id, Some("main"), ts)
                    .await
                {
                    Ok(b) if !b.is_empty() => b,
                    _ => self
                        .fetch_camera_event_thumbnail(actor, req.resource_id, &clean_event_id)
                        .await
                        .map_err(|_| {
                            DomainError::IntegrationUnavailable(
                                "could not fetch clip snapshot or thumbnail".into(),
                            )
                        })?,
                }
            } else {
                match self
                    .fetch_camera_event_thumbnail(actor, req.resource_id, &clean_event_id)
                    .await
                {
                    Ok(b) if !b.is_empty() => b,
                    _ => {
                        if let Some(ts) = req.start_ms {
                            self.fetch_resource_snapshot_at(
                                actor,
                                req.resource_id,
                                Some("main"),
                                ts,
                            )
                            .await
                            .map_err(|_| {
                                DomainError::IntegrationUnavailable(
                                    "could not fetch clip thumbnail or snapshot".into(),
                                )
                            })?
                        } else {
                            return Err(DomainError::IntegrationUnavailable(
                                "could not fetch clip thumbnail".into(),
                            ));
                        }
                    }
                }
            };
            let img = image::load_from_memory(&jpeg)
                .map_err(|e| DomainError::Internal(format!("decode clip image failed: {e}")))?;
            let prep = crop_image_by_box(&img, stored_box.as_ref())
                .map_err(|e| DomainError::Internal(format!("crop failed: {e}")))?;
            let (emb_id, vec) = self.embed_crop_best_effort(&prep, &det_kind).await;
            (prep.crop_b64, prep.lighting, emb_id, pack_embedding(&vec))
        };

        let camera_name = if let Some(ref em) = existing_match {
            em.camera_name.clone()
        } else if let Some(first) = event_matches.first() {
            first.camera_name.clone()
        } else {
            self.store
                .get_resource(req.resource_id)
                .await
                .map(|r| r.name)
                .unwrap_or_else(|_| "Camera".into())
        };
        let event_ts_ms = req
            .start_ms
            .or_else(|| existing_match.as_ref().map(|m| m.event_ts_ms))
            .or_else(|| event_matches.first().map(|m| m.event_ts_ms))
            .unwrap_or_else(|| Utc::now().timestamp_millis());
        let now = Utc::now().to_rfc3339();

        // Optional hard-negative sample if user rejected a wrong suggestion
        if let Some(ref neg_sid) = req.negative_subject_id
            && !neg_sid.trim().is_empty()
        {
            let _ = self
                .store
                .insert_vision_sample(NewVisionSample {
                    id: Uuid::new_v4().to_string(),
                    subject_id: neg_sid.trim().to_string(),
                    resource_id: Some(req.resource_id.to_string()),
                    event_id: Some(clean_event_id.clone()),
                    detection_kind: det_kind.clone(),
                    lighting: lighting.clone(),
                    embedder_id: embedder_id.clone(),
                    embedding_blob: embedding_blob.clone(),
                    crop_b64: crop_b64.clone(),
                    is_negative: 1,
                    source: "user_correction".into(),
                    created_at: now.clone(),
                })
                .await;
        }

        if req.ignore {
            let saved = self
                .store
                .upsert_vision_event_match(NewVisionEventMatch {
                    id: target_match_id,
                    event_id: clean_event_id,
                    box_index: target_box_index,
                    box_x: stored_box.map(|b| b.x),
                    box_y: stored_box.map(|b| b.y),
                    box_w: stored_box.map(|b| b.w),
                    box_h: stored_box.map(|b| b.h),
                    resource_id: req.resource_id.to_string(),
                    camera_name,
                    detection_kind: det_kind,
                    lighting,
                    subject_id: None,
                    subject_name: None,
                    subject_kind: None,
                    confidence: 0.0,
                    status: "ignored".into(),
                    crop_b64: Some(crop_b64),
                    embedder_id,
                    embedding_blob: Some(embedding_blob),
                    event_ts_ms,
                    created_at: existing_match
                        .map(|m| m.created_at)
                        .unwrap_or_else(|| now.clone()),
                    updated_at: now,
                })
                .await
                .map_err(|e| DomainError::Internal(e.to_string()))?;
            return Ok(match_record_to_view(saved));
        }

        // Resolve or create the target subject
        let subject = if let Some(ref sid) = req.subject_id
            && !sid.trim().is_empty()
        {
            self.store
                .get_vision_subject(sid.trim())
                .await
                .map_err(|e| DomainError::Internal(e.to_string()))?
                .ok_or_else(|| DomainError::NotFound(format!("vision subject `{sid}`")))?
        } else if let Some(ref new_name) = req.create_subject_name
            && !new_name.trim().is_empty()
        {
            let kind = req
                .create_subject_kind
                .as_deref()
                .unwrap_or(if det_kind == "animal" {
                    "pet"
                } else {
                    "person"
                });
            self.store
                .upsert_vision_subject(NewVisionSubject {
                    id: Uuid::new_v4().to_string(),
                    name: new_name.trim().to_string(),
                    kind: normalize_subject_kind(kind),
                    household_member_id: None,
                    notify_mode: "normal".into(),
                    notes: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                })
                .await
                .map_err(|e| DomainError::Internal(e.to_string()))?
        } else {
            return Err(DomainError::Validation(
                "specify subject_id, create_subject_name, or ignore=true".into(),
            ));
        };

        // Insert positive learned sample
        self.store
            .insert_vision_sample(NewVisionSample {
                id: Uuid::new_v4().to_string(),
                subject_id: subject.id.clone(),
                resource_id: Some(req.resource_id.to_string()),
                event_id: Some(clean_event_id.clone()),
                detection_kind: det_kind.clone(),
                lighting: lighting.clone(),
                embedder_id: embedder_id.clone(),
                embedding_blob: embedding_blob.clone(),
                crop_b64: crop_b64.clone(),
                is_negative: 0,
                source: "user_tag".into(),
                created_at: now.clone(),
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let saved = self
            .store
            .upsert_vision_event_match(NewVisionEventMatch {
                id: target_match_id,
                event_id: clean_event_id,
                box_index: target_box_index,
                box_x: stored_box.map(|b| b.x),
                box_y: stored_box.map(|b| b.y),
                box_w: stored_box.map(|b| b.w),
                box_h: stored_box.map(|b| b.h),
                resource_id: req.resource_id.to_string(),
                camera_name,
                detection_kind: det_kind,
                lighting,
                subject_id: Some(subject.id),
                subject_name: Some(subject.name),
                subject_kind: Some(subject.kind),
                confidence: 1.0,
                status: "confirmed".into(),
                crop_b64: Some(crop_b64),
                embedder_id,
                embedding_blob: Some(embedding_blob),
                event_ts_ms,
                created_at: existing_match
                    .map(|m| m.created_at)
                    .unwrap_or_else(|| now.clone()),
                updated_at: now,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        Ok(match_record_to_view(saved))
    }

    /// Re-embeds all stored crops using the currently active embedder (e.g., right after installing
    /// `sentinel-vision` ONNX on the host) so previously tagged crops immediately upgrade to neural embeddings.
    pub async fn reindex_vision_samples(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<VisionReindexReport> {
        if !actor.has_scope(PermissionScope::Security) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing security/admin scope".into(),
            ));
        }
        let samples = self
            .store
            .list_vision_samples(None)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        let mut reindexed = 0usize;
        let mut failed = 0usize;
        let mut active_emb = BUILTIN_EMBEDDER_ID.to_string();

        for s in &samples {
            let Some(jpeg) = decode_data_url_jpeg(&s.crop_b64) else {
                failed += 1;
                continue;
            };
            let Ok(img) = image::load_from_memory(&jpeg) else {
                failed += 1;
                continue;
            };
            let prep = PreparedCrop {
                image: img,
                jpeg_bytes: jpeg,
                crop_b64: s.crop_b64.clone(),
                lighting: s.lighting.clone(),
            };
            let (emb_id, vec) = self.embed_crop_best_effort(&prep, &s.detection_kind).await;
            active_emb = emb_id.clone();
            if self
                .store
                .update_vision_sample_embedding(&s.id, emb_id, pack_embedding(&vec))
                .await
                .is_ok()
            {
                reindexed += 1;
            } else {
                failed += 1;
            }
        }

        Ok(VisionReindexReport {
            embedder_id: active_emb,
            total_samples: samples.len(),
            reindexed,
            failed,
        })
    }

    pub fn current_local_hour() -> u32 {
        chrono::Local::now().hour()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_subject(id: &str, name: &str, kind: &str, notify_mode: &str) -> VisionSubjectRecord {
        VisionSubjectRecord {
            id: id.into(),
            name: name.into(),
            kind: kind.into(),
            household_member_id: None,
            notify_mode: notify_mode.into(),
            notes: None,
            created_at: "2026-12-28T00:00:00Z".into(),
            updated_at: "2026-12-28T00:00:00Z".into(),
        }
    }

    fn make_sample(
        id: &str,
        subject_id: &str,
        kind: &str,
        lighting: &str,
        embedder: &str,
        vec: &[f32],
        is_negative: bool,
    ) -> VisionSampleRecord {
        let mut norm = vec.to_vec();
        l2_normalize(&mut norm);
        VisionSampleRecord {
            id: id.into(),
            subject_id: subject_id.into(),
            resource_id: None,
            event_id: None,
            detection_kind: kind.into(),
            lighting: lighting.into(),
            embedder_id: embedder.into(),
            embedding_blob: pack_embedding(&norm),
            crop_b64: String::new(),
            is_negative: i32::from(is_negative),
            source: "user_tag".into(),
            created_at: "2026-12-28T00:00:00Z".into(),
        }
    }

    #[test]
    fn matches_known_pet_and_respects_hard_negatives() {
        let milo = make_subject("s-milo", "Milo", "pet", "mute");
        let bella = make_subject("s-bella", "Bella", "pet", "normal");

        let s1 = make_sample(
            "m1",
            "s-milo",
            "animal",
            "day",
            "onnx-mobilenetv3-v1",
            &[0.95, 0.25, 0.05, 0.05],
            false,
        );
        let s2 = make_sample(
            "b1",
            "s-bella",
            "animal",
            "day",
            "onnx-mobilenetv3-v1",
            &[0.05, 0.10, 0.95, 0.20],
            false,
        );

        let mut query = vec![0.92, 0.30, 0.08, 0.05];
        l2_normalize(&mut query);

        let decision = match_embedding_against_samples(
            &query,
            "onnx-mobilenetv3-v1",
            "animal",
            "day",
            &[milo.clone(), bella.clone()],
            &[s1.clone(), s2.clone()],
            &HashSet::new(),
        );
        assert_eq!(decision.status, "auto_matched");
        assert_eq!(decision.subject_name.as_deref(), Some("Milo"));
        assert_eq!(decision.notify_mode.as_deref(), Some("mute"));

        // Adding a hard-negative sample very close to the query lowers confidence
        let neg = make_sample(
            "m-neg",
            "s-milo",
            "animal",
            "day",
            "onnx-mobilenetv3-v1",
            &[0.92, 0.30, 0.08, 0.05],
            true,
        );
        let penalized = match_embedding_against_samples(
            &query,
            "onnx-mobilenetv3-v1",
            "animal",
            "day",
            &[milo, bella],
            &[s1, s2, neg],
            &HashSet::new(),
        );
        assert!(penalized.confidence < decision.confidence);
    }

    #[test]
    fn lighting_classifier_distinguishes_color_day_from_monochrome_ir() {
        let day_img = DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            32,
            32,
            image::Rgb([210, 120, 45]),
        ));
        assert_eq!(classify_crop_lighting(&day_img), "day");

        let ir_img = DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            32,
            32,
            image::Rgb([118, 120, 119]),
        ));
        assert_eq!(classify_crop_lighting(&ir_img), "night_ir");
    }

    #[test]
    fn notify_mode_suppression_rules() {
        assert!(should_suppress_push_for_notify_mode("mute", 14));
        assert!(should_suppress_push_for_notify_mode("mute", 2));
        assert!(should_suppress_push_for_notify_mode("quiet", 14));
        assert!(!should_suppress_push_for_notify_mode("quiet", 23));
        assert!(!should_suppress_push_for_notify_mode("normal", 14));
        assert!(!should_suppress_push_for_notify_mode("always", 14));
    }

    #[test]
    fn extracts_multiple_subject_boxes_and_formats_multi_subject_push() {
        let boxes = vec![
            DetectedObjectBox {
                object_type: "person".into(),
                u: 0.25,
                v_bottom: 0.85,
                w: 0.18,
                h: 0.55,
                confidence: Some(95),
            },
            DetectedObjectBox {
                object_type: "animal".into(),
                u: 0.55,
                v_bottom: 0.90,
                w: 0.14,
                h: 0.22,
                confidence: Some(88),
            },
            DetectedObjectBox {
                object_type: "animal".into(),
                u: 0.78,
                v_bottom: 0.88,
                w: 0.15,
                h: 0.24,
                confidence: Some(86),
            },
            DetectedObjectBox {
                object_type: "vehicle".into(),
                u: 0.50,
                v_bottom: 0.60,
                w: 0.40,
                h: 0.30,
                confidence: Some(92),
            },
        ];
        let extracted = extract_subject_boxes(&boxes);
        assert_eq!(extracted.len(), 3);

        let matt = VisionRecognitionOutcome {
            event_id: "ev1".into(),
            subject_id: Some("s-matt".into()),
            subject_name: Some("Matt".into()),
            subject_kind: Some("person".into()),
            notify_mode: Some("normal".into()),
            confidence: 0.91,
            status: "auto_matched".into(),
            lighting: "day".into(),
        };
        let dog1 = VisionRecognitionOutcome {
            event_id: "ev1".into(),
            subject_id: Some("s-d1".into()),
            subject_name: Some("Milo".into()),
            subject_kind: Some("pet".into()),
            notify_mode: Some("mute".into()),
            confidence: 0.88,
            status: "auto_matched".into(),
            lighting: "day".into(),
        };
        let dog2 = VisionRecognitionOutcome {
            event_id: "ev1".into(),
            subject_id: Some("s-d2".into()),
            subject_name: Some("Bella".into()),
            subject_kind: Some("pet".into()),
            notify_mode: Some("mute".into()),
            confidence: 0.85,
            status: "auto_matched".into(),
            lighting: "day".into(),
        };

        // Two muted dogs alone -> suppressed
        let (suppress_dogs, _) =
            evaluate_multi_subject_push_policy(&[dog1.clone(), dog2.clone()], 14);
        assert!(suppress_dogs);

        // Matt (normal) + two muted dogs -> NOT suppressed, title names all three!
        let all_three = vec![matt, dog1, dog2];
        let (suppress_all, force_all) = evaluate_multi_subject_push_policy(&all_three, 14);
        assert!(!suppress_all);
        assert!(!force_all);

        let Some((title, body)) = format_multi_subject_push_copy(&all_three, "Back Door") else {
            panic!("expected multi-subject push copy");
        };
        assert_eq!(title, "Matt, Milo & Bella · Back Door");
        assert!(body.contains("Matt, Milo & Bella spotted at Back Door"));
    }
}
