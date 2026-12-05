//! Circadian / Solar-Synced Adaptive Lighting Engine (Hue + LIFX Unified)
//! and Cross-Brand Unified Scenes (Hue + LIFX + Ecobee + Protect).

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use chrono::{Local, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::task::JoinSet;
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_core::{
    ActorContext, CapabilityKind, CommandRequest, CorrelationId, DomainError, DomainResult,
    PermissionScope, Resource, ResourceId, ResourceKind,
};

use crate::AppService;

pub const ADAPTIVE_LIGHTING_PREF_KEY: &str = "lighting.adaptive_v1";
pub const UNIFIED_SCENES_PREF_KEY: &str = "scenes.unified_v1";

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AdaptiveLightingConfig {
    #[serde(default)]
    pub enabled: bool,
    /// Specific light resource IDs to adapt. Empty means "all color-temp-capable lights".
    #[serde(default)]
    pub bulb_ids: Vec<ResourceId>,
    #[serde(default = "default_min_kelvin")]
    pub min_kelvin: u32,
    #[serde(default = "default_max_kelvin")]
    pub max_kelvin: u32,
    #[serde(default = "default_min_brightness")]
    pub min_brightness: u8,
    #[serde(default = "default_max_brightness")]
    pub max_brightness: u8,
    #[serde(default = "default_wake_hour")]
    pub wake_hour: f64,
    #[serde(default = "default_sleep_hour")]
    pub sleep_hour: f64,
    #[serde(default = "default_true")]
    pub adapt_brightness: bool,
    #[serde(default = "default_true")]
    pub resume_on_power_cycle: bool,
}

fn default_min_kelvin() -> u32 {
    2200
}
fn default_max_kelvin() -> u32 {
    5400
}
fn default_min_brightness() -> u8 {
    28
}
fn default_max_brightness() -> u8 {
    100
}
fn default_wake_hour() -> f64 {
    6.5
}
fn default_sleep_hour() -> f64 {
    22.5
}
fn default_true() -> bool {
    true
}

impl Default for AdaptiveLightingConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            bulb_ids: Vec::new(),
            min_kelvin: default_min_kelvin(),
            max_kelvin: default_max_kelvin(),
            min_brightness: default_min_brightness(),
            max_brightness: default_max_brightness(),
            wake_hour: default_wake_hour(),
            sleep_hour: default_sleep_hour(),
            adapt_brightness: true,
            resume_on_power_cycle: true,
        }
    }
}

impl AdaptiveLightingConfig {
    pub fn sanitize(&mut self) {
        self.min_kelvin = self.min_kelvin.clamp(2000, 5000);
        self.max_kelvin = self.max_kelvin.clamp(self.min_kelvin.max(2500), 6500);
        self.min_brightness = self.min_brightness.clamp(5, 90);
        self.max_brightness = self.max_brightness.clamp(self.min_brightness.max(20), 100);
        self.wake_hour = self.wake_hour.clamp(4.0, 11.0);
        self.sleep_hour = self.sleep_hour.clamp(18.0, 23.9);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CircadianTarget {
    pub local_hour: f64,
    pub kelvin: u32,
    pub brightness: u8,
    pub phase: String,
    pub solar_factor: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CircadianPoint {
    pub hour: u8,
    pub kelvin: u32,
    pub brightness: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AdaptiveLightingStatus {
    pub config: AdaptiveLightingConfig,
    pub current: CircadianTarget,
    pub curve_24h: Vec<CircadianPoint>,
    pub overridden_ids: Vec<ResourceId>,
    pub eligible_light_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AdaptivePassReport {
    pub enabled: bool,
    pub kelvin: u32,
    pub brightness: u8,
    pub updated: usize,
    pub skipped_off: usize,
    pub skipped_overridden: usize,
    pub skipped_unchanged: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UnifiedSceneAction {
    pub resource_id: ResourceId,
    pub command_name: String,
    #[serde(default)]
    pub input: Value,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UnifiedScene {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_scene_icon")]
    pub icon: String,
    #[serde(default = "default_scene_color")]
    pub color: String,
    #[serde(default)]
    pub actions: Vec<UnifiedSceneAction>,
}

fn default_scene_icon() -> String {
    "sparkles".to_string()
}

fn default_scene_color() -> String {
    "#f59e0b".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UnifiedSceneActivationReport {
    pub scene_id: String,
    pub scene_name: String,
    pub total_actions: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub duration_ms: u64,
    pub errors: Vec<String>,
}

// ── In-Memory Per-Bulb Adaptive Tracking ─────────────────────────────────────

#[derive(Debug, Clone, Default)]
struct BulbAdaptiveState {
    overridden: bool,
    was_on: bool,
    last_applied_kelvin: Option<u32>,
    last_applied_brightness: Option<u8>,
}

static ADAPTIVE_TRACKER: OnceLock<Mutex<HashMap<ResourceId, BulbAdaptiveState>>> = OnceLock::new();

fn tracker() -> &'static Mutex<HashMap<ResourceId, BulbAdaptiveState>> {
    ADAPTIVE_TRACKER.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Marks a light as manually overridden by a user command so the circadian loop
/// will not fight the user's explicit color/brightness choice until power-cycled or resumed.
pub fn mark_adaptive_manual_override(resource_id: ResourceId) {
    let mut map = tracker()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let entry = map.entry(resource_id).or_default();
    entry.overridden = true;
    entry.was_on = true;
}

/// Clears a manual override on a single bulb (e.g. from the UI "Resume" button).
pub fn clear_adaptive_manual_override(resource_id: ResourceId) {
    let mut map = tracker()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(entry) = map.get_mut(&resource_id) {
        entry.overridden = false;
        entry.last_applied_kelvin = None;
        entry.last_applied_brightness = None;
    }
}

/// Computes the smooth circadian Kelvin & brightness curve for a given local hour `[0.0, 24.0)`.
#[must_use]
pub fn compute_circadian_target(cfg: &AdaptiveLightingConfig, local_hour: f64) -> CircadianTarget {
    let h = local_hour.rem_euclid(24.0);
    let wake = cfg.wake_hour.clamp(4.0, 11.0);
    let sleep = cfg.sleep_hour.clamp(18.0, 23.9);
    let span = (sleep - wake).max(4.0);
    let peak = wake + span * 0.44; // Solar peak ~13:00 for 6:30–22:30

    let factor = if h <= wake || h >= sleep {
        0.0
    } else if h <= peak {
        let t = (h - wake) / (peak - wake).max(0.5);
        // Smooth cosine ease-in from dawn to solar peak
        0.5 - 0.5 * (t * std::f64::consts::PI).cos()
    } else {
        let t = (h - peak) / (sleep - peak).max(0.5);
        // Gentle golden-hour sunset taper
        let base = 0.5 + 0.5 * (t * std::f64::consts::PI).cos();
        base.powf(1.15)
    };

    let kelvin_f = f64::from(cfg.min_kelvin) + factor * f64::from(cfg.max_kelvin - cfg.min_kelvin);
    let kelvin = ((kelvin_f / 50.0).round() as u32 * 50).clamp(cfg.min_kelvin, cfg.max_kelvin);

    let bri_f = f64::from(cfg.min_brightness)
        + factor.powf(0.75) * f64::from(cfg.max_brightness - cfg.min_brightness);
    let brightness = (bri_f.round() as u8).clamp(cfg.min_brightness, cfg.max_brightness);

    let phase = if h < wake || h >= sleep {
        "Nightlight"
    } else if h < wake + 2.5 {
        "Dawn"
    } else if h < peak + 3.0 {
        "Daylight"
    } else if h < sleep - 2.0 {
        "Golden Hour"
    } else {
        "Evening"
    };

    CircadianTarget {
        local_hour: (h * 100.0).round() / 100.0,
        kelvin,
        brightness,
        phase: phase.to_string(),
        solar_factor: (factor * 1000.0).round() / 1000.0,
    }
}

#[must_use]
pub fn compute_24h_curve(cfg: &AdaptiveLightingConfig) -> Vec<CircadianPoint> {
    (0..24u8)
        .map(|h| {
            let t = compute_circadian_target(cfg, f64::from(h));
            CircadianPoint {
                hour: h,
                kelvin: t.kelvin,
                brightness: t.brightness,
            }
        })
        .collect()
}

fn is_eligible_adaptive_light(r: &Resource) -> bool {
    r.kind == ResourceKind::Light
        && r.capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::ColorTempControl)
}

fn current_local_hour() -> f64 {
    let now = Local::now();
    f64::from(now.hour()) + f64::from(now.minute()) / 60.0
}

// ── AppService Methods ───────────────────────────────────────────────────────

impl AppService {
    pub async fn load_adaptive_lighting_config(&self) -> AdaptiveLightingConfig {
        let mut cfg = self
            .store()
            .get_preference(ADAPTIVE_LIGHTING_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<AdaptiveLightingConfig>(v).ok())
            .unwrap_or_default();
        cfg.sanitize();
        cfg
    }

    pub async fn get_adaptive_lighting_status(&self) -> DomainResult<AdaptiveLightingStatus> {
        let cfg = self.load_adaptive_lighting_config().await;
        let current = compute_circadian_target(&cfg, current_local_hour());
        let curve_24h = compute_24h_curve(&cfg);
        let resources = self.store().list_resources().await.unwrap_or_default();
        let eligible_light_count = resources
            .iter()
            .filter(|r| is_eligible_adaptive_light(r))
            .count();
        let overridden_ids: Vec<ResourceId> = tracker()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .filter_map(|(id, st)| if st.overridden { Some(*id) } else { None })
            .collect();

        Ok(AdaptiveLightingStatus {
            config: cfg,
            current,
            curve_24h,
            overridden_ids,
            eligible_light_count,
        })
    }

    pub async fn save_adaptive_lighting_config(
        &self,
        actor: &ActorContext,
        mut cfg: AdaptiveLightingConfig,
    ) -> DomainResult<AdaptiveLightingStatus> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to configure adaptive lighting".into(),
            ));
        }
        cfg.sanitize();
        let val = serde_json::to_value(&cfg)
            .map_err(|e| DomainError::Internal(format!("serialize adaptive config: {e}")))?;
        self.store()
            .set_preference(ADAPTIVE_LIGHTING_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if cfg.enabled {
            let _ = self.run_adaptive_lighting_pass(false).await;
        }
        self.get_adaptive_lighting_status().await
    }

    pub async fn resume_adaptive_bulb(
        &self,
        actor: &ActorContext,
        resource_id: ResourceId,
    ) -> DomainResult<AdaptiveLightingStatus> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control scope required to resume adaptive lighting".into(),
            ));
        }
        clear_adaptive_manual_override(resource_id);
        let _ = self.run_adaptive_lighting_pass(false).await;
        self.get_adaptive_lighting_status().await
    }

    /// Evaluates the circadian solar curve and smoothly updates all active opted-in Hue & LIFX bulbs.
    /// Respects manual overrides and never powers ON lights that are currently turned OFF.
    pub async fn run_adaptive_lighting_pass(&self, force: bool) -> AdaptivePassReport {
        let cfg = self.load_adaptive_lighting_config().await;
        let target = compute_circadian_target(&cfg, current_local_hour());
        if !cfg.enabled && !force {
            return AdaptivePassReport {
                enabled: false,
                kelvin: target.kelvin,
                brightness: target.brightness,
                updated: 0,
                skipped_off: 0,
                skipped_overridden: 0,
                skipped_unchanged: 0,
            };
        }

        let resources = match self.store().list_resources().await {
            Ok(list) => list,
            Err(_) => {
                return AdaptivePassReport {
                    enabled: cfg.enabled,
                    kelvin: target.kelvin,
                    brightness: target.brightness,
                    updated: 0,
                    skipped_off: 0,
                    skipped_overridden: 0,
                    skipped_unchanged: 0,
                };
            }
        };

        let explicit_set: HashSet<ResourceId> = cfg.bulb_ids.iter().copied().collect();
        let candidates: Vec<Resource> = resources
            .into_iter()
            .filter(|r| {
                is_eligible_adaptive_light(r)
                    && (explicit_set.is_empty() || explicit_set.contains(&r.id))
            })
            .collect();

        let mut to_apply: Vec<ResourceId> = Vec::new();
        let mut skipped_off = 0usize;
        let mut skipped_overridden = 0usize;
        let mut skipped_unchanged = 0usize;

        {
            let mut map = tracker()
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);

            for r in &candidates {
                let reachable = r
                    .state
                    .get("reachable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let is_on = r.state.get("on").and_then(Value::as_bool).unwrap_or(false);
                let entry = map.entry(r.id).or_default();

                if !reachable || !is_on {
                    if cfg.resume_on_power_cycle {
                        entry.overridden = false;
                        entry.last_applied_kelvin = None;
                        entry.last_applied_brightness = None;
                    }
                    entry.was_on = false;
                    skipped_off += 1;
                    continue;
                }

                // Detect external manual changes (e.g. Hue/LIFX app or wall dimmer) while light stayed ON
                if !force && entry.was_on && !entry.overridden {
                    let cur_k = r
                        .state
                        .get("color_temp_k")
                        .and_then(Value::as_f64)
                        .map(|v| v.round() as u32);
                    let cur_b = r
                        .state
                        .get("brightness")
                        .and_then(Value::as_f64)
                        .map(|v| v.round() as u8);
                    let kelvin_drifted = match (entry.last_applied_kelvin, cur_k) {
                        (Some(applied), Some(actual)) => applied.abs_diff(actual) > 420,
                        _ => false,
                    };
                    let bri_drifted = if cfg.adapt_brightness {
                        match (entry.last_applied_brightness, cur_b) {
                            (Some(applied), Some(actual)) => applied.abs_diff(actual) > 20,
                            _ => false,
                        }
                    } else {
                        false
                    };
                    if kelvin_drifted || bri_drifted {
                        entry.overridden = true;
                    }
                }

                if entry.overridden && !force {
                    entry.was_on = true;
                    skipped_overridden += 1;
                    continue;
                }

                let needs_update = force
                    || !entry.was_on
                    || entry
                        .last_applied_kelvin
                        .is_none_or(|k| k.abs_diff(target.kelvin) >= 80)
                    || (cfg.adapt_brightness
                        && entry
                            .last_applied_brightness
                            .is_none_or(|b| b.abs_diff(target.brightness) >= 4));

                if !needs_update {
                    skipped_unchanged += 1;
                    continue;
                }

                if force {
                    entry.overridden = false;
                }
                entry.was_on = true;
                to_apply.push(r.id);
            }
        }

        let sys_actor = ActorContext::system("adaptive-lighting");
        let mut updated = 0usize;
        let mut join = JoinSet::new();
        for rid in to_apply {
            let app = self.clone();
            let actor = sys_actor.clone();
            let kelvin = target.kelvin;
            let bri = if cfg.adapt_brightness {
                Some(target.brightness)
            } else {
                None
            };
            join.spawn(async move {
                let mut input = json!({ "color_temp_k": kelvin });
                if let Some(b) = bri
                    && let Some(obj) = input.as_object_mut()
                {
                    obj.insert("brightness".into(), json!(b));
                }
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: "light.set_color_temp".into(),
                    input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(4_500),
                    confirmation_token: None,
                };
                let ok = app.execute_command(&actor, req).await.is_ok();
                (rid, ok, kelvin, bri)
            });
        }

        while let Some(res) = join.join_next().await {
            if let Ok((rid, true, kelvin, bri)) = res {
                updated += 1;
                let mut map = tracker()
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let entry = map.entry(rid).or_default();
                entry.was_on = true;
                entry.last_applied_kelvin = Some(kelvin);
                entry.last_applied_brightness = bri;
            }
        }

        AdaptivePassReport {
            enabled: cfg.enabled,
            kelvin: target.kelvin,
            brightness: target.brightness,
            updated,
            skipped_off,
            skipped_overridden,
            skipped_unchanged,
        }
    }

    // ── Unified Cross-Brand Scenes ───────────────────────────────────────────

    pub async fn list_unified_scenes(&self) -> DomainResult<Vec<UnifiedScene>> {
        let list = self
            .store()
            .get_preference(UNIFIED_SCENES_PREF_KEY)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .and_then(|v| serde_json::from_value::<Vec<UnifiedScene>>(v).ok())
            .unwrap_or_default();
        Ok(list)
    }

    pub async fn upsert_unified_scene(
        &self,
        actor: &ActorContext,
        mut scene: UnifiedScene,
    ) -> DomainResult<UnifiedScene> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to save unified scenes".into(),
            ));
        }
        scene.name = scene.name.trim().to_string();
        if scene.name.is_empty() {
            return Err(DomainError::Validation("scene name cannot be empty".into()));
        }
        if scene.id.trim().is_empty() {
            scene.id = Uuid::new_v4().to_string();
        }
        if scene.icon.trim().is_empty() {
            scene.icon = default_scene_icon();
        }
        if scene.color.trim().is_empty() {
            scene.color = default_scene_color();
        }
        let mut scenes = self.list_unified_scenes().await?;
        if let Some(existing) = scenes.iter_mut().find(|s| s.id == scene.id) {
            *existing = scene.clone();
        } else {
            scenes.push(scene.clone());
        }
        let val = serde_json::to_value(&scenes)
            .map_err(|e| DomainError::Internal(format!("serialize unified scenes: {e}")))?;
        self.store()
            .set_preference(UNIFIED_SCENES_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(scene)
    }

    pub async fn delete_unified_scene(
        &self,
        actor: &ActorContext,
        scene_id: &str,
    ) -> DomainResult<bool> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to delete unified scenes".into(),
            ));
        }
        let mut scenes = self.list_unified_scenes().await?;
        let before = scenes.len();
        scenes.retain(|s| s.id != scene_id);
        if scenes.len() == before {
            return Ok(false);
        }
        let val = serde_json::to_value(&scenes)
            .map_err(|e| DomainError::Internal(format!("serialize unified scenes: {e}")))?;
        self.store()
            .set_preference(UNIFIED_SCENES_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(true)
    }

    /// Executes every action inside a Unified Cross-Brand Scene concurrently across
    /// Philips Hue, LIFX, Ecobee, and UniFi Protect devices.
    pub async fn activate_unified_scene(
        &self,
        actor: &ActorContext,
        scene_id: &str,
    ) -> DomainResult<UnifiedSceneActivationReport> {
        if !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Control scope required to activate scenes".into(),
            ));
        }
        let scenes = self.list_unified_scenes().await?;
        let scene = scenes
            .into_iter()
            .find(|s| s.id == scene_id || s.name.eq_ignore_ascii_case(scene_id))
            .ok_or_else(|| DomainError::NotFound(format!("unified scene {scene_id} not found")))?;

        let started = std::time::Instant::now();
        let total_actions = scene.actions.len();
        let mut join = JoinSet::new();

        for act in scene.actions {
            let app = self.clone();
            let act_actor = actor.clone();
            join.spawn(async move {
                let req = CommandRequest {
                    resource_id: Some(act.resource_id),
                    command_name: act.command_name.clone(),
                    input: act.input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(6_000),
                    confirmation_token: None,
                };
                match app.execute_command(&act_actor, req).await {
                    Ok(_) => Ok(()),
                    Err(e) => Err(format!(
                        "{} ({}): {e}",
                        act.label.unwrap_or_else(|| act.resource_id.to_string()),
                        act.command_name
                    )),
                }
            });
        }

        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut errors = Vec::new();
        while let Some(res) = join.join_next().await {
            match res {
                Ok(Ok(())) => succeeded += 1,
                Ok(Err(msg)) => {
                    failed += 1;
                    errors.push(msg);
                }
                Err(join_err) => {
                    failed += 1;
                    errors.push(join_err.to_string());
                }
            }
        }

        let _ = Utc::now();
        Ok(UnifiedSceneActivationReport {
            scene_id: scene.id,
            scene_name: scene.name,
            total_actions,
            succeeded,
            failed,
            duration_ms: started.elapsed().as_millis() as u64,
            errors,
        })
    }
}
