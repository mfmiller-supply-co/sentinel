use std::collections::{BTreeSet, HashMap, HashSet};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::Value;
use uuid::Uuid;

use sentinel_core::{
    ActorContext, ActorId, DomainError, DomainEvent, DomainResult, PermissionScope, ResourceId,
};
use sentinel_storage::PushSubscriptionRecord;

use crate::pwa_service::{
    self, PushDispatchReport, PushNotificationAction, PushNotificationPayload,
    PushSubscriptionSummary, SubscribePushRequest, VapidPublicKeyResponse,
};

use super::{AppService, map_storage};

impl AppService {
    pub async fn vapid_public_key(&self) -> DomainResult<VapidPublicKeyResponse> {
        let (_, public_key) = pwa_service::load_or_create_vapid_keypair(&self.store).await?;
        Ok(VapidPublicKeyResponse { public_key })
    }

    pub async fn subscribe_push(
        &self,
        actor: &ActorContext,
        req: SubscribePushRequest,
    ) -> DomainResult<PushSubscriptionSummary> {
        let endpoint = req.endpoint.trim().to_string();
        if !endpoint.starts_with("https://") {
            return Err(DomainError::Validation(
                "push subscription endpoint must use HTTPS".into(),
            ));
        }
        let rec = PushSubscriptionRecord {
            id: Uuid::new_v4().to_string(),
            user_id: actor.actor_id,
            endpoint,
            p256dh: req.p256dh.trim().to_string(),
            auth_secret: req.auth.trim().to_string(),
            device_label: if req.device_label.trim().is_empty() {
                "Browser Device".into()
            } else {
                req.device_label.trim().chars().take(64).collect()
            },
            notify_doorbell: req.notify_doorbell,
            notify_detections: req.notify_detections,
            created_at: Utc::now(),
            last_used_at: None,
        };
        let saved = self
            .store
            .upsert_push_subscription(rec)
            .await
            .map_err(map_storage)?;
        Ok(PushSubscriptionSummary {
            id: saved.id,
            endpoint: saved.endpoint,
            device_label: saved.device_label,
            notify_doorbell: saved.notify_doorbell,
            notify_detections: saved.notify_detections,
            created_at: saved.created_at,
            last_used_at: saved.last_used_at,
        })
    }

    pub async fn list_my_push_subscriptions(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<PushSubscriptionSummary>> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        Ok(subs
            .into_iter()
            .map(|s| PushSubscriptionSummary {
                id: s.id,
                endpoint: s.endpoint,
                device_label: s.device_label,
                notify_doorbell: s.notify_doorbell,
                notify_detections: s.notify_detections,
                created_at: s.created_at,
                last_used_at: s.last_used_at,
            })
            .collect())
    }

    pub async fn unsubscribe_push(&self, actor: &ActorContext, endpoint: &str) -> DomainResult<()> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        if subs.iter().any(|s| s.endpoint == endpoint) || actor.has_scope(PermissionScope::Admin) {
            self.store
                .delete_push_subscription_by_endpoint(endpoint.to_string())
                .await
                .map_err(map_storage)?;
        }
        Ok(())
    }

    pub async fn send_test_push(&self, actor: &ActorContext) -> DomainResult<PushDispatchReport> {
        let subs = self
            .store
            .list_push_subscriptions(Some(actor.actor_id))
            .await
            .map_err(map_storage)?;
        let payload = PushNotificationPayload {
            title: "Sentinel Push Ready".into(),
            body: "Background lock-screen alerts with snapshots & quick actions are active.".into(),
            url: "/security".into(),
            tag: "sentinel-test".into(),
            badge_increment: 0,
            image: None,
            event_type: Some("test".into()),
            resource_id: None,
            actions: vec![PushNotificationAction {
                action: "open_cameras".into(),
                title: "Open Cameras".into(),
                url: Some("/security".into()),
            }],
        };
        pwa_service::dispatch_web_push(&self.store, &self.push_http, subs, &payload).await
    }

    /// Serves a camera detection thumbnail or live snapshot authenticated by a short-lived
    /// HMAC signature so OS Web Push renderers can display snapshots without session cookies.
    pub async fn fetch_signed_push_image(
        &self,
        resource_id: ResourceId,
        event_id: Option<&str>,
        exp: i64,
        sig: &str,
    ) -> DomainResult<Vec<u8>> {
        if !pwa_service::verify_push_image_sig(&self.store, resource_id, event_id, exp, sig).await {
            return Err(DomainError::Forbidden(
                "invalid or expired push snapshot signature".into(),
            ));
        }
        let sys_actor = ActorContext::system("push-snapshot");
        if let Some(eid) = event_id.filter(|s| !s.trim().is_empty())
            && let Ok(thumb) = self
                .fetch_camera_event_thumbnail(&sys_actor, resource_id, eid)
                .await
            && !thumb.is_empty()
        {
            return Ok(thumb);
        }
        self.fetch_resource_snapshot(&sys_actor, resource_id, Some("main"))
            .await
    }

    pub async fn dispatch_push_for_event(&self, event: &DomainEvent) {
        static CAMERA_PUSH_COOLDOWN: std::sync::OnceLock<
            std::sync::Mutex<HashMap<ResourceId, (Instant, bool)>>,
        > = std::sync::OnceLock::new();

        let is_ring = event.event_type == "doorbell.ring";
        let is_smart = event.event_type == "smart.detected";
        let is_motion_start = event.event_type == "motion.detected"
            && event
                .payload
                .get("motion")
                .or_else(|| event.payload.pointer("/raw/motion"))
                .or_else(|| event.payload.pointer("/state_patch/motion_detected"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

        if !is_ring && !is_smart && !is_motion_start {
            return;
        }

        // Trigger non-blocking, rate-limited AI Vision captioning for smart detections & doorbell rings
        if is_ring || is_smart {
            self.spawn_auto_caption_for_event(event);
        }

        // Load household camera alert rules from user_preferences ("camera_alert_rules").
        // Calm, signal-first defaults: Person + Package ON; noisy Vehicle / Animal / Audio / generic Motion OFF;
        // 90s per-camera cooldown so a single driveway arrival never spams 5 consecutive alerts.
        let rules_val = self
            .store
            .get_preference("camera_alert_rules")
            .await
            .ok()
            .flatten();
        let rule_bool = |key: &str, default: bool| -> bool {
            rules_val
                .as_ref()
                .and_then(|v| v.get(key))
                .and_then(Value::as_bool)
                .unwrap_or(default)
        };
        let allow_person = rule_bool("person", true);
        let allow_package = rule_bool("package", true);
        let allow_vehicle = rule_bool("vehicle", false);
        let allow_animal = rule_bool("animal", false);
        let allow_audio = rule_bool("audio", false);
        let allow_motion = rule_bool("motion", false);
        let cooldown_secs = rules_val
            .as_ref()
            .and_then(|v| v.get("cooldown_secs"))
            .and_then(Value::as_u64)
            .unwrap_or(90)
            .clamp(15, 600);

        // Respect per-camera mute list (doorbell rings always punch through mute unless snoozed)
        if !is_ring
            && let Some(rid) = event.resource_id
            && let Some(muted_arr) = rules_val
                .as_ref()
                .and_then(|v| v.get("muted_camera_ids"))
                .and_then(Value::as_array)
        {
            let rid_str = rid.to_string();
            if muted_arr
                .iter()
                .any(|v| v.as_str() == Some(rid_str.as_str()))
            {
                return;
            }
        }

        // Extract smart detection types early so disabled categories don't consume cooldown slots
        let smart_types: Vec<String> = event
            .payload
            .get("smart_detect_types")
            .or_else(|| event.payload.pointer("/raw/smart_detect_types"))
            .or_else(|| event.payload.get("smartDetectTypes"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_ascii_lowercase)
                    .collect()
            })
            .unwrap_or_default();

        let primary_smart = event
            .payload
            .get("smart_type")
            .or_else(|| event.payload.pointer("/raw/smart_type"))
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase)
            .or_else(|| smart_types.first().cloned());

        let effective_types: Vec<String> = if smart_types.is_empty() {
            primary_smart.iter().cloned().collect()
        } else {
            smart_types.clone()
        };

        // Run local Visual Recognition on every person / face / animal smart detection
        // (even when generic animal alerts are off so Sentinel still builds Visual Memory
        // and honors per-subject `always` / `quiet` / `mute` alert rules).
        let vision_det_kind = if is_smart {
            if effective_types.iter().any(|t| t == "person" || t == "face") {
                Some("person")
            } else if effective_types.iter().any(|t| t == "animal") {
                Some("animal")
            } else {
                None
            }
        } else {
            None
        };
        let vision_outcome = if let Some(vkind) = vision_det_kind {
            tokio::time::timeout(
                Duration::from_millis(1800),
                self.recognize_camera_event(event, vkind),
            )
            .await
            .ok()
            .flatten()
        } else {
            None
        };

        // If auto-matched to a known person/pet, apply their per-subject notification preference.
        let vision_force_alert = if let Some(ref vo) = vision_outcome
            && vo.status == "auto_matched"
            && let Some(ref mode) = vo.notify_mode
        {
            if crate::vision_recognition::should_suppress_push_for_notify_mode(
                mode,
                Self::current_local_hour(),
            ) {
                return;
            }
            mode == "always"
        } else {
            false
        };

        let allowed_smart_types: Vec<String> = if is_smart {
            effective_types
                .into_iter()
                .filter(|t| match t.as_str() {
                    "alrmsmoke" | "smoke" | "alrmcmonx" | "co" => true,
                    "person" | "face" => allow_person || vision_force_alert,
                    "package" => allow_package,
                    "vehicle" | "licenseplate" | "license_plate" => allow_vehicle,
                    "animal" => allow_animal || vision_force_alert,
                    other if other.starts_with("alrm") || other == "speak" || other == "bark" => {
                        allow_audio
                    }
                    "motion" => allow_motion,
                    _ => allow_motion,
                })
                .collect()
        } else {
            Vec::new()
        };

        if !is_ring {
            if is_motion_start {
                if !allow_motion {
                    return;
                }
            } else if is_smart && allowed_smart_types.is_empty() {
                return;
            }
        }

        // Dedupe/cooldown per camera:
        // - Doorbell rings ALWAYS fire immediately.
        // - Smart detections & motion share the configurable per-camera cooldown (default 90s),
        //   and generic motion is always suppressed if a smart detection fired recently.
        if !is_ring && let Some(rid) = event.resource_id {
            let map = CAMERA_PUSH_COOLDOWN.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
            let mut guard = map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let now = Instant::now();
            let cd = Duration::from_secs(cooldown_secs);
            if let Some(&(last_at, was_smart)) = guard.get(&rid) {
                let elapsed = now.saturating_duration_since(last_at);
                if is_motion_start {
                    if elapsed < cd.max(Duration::from_secs(90))
                        || (was_smart && elapsed < Duration::from_secs(120))
                    {
                        return;
                    }
                } else if is_smart && elapsed < cd {
                    return;
                }
            }
            guard.insert(rid, (now, is_smart));
        }

        // Respect household camera alert snooze (stored as { "<resource_id>": <epoch_ms> })
        if let Some(rid) = event.resource_id
            && let Ok(Some(snooze_map)) = self.store.get_preference("camera_alert_snooze").await
        {
            let now_ms = chrono::Utc::now().timestamp_millis();
            if let Some(until_ms) = snooze_map.get(rid.to_string()).and_then(Value::as_i64)
                && until_ms > now_ms
            {
                return;
            }
        }

        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| {
                if is_ring {
                    s.notify_doorbell
                } else {
                    s.notify_detections
                }
            })
            .collect();
        if targets.is_empty() {
            return;
        }

        let mut cam_name = event
            .payload
            .get("resource_name")
            .or_else(|| event.payload.get("camera_name"))
            .or_else(|| event.payload.get("camera"))
            .or_else(|| event.payload.pointer("/raw/camera"))
            .or_else(|| event.payload.get("name"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if cam_name.is_none()
            && let Some(rid) = event.resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            cam_name = Some(res.name);
        }
        let label = cam_name.unwrap_or_else(|| "Camera".to_string());

        let event_id = event
            .payload
            .get("event_id")
            .or_else(|| event.payload.pointer("/raw/event_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let signed_image = match event.resource_id {
            Some(rid) => pwa_service::sign_push_image_url(&self.store, rid, event_id, 600).await,
            None => None,
        };

        let format_smart_label = |raw: &str| -> String {
            match raw {
                "package" => "Package".to_string(),
                "person" => "Person".to_string(),
                "vehicle" => "Vehicle".to_string(),
                "animal" => "Animal".to_string(),
                "face" => "Face".to_string(),
                "licenseplate" | "license_plate" => "License Plate".to_string(),
                "alrmsmoke" | "smoke" => "Smoke Alarm".to_string(),
                "alrmcmonx" | "co" => "CO Alarm".to_string(),
                "alrmbabycry" => "Baby Crying".to_string(),
                "alrmbark" | "bark" => "Dog Barking".to_string(),
                "alrmspeak" | "speak" => "Speech".to_string(),
                "alrmcarhorn" => "Car Horn".to_string(),
                "alrmsiren" => "Siren".to_string(),
                "alrmglassbreak" => "Glass Break".to_string(),
                "motion" => "Motion".to_string(),
                other => {
                    let mut chars = other.chars();
                    match chars.next() {
                        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
                        None => "Activity".to_string(),
                    }
                }
            }
        };

        let event_ts_ms = event
            .payload
            .get("start_ms")
            .or_else(|| event.payload.get("start"))
            .or_else(|| event.payload.pointer("/raw/start_ms"))
            .or_else(|| event.payload.pointer("/raw/start"))
            .or_else(|| event.payload.get("last_ring"))
            .and_then(Value::as_i64)
            .filter(|&v| v > 1_000_000_000_000)
            .unwrap_or_else(|| event.timestamp.timestamp_millis());

        let deep_link_url = |mode: &str, include_ts: bool, push_action: Option<&str>| -> String {
            let Some(rid) = event.resource_id else {
                return "/security".to_string();
            };
            let mut url = format!("/security?camera={rid}&mode={mode}");
            if include_ts {
                url.push_str(&format!("&ts={event_ts_ms}"));
            }
            if let Some(eid) = event_id {
                let encoded: String = eid
                    .bytes()
                    .flat_map(|b| {
                        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                            vec![b as char]
                        } else {
                            format!("%{b:02X}").chars().collect()
                        }
                    })
                    .collect();
                if !encoded.is_empty() {
                    url.push_str(&format!("&event={encoded}"));
                }
            }
            if let Some(act) = push_action {
                url.push_str(&format!("&push_action={act}"));
            }
            url
        };

        let rid_str = event.resource_id.map(|r| r.to_string());

        let payload = if is_ring {
            let live_url = deep_link_url("live", false, None);
            let porch_url = deep_link_url("live", false, Some("porch_lights"));
            let snooze_url = deep_link_url("live", false, Some("snooze_30m"));
            PushNotificationPayload {
                title: format!("Doorbell · {label}"),
                body: format!("{label} is ringing. Tap to open live video and talk back."),
                url: live_url.clone(),
                tag: format!("sentinel-doorbell-{label}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some("doorbell.ring".into()),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "watch_live".into(),
                        title: "Watch Live".into(),
                        url: Some(live_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        } else if is_smart {
            let pick_primary = |types: &[String]| -> String {
                for priority in [
                    "alrmsmoke",
                    "smoke",
                    "alrmcmonx",
                    "co",
                    "package",
                    "person",
                    "face",
                    "vehicle",
                    "licenseplate",
                    "license_plate",
                    "animal",
                    "motion",
                ] {
                    if types.iter().any(|t| t == priority) {
                        return priority.to_string();
                    }
                }
                types
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "activity".to_string())
            };
            let primary_key = pick_primary(&allowed_smart_types);
            let primary_label = format_smart_label(&primary_key);
            let mut seen = BTreeSet::new();
            let all_labels: Vec<String> = allowed_smart_types
                .iter()
                .map(|t| format_smart_label(t))
                .filter(|l| seen.insert(l.clone()))
                .collect();
            let detail = if all_labels.is_empty() {
                primary_label.clone()
            } else {
                all_labels.join(" & ")
            };
            let clip_url = deep_link_url("timeline", true, None);
            let porch_url = deep_link_url("timeline", true, Some("porch_lights"));
            let snooze_url = deep_link_url("timeline", true, Some("snooze_30m"));
            let (notif_title, notif_body) = if let Some(ref vo) = vision_outcome
                && vo.status == "auto_matched"
                && let Some(ref subj_name) = vo.subject_name
            {
                let pct = (vo.confidence * 100.0).round() as u32;
                (
                    format!("{subj_name} · {label}"),
                    format!("{subj_name} spotted at {label} ({pct}% match). Tap to view clip."),
                )
            } else {
                (
                    format!("{primary_label} detected · {label}"),
                    format!("{detail} spotted at {label}. Tap to view clip."),
                )
            };
            PushNotificationPayload {
                title: notif_title,
                body: notif_body,
                url: clip_url.clone(),
                tag: format!("sentinel-detect-{label}-{primary_key}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some(format!("smart.{primary_key}")),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "view_clip".into(),
                        title: "View Clip".into(),
                        url: Some(clip_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        } else {
            let clip_url = deep_link_url("timeline", true, None);
            let porch_url = deep_link_url("timeline", true, Some("porch_lights"));
            let snooze_url = deep_link_url("timeline", true, Some("snooze_30m"));
            PushNotificationPayload {
                title: format!("Motion detected · {label}"),
                body: format!("Motion activity at {label}. Tap to view clip."),
                url: clip_url.clone(),
                tag: format!("sentinel-motion-{label}"),
                badge_increment: 1,
                image: signed_image,
                event_type: Some("motion.detected".into()),
                resource_id: rid_str,
                actions: vec![
                    PushNotificationAction {
                        action: "view_clip".into(),
                        title: "View Clip".into(),
                        url: Some(clip_url),
                    },
                    PushNotificationAction {
                        action: "porch_lights".into(),
                        title: "Porch Lights".into(),
                        url: Some(porch_url),
                    },
                    PushNotificationAction {
                        action: "snooze_30m".into(),
                        title: "Snooze 30m".into(),
                        url: Some(snooze_url),
                    },
                ],
            }
        };

        let _ =
            pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, &payload).await;
    }

    /// Sends a household-wide Web Push notification (e.g. house maintenance reminders or
    /// scheduled Daily Briefings) to every subscribed device that has push alerts enabled.
    pub async fn dispatch_household_push(&self, payload: &PushNotificationPayload) -> usize {
        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return 0;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| s.notify_doorbell || s.notify_detections)
            .collect();
        if targets.is_empty() {
            return 0;
        }
        match pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, payload).await {
            Ok(report) => report.delivered,
            Err(_) => 0,
        }
    }

    /// Sends a security Web Push notification to all admin users' subscribed devices
    /// (e.g. failed remote login attempts or brute-force lockouts), with per-IP cooldown.
    pub async fn notify_admin_failed_login(
        &self,
        username: &str,
        client_ip: Option<&str>,
        rate_limited: bool,
    ) {
        static AUTH_PUSH_COOLDOWN: std::sync::OnceLock<std::sync::Mutex<HashMap<String, Instant>>> =
            std::sync::OnceLock::new();

        let ip_label = client_ip.unwrap_or("unknown IP");
        let cooldown_key = format!(
            "{}:{}",
            ip_label,
            if rate_limited { "locked" } else { "fail" }
        );
        {
            let map = AUTH_PUSH_COOLDOWN.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
            let mut guard = map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let now = Instant::now();
            guard.retain(|_, ts| now.saturating_duration_since(*ts) < Duration::from_secs(300));
            if let Some(prev) = guard.get(&cooldown_key)
                && now.saturating_duration_since(*prev) < Duration::from_secs(60)
            {
                return;
            }
            guard.insert(cooldown_key, now);
        }

        let Ok(users) = self.store.list_admin_users().await else {
            return;
        };
        let admin_ids: HashSet<ActorId> = users
            .into_iter()
            .filter(|u| u.role_id == "admin")
            .map(|u| u.id)
            .collect();
        if admin_ids.is_empty() {
            return;
        }
        let Ok(all_subs) = self.store.list_push_subscriptions(None).await else {
            return;
        };
        let targets: Vec<PushSubscriptionRecord> = all_subs
            .into_iter()
            .filter(|s| admin_ids.contains(&s.user_id))
            .collect();
        if targets.is_empty() {
            return;
        }

        let clean_user = username.trim();
        let user_display = if clean_user.is_empty() {
            "unknown"
        } else {
            clean_user
        };
        let (title, body) = if rate_limited {
            (
                "Sentinel · Login Brute-Force Blocked".to_string(),
                format!("Repeated failed sign-ins for \"{user_display}\" blocked from {ip_label}."),
            )
        } else {
            (
                "Sentinel · Failed Sign-In Alert".to_string(),
                format!("Failed sign-in attempt for \"{user_display}\" from {ip_label}."),
            )
        };
        let payload = PushNotificationPayload {
            title,
            body,
            url: "/activity".into(),
            tag: format!("sentinel-auth-alert-{ip_label}"),
            badge_increment: 1,
            image: None,
            event_type: Some("auth.login_failed".into()),
            resource_id: None,
            actions: vec![],
        };
        let _ =
            pwa_service::dispatch_web_push(&self.store, &self.push_http, targets, &payload).await;
    }
}
