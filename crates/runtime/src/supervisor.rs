use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{Datelike, Timelike};
use rand::Rng;
use serde_json::json;
use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use sentinel_application::AppService;
use sentinel_automation::{
    AutomationEngine, ParsedSchedule, parse_schedule_expression, solar_event_local,
};
use sentinel_core::{
    ActorContext, AutomationTrigger, CapabilityKind, CommandRequest, CorrelationId, DomainEvent,
    IntegrationHealthStatus, IntegrationInstanceId, NormalizedLanClient, ResourceId,
    TaskLifecycleState,
};

#[derive(Debug, Clone)]
pub struct RuntimeConfig {
    pub homekit_enabled: bool,
    pub homekit_bridge_name: String,
    pub homekit_port: u16,
    pub event_retention_days: i64,
    pub audit_retention_days: i64,
    pub lan_discovery_enabled: bool,
}

/// First-class asynchronous household operating environment.
/// Owns task supervision, per-integration restart isolation, live state hydration,
/// automation execution, HomeKit bridging, retention pruning, and graceful shutdown.
pub struct RuntimeSupervisor {
    app: AppService,
    config: RuntimeConfig,
    cancel: CancellationToken,
    tasks: JoinSet<()>,
    integration_tokens: Arc<Mutex<HashMap<IntegrationInstanceId, CancellationToken>>>,
}

impl RuntimeSupervisor {
    #[must_use]
    pub fn new(app: AppService, config: RuntimeConfig, cancel: CancellationToken) -> Self {
        Self {
            app,
            config,
            cancel,
            tasks: JoinSet::new(),
            integration_tokens: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn start(&mut self) -> anyhow::Result<()> {
        if let Err(err) = self.app.ensure_default_weather_integration().await {
            tracing::warn!(error = %err, "Failed bootstrapping default weather integration");
        }
        self.app.hydrate_live_state().await?;

        // Attach the runtime Telemetry Bus sink to all registered providers and start
        // the bounded telemetry ingest forwarder + SQLite batch flusher.
        let ingest_tx = self.app.runtime().telemetry_ingest_sender();
        for provider in self.app.registry().providers() {
            provider.attach_telemetry_sink(ingest_tx.clone());
        }

        if let Some(mut ingest_rx) = self.app.runtime().take_telemetry_ingest_receiver() {
            let app_ing = self.app.clone();
            let cancel_ing = self.cancel.clone();
            self.tasks.spawn(async move {
                app_ing
                    .runtime()
                    .upsert_task(
                        "telemetry-ingest",
                        "telemetry-bus",
                        TaskLifecycleState::Running,
                        vec!["runtime-hub".into()],
                        None,
                        false,
                    )
                    .await;
                let mut batch = Vec::with_capacity(64);
                loop {
                    tokio::select! {
                        _ = cancel_ing.cancelled() => {
                            while let Ok(sample) = ingest_rx.try_recv() {
                                batch.push(sample);
                                if batch.len() >= 128 {
                                    app_ing.runtime().emit_telemetry_batch(std::mem::take(&mut batch));
                                }
                            }
                            if !batch.is_empty() {
                                app_ing.runtime().emit_telemetry_batch(std::mem::take(&mut batch));
                            }
                            break;
                        }
                        maybe_sample = ingest_rx.recv() => {
                            let Some(sample) = maybe_sample else { break };
                            batch.push(sample);
                            while batch.len() < 128 {
                                match ingest_rx.try_recv() {
                                    Ok(next) => batch.push(next),
                                    Err(_) => break,
                                }
                            }
                            app_ing.runtime().emit_telemetry_batch(std::mem::take(&mut batch));
                        }
                    }
                }
                app_ing
                    .runtime()
                    .upsert_task(
                        "telemetry-ingest",
                        "telemetry-bus",
                        TaskLifecycleState::Stopped,
                        vec![],
                        None,
                        false,
                    )
                    .await;
            });
        }

        if let Some(mut persist_rx) = self.app.runtime().take_telemetry_persist_receiver() {
            let app_tel = self.app.clone();
            let cancel_tel = self.cancel.clone();
            self.tasks.spawn(async move {
                app_tel
                    .runtime()
                    .upsert_task(
                        "telemetry-flusher",
                        "telemetry-bus",
                        TaskLifecycleState::Running,
                        vec!["storage".into()],
                        None,
                        false,
                    )
                    .await;
                let mut batch = Vec::with_capacity(128);
                let mut interval = tokio::time::interval(Duration::from_millis(500));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tokio::select! {
                        _ = cancel_tel.cancelled() => {
                            while let Ok(sample) = persist_rx.try_recv() {
                                batch.push(sample);
                                if batch.len() >= 128 {
                                    let to_write = std::mem::take(&mut batch);
                                    if let Ok(inserted) = app_tel.store().insert_telemetry_batch(to_write).await {
                                        app_tel.runtime().record_persisted_telemetry(inserted);
                                    }
                                }
                            }
                            if !batch.is_empty() {
                                let to_write = std::mem::take(&mut batch);
                                if let Ok(inserted) = app_tel.store().insert_telemetry_batch(to_write).await {
                                    app_tel.runtime().record_persisted_telemetry(inserted);
                                }
                            }
                            break;
                        }
                        maybe_sample = persist_rx.recv() => {
                            match maybe_sample {
                                Some(sample) => {
                                    batch.push(sample);
                                    while batch.len() < 128 {
                                        match persist_rx.try_recv() {
                                            Ok(next) => batch.push(next),
                                            Err(_) => break,
                                        }
                                    }
                                    if batch.len() >= 128 {
                                        let to_write = std::mem::take(&mut batch);
                                        match app_tel.store().insert_telemetry_batch(to_write).await {
                                            Ok(inserted) => app_tel.runtime().record_persisted_telemetry(inserted),
                                            Err(err) => tracing::warn!(error = %err, "Failed persisting telemetry batch"),
                                        }
                                    }
                                }
                                None => break,
                            }
                        }
                        _ = interval.tick() => {
                            if !batch.is_empty() {
                                let to_write = std::mem::take(&mut batch);
                                match app_tel.store().insert_telemetry_batch(to_write).await {
                                    Ok(inserted) => app_tel.runtime().record_persisted_telemetry(inserted),
                                    Err(err) => tracing::warn!(error = %err, "Failed flushing telemetry batch"),
                                }
                            }
                        }
                    }
                }
                app_tel
                    .runtime()
                    .upsert_task(
                        "telemetry-flusher",
                        "telemetry-bus",
                        TaskLifecycleState::Stopped,
                        vec![],
                        None,
                        false,
                    )
                    .await;
            });
        }

        // 1. Spawn supervised integration workers for all enabled integrations
        let integrations = self.app.store().list_integrations().await?;
        for inst in integrations.into_iter().filter(|i| i.enabled) {
            self.spawn_integration_worker(inst.id).await;
        }

        // 2. Spawn per-integration restart coordinator so integrations restart without restarting the runtime
        let app_rst = self.app.clone();
        let cancel_rst = self.cancel.clone();
        let tokens_rst = self.integration_tokens.clone();
        self.tasks.spawn(async move {
            app_rst
                .runtime()
                .upsert_task(
                    "integration-supervisor",
                    "coordinator",
                    TaskLifecycleState::Running,
                    vec!["storage".into()],
                    None,
                    false,
                )
                .await;
            let mut rx = app_rst.runtime().subscribe_restarts();
            loop {
                tokio::select! {
                    _ = cancel_rst.cancelled() => break,
                    res = rx.recv() => {
                        if let Ok(inst_id) = res {
                            if let Some(prev) = tokens_rst.lock().await.remove(&inst_id) {
                                prev.cancel();
                            }
                            if let Ok((inst, _)) = app_rst.store().get_integration_decrypted_config(inst_id).await
                                && inst.enabled
                            {
                                let child = cancel_rst.child_token();
                                tokens_rst.lock().await.insert(inst_id, child.clone());
                                let app_c = app_rst.clone();
                                tokio::spawn(async move {
                                    supervise_integration(app_c, inst_id, child).await;
                                });
                            }
                        }
                    }
                }
            }
            app_rst
                .runtime()
                .upsert_task(
                    "integration-supervisor",
                    "coordinator",
                    TaskLifecycleState::Stopped,
                    vec![],
                    None,
                    false,
                )
                .await;
        });

        // 3. Spawn automation event + schedule evaluator
        let app_auto = self.app.clone();
        let cancel_auto = self.cancel.clone();
        self.tasks.spawn(async move {
            run_automation_loop(app_auto, cancel_auto).await;
        });

        // 4. Spawn HomeKit HAP-IP bridge if enabled
        if self.config.homekit_enabled {
            let app_hk = self.app.clone();
            let hk = self.app.homekit().clone();
            hk.set_media_delegate(Arc::new(self.app.clone())).await;
            let hk_warm = hk.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                hk_warm.warm_camera_probes().await;
            });
            let name = self.config.homekit_bridge_name.clone();
            let port = self.config.homekit_port;
            let cancel_hk = self.cancel.clone();
            self.tasks.spawn(async move {
                app_hk
                    .runtime()
                    .upsert_task(
                        "homekit-bridge",
                        "protocol",
                        TaskLifecycleState::Running,
                        vec!["storage".into(), "mdns".into()],
                        None,
                        false,
                    )
                    .await;
                if let Err(err) = hk.run(name, port, cancel_hk).await {
                    tracing::error!(error = %err, "HomeKit bridge supervisor exited with error");
                    app_hk
                        .runtime()
                        .upsert_task(
                            "homekit-bridge",
                            "protocol",
                            TaskLifecycleState::Failed,
                            vec![],
                            Some(err.to_string()),
                            false,
                        )
                        .await;
                } else {
                    app_hk
                        .runtime()
                        .upsert_task(
                            "homekit-bridge",
                            "protocol",
                            TaskLifecycleState::Stopped,
                            vec![],
                            None,
                            false,
                        )
                        .await;
                }
            });
        }

        // 5. Spawn camera snapshot pre-warmer so camera wall thumbnails serve from RAM in <5ms
        let app_warm = self.app.clone();
        let cancel_warm = self.cancel.clone();
        self.tasks.spawn(async move {
            app_warm
                .runtime()
                .upsert_task(
                    "camera-snapshot-warmer",
                    "media",
                    TaskLifecycleState::Running,
                    vec!["integrations".into()],
                    None,
                    false,
                )
                .await;
            let sys_actor = ActorContext::system("snapshot-warmer");
            let mut interval = tokio::time::interval(Duration::from_secs(8));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Limit concurrency to 2 so UniFi Protect isn't hammered by 7 simultaneous force=true captures.
            let sem = Arc::new(tokio::sync::Semaphore::new(2));
            // Brief startup delay so integrations finish initial discovery
            tokio::select! {
                _ = cancel_warm.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            }
            loop {
                tokio::select! {
                    _ = cancel_warm.cancelled() => break,
                    _ = interval.tick() => {
                        if let Ok(resources) = app_warm.store().list_resources().await {
                            let mut set = JoinSet::new();
                            for r in resources
                                .into_iter()
                                .filter(|r| r.has_capability(CapabilityKind::Streamable))
                            {
                                let has_pkg = r.has_capability(CapabilityKind::MultiLens)
                                    || r.metadata
                                        .get("has_package_camera")
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(false);
                                let app_c = app_warm.clone();
                                let actor_c = sys_actor.clone();
                                let sem_c = sem.clone();
                                set.spawn(async move {
                                    let _permit = match sem_c.acquire_owned().await {
                                        Ok(p) => p,
                                        Err(_) => return,
                                    };
                                    let _ = app_c
                                        .fetch_resource_snapshot(&actor_c, r.id, Some("main"))
                                        .await;
                                    if has_pkg {
                                        let _ = app_c
                                            .fetch_resource_snapshot(&actor_c, r.id, Some("package"))
                                            .await;
                                    }
                                });
                            }
                            while set.join_next().await.is_some() {}
                        }
                    }
                }
            }
            app_warm
                .runtime()
                .upsert_task(
                    "camera-snapshot-warmer",
                    "media",
                    TaskLifecycleState::Stopped,
                    vec![],
                    None,
                    false,
                )
                .await;
        });

        // 6. Spawn timed Guest Wi-Fi auto-expiry monitor (checks every 30s)
        let app_guest = self.app.clone();
        let cancel_guest = self.cancel.clone();
        self.tasks.spawn(async move {
            app_guest
                .runtime()
                .upsert_task(
                    "guest-wifi-timer",
                    "network",
                    TaskLifecycleState::Running,
                    vec!["integrations".into(), "storage".into()],
                    None,
                    false,
                )
                .await;
            let sys_actor = ActorContext::system("guest-wifi-timer");
            let mut interval = tokio::time::interval(Duration::from_secs(30));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = cancel_guest.cancelled() => break,
                    _ = interval.tick() => {
                        check_and_expire_guest_wifi(&app_guest, &sys_actor).await;
                    }
                }
            }
            app_guest
                .runtime()
                .upsert_task(
                    "guest-wifi-timer",
                    "network",
                    TaskLifecycleState::Stopped,
                    vec![],
                    None,
                    false,
                )
                .await;
        });

        // 6b. Spawn ISP WAN & DNS health probe (measures Cloudflare/Google TCP RTT, DNS ms, PoE & clients every 60s)
        let app_wan = self.app.clone();
        let cancel_wan = self.cancel.clone();
        self.tasks.spawn(async move {
            app_wan
                .runtime()
                .upsert_task(
                    "wan-health-probe",
                    "network",
                    TaskLifecycleState::Running,
                    vec!["storage".into()],
                    None,
                    false,
                )
                .await;
            tokio::select! {
                _ = cancel_wan.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_secs(4)) => {}
            }
            let mut interval = tokio::time::interval(Duration::from_secs(60));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut prev_avg_ms: Option<f64> = None;
            loop {
                tokio::select! {
                    _ = cancel_wan.cancelled() => break,
                    _ = interval.tick() => {
                        let (cf_ms, gg_ms, dns_ms) = tokio::join!(
                            probe_tcp_ms("1.1.1.1:443"),
                            probe_tcp_ms("8.8.8.8:443"),
                            probe_dns_ms("cloudflare.com:443"),
                        );
                        let successes = usize::from(cf_ms.is_some()) + usize::from(gg_ms.is_some());
                        let status = match successes {
                            2 if dns_ms.is_some() => "up",
                            1 | 2 => "degraded",
                            _ => "down",
                        };
                        let avg_ms = match (cf_ms, gg_ms) {
                            (Some(a), Some(b)) => Some(((a + b) / 2.0 * 10.0).round() / 10.0),
                            (Some(a), None) | (None, Some(a)) => Some((a * 10.0).round() / 10.0),
                            (None, None) => None,
                        };
                        let jitter_ms = match (avg_ms, prev_avg_ms) {
                            (Some(cur), Some(prev)) => Some(((cur - prev).abs() * 10.0).round() / 10.0),
                            _ => Some(0.0),
                        };
                        if let Some(cur) = avg_ms {
                            prev_avg_ms = Some(cur);
                        }
                        let packet_loss_pct = match successes {
                            2 => 0.0,
                            1 => 50.0,
                            _ => 100.0,
                        };
                        let mut clients_total: i64 = 0;
                        let mut poe_total: f64 = 0.0;
                        if let Ok(resources) = app_wan.store().list_resources().await {
                            for r in resources
                                .into_iter()
                                .filter(|r| r.kind == sentinel_core::ResourceKind::NetworkDevice)
                            {
                                if let Some(c) = r.state.get("connected_clients").and_then(|v| v.as_i64()) {
                                    clients_total += c;
                                }
                                if let Some(w) = r
                                    .state
                                    .get("poe_power_w")
                                    .or_else(|| r.state.get("power_w"))
                                    .or_else(|| r.state.get("poe_watts"))
                                    .and_then(|v| v.as_f64())
                                {
                                    poe_total += w;
                                }
                            }
                        }
                        let payload = json!({
                            "status": status,
                            "cloudflare_ms": cf_ms.map(|v| (v * 10.0).round() / 10.0),
                            "google_ms": gg_ms.map(|v| (v * 10.0).round() / 10.0),
                            "avg_latency_ms": avg_ms,
                            "dns_ms": dns_ms.map(|v| (v * 10.0).round() / 10.0),
                            "jitter_ms": jitter_ms,
                            "packet_loss_pct": packet_loss_pct,
                            "clients": clients_total,
                            "poe_watts": (poe_total * 10.0).round() / 10.0,
                        });
                        app_wan
                            .events()
                            .publish(DomainEvent::new(
                                "network.wan_probe",
                                "wan-health-probe",
                                None,
                                payload,
                            ))
                            .await;
                    }
                }
            }
            app_wan
                .runtime()
                .upsert_task(
                    "wan-health-probe",
                    "network",
                    TaskLifecycleState::Stopped,
                    vec![],
                    None,
                    false,
                )
                .await;
        });

        // 7. Spawn retention pruner (runs hourly)
        let app_prune = self.app.clone();
        let ev_days = self.config.event_retention_days;
        let aud_days = self.config.audit_retention_days;
        let cancel_prune = self.cancel.clone();
        self.tasks.spawn(async move {
            app_prune
                .runtime()
                .upsert_task(
                    "retention-pruner",
                    "maintenance",
                    TaskLifecycleState::Running,
                    vec!["storage".into()],
                    None,
                    false,
                )
                .await;
            let mut interval = tokio::time::interval(Duration::from_secs(3600));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Delay initial maintenance pass briefly so boot & camera startup stay lock-free
            tokio::select! {
                _ = cancel_prune.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_secs(25)) => {}
            }
            loop {
                tokio::select! {
                    _ = cancel_prune.cancelled() => break,
                    _ = interval.tick() => {
                        // Ensure daily stats rollups capture recent telemetry before pruning raw rows.
                        let _ = app_prune.store().refresh_stats_rollups(false).await;
                        match app_prune.store().prune_retention(ev_days, aud_days).await {
                            Ok((e, a)) if e > 0 || a > 0 => {
                                tracing::info!(deleted_events = e, deleted_audits = a, "Pruned expired records");
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "Retention pruning failed");
                                app_prune
                                    .runtime()
                                    .record_error("retention-pruner".into(), err.to_string())
                                    .await;
                            }
                            _ => {}
                        }
                        match app_prune.store().downsample_and_prune_telemetry(7, 90).await {
                            Ok((downsampled, pruned)) if downsampled > 0 || pruned > 0 => {
                                tracing::info!(
                                    downsampled_telemetry = downsampled,
                                    pruned_telemetry = pruned,
                                    "Downsampled and pruned telemetry samples"
                                );
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "Telemetry downsampling/pruning failed");
                            }
                            _ => {}
                        }
                        match app_prune
                            .store()
                            .prune_historical_tables_batched(14, ev_days.min(30), 30, 30, 7)
                            .await
                        {
                            Ok(rep)
                                if rep.telemetry_points_deleted > 0
                                    || rep.domain_events_deleted > 0
                                    || rep.house_observations_deleted > 0
                                    || rep.triage_briefs_deleted > 0
                                    || rep.expired_pending_actions_deleted > 0 =>
                            {
                                tracing::info!(
                                    telemetry = rep.telemetry_points_deleted,
                                    events = rep.domain_events_deleted,
                                    observations = rep.house_observations_deleted,
                                    triage = rep.triage_briefs_deleted,
                                    pending = rep.expired_pending_actions_deleted,
                                    "Pruned bounded historical batches"
                                );
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "Bounded historical retention prune failed");
                            }
                            _ => {}
                        }
                        if let Err(err) = app_prune.store().database().checkpoint_wal().await {
                            tracing::warn!(error = %err, "SQLite WAL checkpoint failed");
                        }
                        let backup_dir = app_prune.store().database().data_dir().join("backups");
                        match app_prune
                            .store()
                            .database()
                            .ensure_daily_backup(backup_dir, 14)
                            .await
                        {
                            Ok(Some(path)) => {
                                tracing::info!(backup = %path.display(), "Created automated daily SQLite backup");
                                app_prune.maybe_run_daily_nas_backup(path).await;
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "Automated daily SQLite backup failed");
                            }
                            Ok(None) => {}
                        }
                        app_prune.maybe_dispatch_maintenance_reminders().await;
                    }
                }
            }
            app_prune
                .runtime()
                .upsert_task(
                    "retention-pruner",
                    "maintenance",
                    TaskLifecycleState::Stopped,
                    vec![],
                    None,
                    false,
                )
                .await;
        });

        // 6. Spawn supervised RSS/Atom feed aggregator (bounded concurrency, ETag/Last-Modified)
        let app_rss = self.app.clone();
        let cancel_rss = self.cancel.clone();
        self.tasks.spawn(async move {
            run_rss_aggregator_loop(app_rss, cancel_rss).await;
        });

        // 7. Spawn supervised opt-in application health monitor (HTTP/TCP with SSRF guard)
        let app_health = self.app.clone();
        let cancel_health = self.cancel.clone();
        self.tasks.spawn(async move {
            run_app_health_monitor_loop(app_health, cancel_health).await;
        });

        // 8. Spawn continuous intelligent LAN auto-discovery (disabled in public Demo Mode so host LAN is never probed)
        if self.config.lan_discovery_enabled {
            let app_disc = self.app.clone();
            let cancel_disc = self.cancel.clone();
            self.tasks.spawn(async move {
                crate::discovery::run_lan_discovery_loop(app_disc, cancel_disc).await;
            });
        }

        // 9. Spawn Circadian Adaptive Lighting (Hue + LIFX) & Scheduled Daily Briefing Push loop
        let app_circ = self.app.clone();
        let cancel_circ = self.cancel.clone();
        self.tasks.spawn(async move {
            run_adaptive_and_briefing_loop(app_circ, cancel_circ).await;
        });

        // 10. Spawn Event-Driven Autonomous Triage Runner (strictly read-only, rate-limited)
        let app_triage = self.app.clone();
        let cancel_triage = self.cancel.clone();
        self.tasks.spawn(async move {
            run_autonomous_triage_loop(app_triage, cancel_triage).await;
        });

        Ok(())
    }

    pub async fn spawn_integration_worker(&mut self, instance_id: IntegrationInstanceId) {
        let child = self.cancel.child_token();
        self.integration_tokens
            .lock()
            .await
            .insert(instance_id, child.clone());
        let app = self.app.clone();
        self.tasks.spawn(async move {
            supervise_integration(app, instance_id, child).await;
        });
    }

    pub async fn shutdown(mut self) {
        self.cancel.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(10), async {
            while self.tasks.join_next().await.is_some() {}
        })
        .await;
    }
}

async fn supervise_integration(
    app: AppService,
    instance_id: IntegrationInstanceId,
    cancel: CancellationToken,
) {
    let mut attempt: u32 = 0;
    let task_name = format!("integration:{instance_id}");
    loop {
        if cancel.is_cancelled() {
            break;
        }
        let Ok((inst, config)) = app
            .store()
            .get_integration_decrypted_config(instance_id)
            .await
        else {
            break;
        };
        if !inst.enabled {
            app.runtime()
                .upsert_task(
                    &task_name,
                    &inst.provider_key,
                    TaskLifecycleState::Stopped,
                    vec!["storage".into()],
                    None,
                    false,
                )
                .await;
            break;
        }
        let Some(provider) = app.registry().get(&inst.provider_key) else {
            tracing::error!(provider = %inst.provider_key, "Provider not registered");
            break;
        };

        app.runtime()
            .upsert_task(
                &task_name,
                &inst.provider_key,
                TaskLifecycleState::Starting,
                vec!["storage".into(), "event-bus".into()],
                None,
                attempt > 0,
            )
            .await;

        if let Err(err) = app.sync_integration_instance(instance_id).await {
            attempt = attempt.saturating_add(1);
            let delay = backoff_with_jitter(attempt);
            app.runtime()
                .upsert_task(
                    &task_name,
                    &inst.provider_key,
                    TaskLifecycleState::Degraded,
                    vec!["storage".into(), "event-bus".into()],
                    Some(err.to_string()),
                    false,
                )
                .await;
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(delay) => continue,
            }
        }
        attempt = 0;

        app.runtime()
            .upsert_task(
                &task_name,
                &inst.provider_key,
                TaskLifecycleState::Running,
                vec!["storage".into(), "event-bus".into()],
                None,
                false,
            )
            .await;

        let (tx, mut rx) = mpsc::channel(128);
        let sub_cancel = cancel.child_token();
        let sub_cancel_task = sub_cancel.clone();
        let prov_clone = provider.clone();
        let cfg_clone = config.clone();

        let sub_handle = tokio::spawn(async move {
            prov_clone
                .subscribe_events(instance_id, &cfg_clone, tx, sub_cancel_task)
                .await
        });

        let provider_source = format!("integration:{}", inst.provider_key);
        while let Some(ev) = rx.recv().await {
            let matched_resource = match ev.external_resource_id.as_deref() {
                Some(ext) => app
                    .store()
                    .find_resource_by_external_id(instance_id, ext.to_string())
                    .await
                    .ok()
                    .flatten(),
                None => None,
            };
            let is_ephemeral_telemetry = ev.event_type == "network.telemetry_updated";
            let mut payload = ev.payload;
            if is_ephemeral_telemetry {
                let lan_clients = provider.extract_lan_clients(&[]);
                if !lan_clients.is_empty() {
                    app.runtime()
                        .update_lan_clients(instance_id.as_uuid(), lan_clients);
                    let merged_lan_clients = app.runtime().list_lan_clients();
                    app.registry().broadcast_lan_clients(&merged_lan_clients);
                }
            }
            if let Some(ref res) = matched_resource
                && let Some(patch) = ev.state_patch
            {
                let prev = if is_ephemeral_telemetry {
                    serde_json::Value::Null
                } else {
                    res.state.clone()
                };
                if let Ok(updated) = app
                    .store()
                    .update_resource_state(res.id, patch.clone(), ev.health)
                    .await
                {
                    let ip_changed = res.state.get("ip") != updated.state.get("ip");
                    app.runtime()
                        .record_observed_resource(&updated, None, true)
                        .await;
                    let samples = sentinel_application::extract_resource_telemetry_samples(
                        &inst.provider_key,
                        &updated,
                    );
                    if !samples.is_empty() {
                        app.runtime().emit_telemetry_batch(samples);
                    }
                    app.sync_light_group_coherence(&updated, &patch, None, false)
                        .await;
                    app.bridge_resource_to_house_telemetry(&updated).await;
                    app.homekit()
                        .notify_resource_event(res.id, &ev.event_type, &updated.state)
                        .await;
                    // If a managed device appeared on a new DHCP/VLAN IP, refresh any
                    // network gateway integration in the background so VLAN/Wi-Fi metadata updates.
                    if ip_changed {
                        let app_bg = app.clone();
                        tokio::spawn(async move {
                            let gateway_instances: HashSet<IntegrationInstanceId> = app_bg
                                .store()
                                .list_resources()
                                .await
                                .map(|resources| {
                                    resources
                                        .into_iter()
                                        .filter(|r| {
                                            r.has_capability(CapabilityKind::NetworkGateway)
                                        })
                                        .map(|r| r.integration_instance_id)
                                        .collect()
                                })
                                .unwrap_or_default();
                            if let Ok(instances) = app_bg.store().list_integrations().await {
                                for other in instances {
                                    if other.enabled
                                        && (other.provider_key == "unifi_network"
                                            || gateway_instances.contains(&other.id))
                                    {
                                        let _ = app_bg.sync_integration_instance(other.id).await;
                                    }
                                }
                            }
                        });
                    }
                }
                if !is_ephemeral_telemetry {
                    payload = json!({
                        "raw": payload,
                        "state_patch": patch,
                        "previous_state": prev,
                    });
                }
            }
            let domain_ev = DomainEvent::new(
                ev.event_type,
                provider_source.clone(),
                matched_resource.map(|r| r.id),
                payload,
            );
            let domain_ev = if is_ephemeral_telemetry {
                domain_ev.ephemeral()
            } else {
                domain_ev
            };
            app.events().publish(domain_ev).await;
        }

        sub_cancel.cancel();
        let res = sub_handle.await;
        if cancel.is_cancelled() {
            break;
        }
        attempt = attempt.saturating_add(1);
        let err_msg = match res {
            Ok(Err(e)) => e.to_string(),
            Err(e) => e.to_string(),
            Ok(Ok(())) => "stream ended unexpectedly".to_string(),
        };
        let _ = app
            .store()
            .update_integration_health(
                instance_id,
                IntegrationHealthStatus::Reconnecting,
                Some(err_msg.clone()),
                attempt,
                false,
            )
            .await;
        app.runtime()
            .emit_integration_lifecycle(
                instance_id,
                IntegrationHealthStatus::Reconnecting,
                attempt,
                Some(err_msg.clone()),
            )
            .await;
        app.runtime()
            .upsert_task(
                &task_name,
                &inst.provider_key,
                TaskLifecycleState::Restarting,
                vec!["storage".into(), "event-bus".into()],
                Some(err_msg),
                true,
            )
            .await;
        let delay = backoff_with_jitter(attempt);
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(delay) => {}
        }
    }

    app.runtime()
        .upsert_task(
            &task_name,
            "integration",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

async fn run_automation_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "automation-engine",
            "automation",
            TaskLifecycleState::Running,
            vec!["event-bus".into(), "command-bus".into()],
            None,
            false,
        )
        .await;

    let mut rx = app.events().subscribe();
    let mut schedule_tick = tokio::time::interval(Duration::from_secs(15));
    let mut last_scheduled: HashMap<String, Instant> = HashMap::new();
    let mut presence_tracker = PresenceTracker::default();

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            received = rx.recv() => {
                match received {
                    Ok(event) => {
                        if event.event_type == "network.telemetry_updated" {
                            let lan_clients = app.runtime().list_lan_clients();
                            if !lan_clients.is_empty() {
                                presence_tracker
                                    .update_from_lan_clients(&app, &lan_clients)
                                    .await;
                            }
                        }
                        let Ok(defs) = app.store().list_automations().await else { continue };
                        for def in defs {
                            if AutomationEngine::matches_event(&def, &event) {
                                let run = app.automation_engine().execute(&def, Some(&event), false, &app).await;
                                let _ = app.store().save_automation_run(&run).await;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(skipped, "Automation subscriber lagged behind event bus");
                        for _ in 0..skipped {
                            app.runtime().record_dropped_message();
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = schedule_tick.tick() => {
                let Ok(defs) = app.store().list_automations().await else { continue };
                let now_utc = chrono::Utc::now();
                let now_local = chrono::Local::now();
                let local_weekday = now_local.weekday().num_days_from_monday() as u8;
                let mut cached_coords: Option<Option<(f64, f64)>> = None;
                for def in defs.into_iter().filter(|d| d.enabled) {
                    for trigger in &def.triggers {
                        if let AutomationTrigger::Schedule { expression } = trigger
                            && let Some(sched) = parse_schedule_expression(expression)
                        {
                            let key = format!("{}:{expression}", def.id);
                            let should_fire = match sched {
                                ParsedSchedule::EverySeconds(secs) => last_scheduled
                                    .get(&key)
                                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(secs)),
                                ParsedSchedule::DailyUtc { hour, minute } => {
                                    now_utc.hour() == hour
                                        && now_utc.minute() == minute
                                        && last_scheduled
                                            .get(&key)
                                            .is_none_or(|t| t.elapsed() >= Duration::from_secs(90))
                                }
                                ParsedSchedule::DailyLocal { hour, minute, days } => {
                                    let day_ok = days.is_empty() || days.contains(&local_weekday);
                                    day_ok
                                        && now_local.hour() == hour
                                        && now_local.minute() == minute
                                        && last_scheduled
                                            .get(&key)
                                            .is_none_or(|t| t.elapsed() >= Duration::from_secs(90))
                                }
                                ParsedSchedule::Solar {
                                    event,
                                    offset_minutes,
                                    days,
                                } => {
                                    let day_ok = days.is_empty() || days.contains(&local_weekday);
                                    if !day_ok {
                                        false
                                    } else {
                                        let maybe_coords = match cached_coords {
                                            Some(c) => c,
                                            None => {
                                                let coords = load_home_coordinates(&app).await;
                                                cached_coords = Some(coords);
                                                coords
                                            }
                                        };
                                        if let Some((lat, lon)) = maybe_coords {
                                            solar_event_local(
                                                now_local.date_naive(),
                                                lat,
                                                lon,
                                                event,
                                                offset_minutes,
                                            )
                                            .is_some_and(|target| {
                                                now_local.hour() == target.hour()
                                                    && now_local.minute() == target.minute()
                                                    && last_scheduled.get(&key).is_none_or(|t| {
                                                        t.elapsed() >= Duration::from_secs(90)
                                                    })
                                            })
                                        } else {
                                            false
                                        }
                                    }
                                }
                            };
                            if should_fire {
                                last_scheduled.insert(key, Instant::now());
                                let run = app.automation_engine().execute(&def, None, false, &app).await;
                                let _ = app.store().save_automation_run(&run).await;
                            }
                        }
                    }
                }
            }
        }
    }

    app.runtime()
        .upsert_task(
            "automation-engine",
            "automation",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

async fn run_rss_aggregator_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "rss-aggregator",
            "launcher",
            TaskLifecycleState::Running,
            vec!["storage".into(), "event-bus".into()],
            None,
            false,
        )
        .await;

    let mut tick = tokio::time::interval(Duration::from_secs(60));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tick.tick() => {
                let Ok(feeds) = app.store().list_feed_subscriptions().await else { continue };
                let now = chrono::Utc::now();
                let due: Vec<_> = feeds
                    .into_iter()
                    .filter(|f| {
                        f.last_fetched_at.is_none_or(|ts| {
                            let backoff = 1i64 << f.consecutive_errors.clamp(0, 5);
                            let interval = (f.refresh_interval_secs.clamp(60, 86_400) * backoff)
                                .min(86_400);
                            (now - ts).num_seconds() >= interval
                        })
                    })
                    .take(6)
                    .collect();

                for feed in due {
                    if cancel.is_cancelled() {
                        break;
                    }
                    if let Err(err) = app.refresh_feed_by_id(&feed.id).await {
                        tracing::debug!(feed_id = %feed.id, error = %err, "Scheduled RSS refresh failed");
                    }
                }
            }
        }
    }

    app.runtime()
        .upsert_task(
            "rss-aggregator",
            "launcher",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

async fn run_app_health_monitor_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "app-health-monitor",
            "launcher",
            TaskLifecycleState::Running,
            vec!["storage".into(), "event-bus".into()],
            None,
            false,
        )
        .await;

    let mut tick = tokio::time::interval(Duration::from_secs(30));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_checked: HashMap<String, Instant> = HashMap::new();

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tick.tick() => {
                let Ok(apps) = app.store().list_launcher_apps(false).await else { continue };
                let due: Vec<_> = apps
                    .into_iter()
                    .filter(|a| {
                        a.resource_id.is_none()
                            && a.health_check.as_ref().is_some_and(|hc| {
                                hc.enabled
                                    && last_checked.get(&a.id).is_none_or(|t| {
                                        t.elapsed()
                                            >= Duration::from_secs(
                                                hc.interval_secs.clamp(30, 3600),
                                            )
                                    })
                            })
                    })
                    .take(8)
                    .collect();

                for app_item in due {
                    if cancel.is_cancelled() {
                        break;
                    }
                    last_checked.insert(app_item.id.clone(), Instant::now());
                    if let Err(err) = app.probe_and_record_app_health(&app_item).await {
                        tracing::debug!(app_id = %app_item.id, error = %err, "App health probe error");
                    }
                }
            }
        }
    }

    app.runtime()
        .upsert_task(
            "app-health-monitor",
            "launcher",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

#[derive(Default)]
struct PresenceTracker {
    last_seen_instant: HashMap<String, Instant>,
    last_seen_iso: HashMap<String, String>,
    member_home: HashMap<String, bool>,
    everyone_away: Option<bool>,
    last_snapshot: Option<serde_json::Value>,
}

impl PresenceTracker {
    async fn update_from_lan_clients(&mut self, app: &AppService, clients: &[NormalizedLanClient]) {
        let Ok(Some(pref)) = app.store().get_preference("household_presence").await else {
            return;
        };
        let Some(members) = pref.get("members").and_then(serde_json::Value::as_array) else {
            return;
        };
        if members.is_empty() {
            return;
        }
        let grace_mins = pref
            .get("grace_minutes")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(3)
            .clamp(1, 30);
        let grace = Duration::from_secs(grace_mins * 60);

        let connected_macs: HashSet<String> = clients
            .iter()
            .map(|c| c.mac.trim().to_ascii_lowercase())
            .filter(|m| !m.is_empty())
            .collect();

        let now = Instant::now();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut state_entries = Vec::with_capacity(members.len());
        let mut home_count = 0usize;
        let mut arrived_names = Vec::new();
        let mut departed_names = Vec::new();

        for m in members {
            let Some(mac_raw) = m.get("mac").and_then(serde_json::Value::as_str) else {
                continue;
            };
            let mac = mac_raw.trim().to_ascii_lowercase();
            if mac.is_empty() {
                continue;
            }
            let name = m
                .get("name")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Member")
                .to_string();

            let seen_now = connected_macs.contains(&mac);
            if seen_now {
                self.last_seen_instant.insert(mac.clone(), now);
                self.last_seen_iso.insert(mac.clone(), now_iso.clone());
            }

            let is_home = seen_now
                || self
                    .last_seen_instant
                    .get(&mac)
                    .is_some_and(|t| now.saturating_duration_since(*t) < grace);

            if is_home {
                home_count += 1;
            }

            if let Some(prev) = self.member_home.insert(mac.clone(), is_home)
                && prev != is_home
            {
                if is_home {
                    arrived_names.push((name.clone(), mac.clone()));
                } else {
                    departed_names.push((name.clone(), mac.clone()));
                }
            }

            state_entries.push(json!({
                "name": name,
                "mac": mac,
                "home": is_home,
                "last_seen_at": self.last_seen_iso.get(&mac).cloned(),
            }));
        }

        let total_count = state_entries.len();
        if total_count == 0 {
            return;
        }

        for (name, mac) in &arrived_names {
            app.events()
                .publish(DomainEvent::new(
                    "presence.member_home",
                    "presence",
                    None,
                    json!({ "member": name, "mac": mac }),
                ))
                .await;
        }
        for (name, mac) in &departed_names {
            app.events()
                .publish(DomainEvent::new(
                    "presence.member_away",
                    "presence",
                    None,
                    json!({ "member": name, "mac": mac }),
                ))
                .await;
        }

        let now_everyone_away = home_count == 0;
        if let Some(prev_away) = self.everyone_away
            && prev_away != now_everyone_away
        {
            if now_everyone_away {
                app.events()
                    .publish(DomainEvent::new(
                        "presence.everyone_away",
                        "presence",
                        None,
                        json!({ "home_count": 0, "total_count": total_count }),
                    ))
                    .await;
            } else {
                let who = arrived_names
                    .first()
                    .map(|(n, _)| n.as_str())
                    .unwrap_or("Someone");
                app.events()
                    .publish(DomainEvent::new(
                        "presence.someone_home",
                        "presence",
                        None,
                        json!({ "member": who, "home_count": home_count, "total_count": total_count }),
                    ))
                    .await;
            }
        }
        self.everyone_away = Some(now_everyone_away);

        let snapshot = json!({
            "members": state_entries,
            "home_count": home_count,
            "total_count": total_count,
            "occupied": !now_everyone_away,
        });
        if self.last_snapshot.as_ref() != Some(&snapshot) {
            self.last_snapshot = Some(snapshot.clone());
            let _ = app
                .store()
                .set_preference("household_presence_state".to_string(), snapshot)
                .await;
        }
    }
}

async fn check_and_expire_guest_wifi(app: &AppService, actor: &ActorContext) {
    const WORDS: &[&str] = &[
        "Cedar", "Harbor", "Maple", "Summit", "Meadow", "River", "Lantern", "Pine", "Pebble",
        "Breeze", "Willow", "Canyon", "Cove", "Birch", "Beacon", "Brook",
    ];
    let Ok(Some(pref)) = app.store().get_preference("guest_wifi_schedule").await else {
        return;
    };
    if pref.get("enabled").and_then(|v| v.as_bool()) != Some(true) {
        return;
    }
    let Some(expires_at_ms) = pref.get("expires_at_ms").and_then(|v| v.as_i64()) else {
        return;
    };
    let now_ms = chrono::Utc::now().timestamp_millis();
    if now_ms < expires_at_ms {
        return;
    }
    let Some(rid_str) = pref.get("resource_id").and_then(|v| v.as_str()) else {
        return;
    };
    let Ok(resource_id) = rid_str.parse::<ResourceId>() else {
        return;
    };
    let Some(wlan_id) = pref
        .get("wlan_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return;
    };
    let wlan_name = pref
        .get("wlan_name")
        .and_then(|v| v.as_str())
        .unwrap_or("Guest Wi-Fi");
    let rotate_on_expire = pref
        .get("rotate_on_expire")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    tracing::info!(
        wlan = wlan_name,
        rotate_on_expire,
        "Guest Wi-Fi timer expired — disabling guest SSID"
    );

    let disable_res = app
        .execute_command(
            actor,
            CommandRequest {
                command_name: "network.set_wlan_enabled".into(),
                resource_id: Some(resource_id),
                input: json!({ "wlan_id": wlan_id, "enabled": false }),
                idempotency_key: None,
                correlation_id: CorrelationId::new(),
                deadline_ms: Some(15_000),
                confirmation_token: None,
            },
        )
        .await;

    if let Err(err) = disable_res {
        tracing::warn!(error = %err, wlan = wlan_name, "Failed disabling expired Guest Wi-Fi");
        return;
    }

    if rotate_on_expire {
        let next_pass = {
            let mut rng = rand::rng();
            let w1 = WORDS[rng.random_range(0..WORDS.len())];
            let mut w2 = WORDS[rng.random_range(0..WORDS.len())];
            if w2 == w1 {
                w2 = "Harbor";
            }
            let num: u16 = rng.random_range(1000..9999);
            format!("{w1}-{w2}-{num}")
        };
        if let Err(err) = app
            .execute_command(
                actor,
                CommandRequest {
                    command_name: "network.set_wlan_passphrase".into(),
                    resource_id: Some(resource_id),
                    input: json!({ "wlan_id": wlan_id, "passphrase": next_pass }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(15_000),
                    confirmation_token: None,
                },
            )
            .await
        {
            tracing::warn!(error = %err, wlan = wlan_name, "Failed rotating passphrase on Guest Wi-Fi expiry");
        }
    }

    let _ = app
        .store()
        .set_preference(
            "guest_wifi_schedule".to_string(),
            json!({
                "enabled": false,
                "resource_id": rid_str,
                "wlan_id": wlan_id,
                "wlan_name": wlan_name,
                "expires_at_ms": null,
                "rotate_on_expire": rotate_on_expire,
                "last_expired_at_ms": now_ms,
            }),
        )
        .await;
}

async fn load_home_coordinates(app: &AppService) -> Option<(f64, f64)> {
    if let Ok(Some(pref)) = app.store().get_preference("home_location").await
        && let (Some(lat), Some(lon)) = (
            pref.get("latitude").and_then(serde_json::Value::as_f64),
            pref.get("longitude").and_then(serde_json::Value::as_f64),
        )
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
    {
        return Some((lat, lon));
    }
    None
}

fn backoff_with_jitter(attempt: u32) -> Duration {
    let exp = 2u64.saturating_pow(attempt.min(6));
    let base_ms = (exp * 1000).min(60_000);
    let jitter_ms: u64 = rand::rng().random_range(0..=500);
    Duration::from_millis(base_ms + jitter_ms)
}

async fn run_adaptive_and_briefing_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "adaptive-lighting-and-briefing",
            "intelligence",
            TaskLifecycleState::Running,
            vec!["integrations".into(), "storage".into()],
            None,
            false,
        )
        .await;

    // Brief startup delay so lighting integrations hydrate initial state first
    tokio::select! {
        _ = cancel.cancelled() => return,
        _ = tokio::time::sleep(Duration::from_secs(12)) => {}
    }

    let mut interval = tokio::time::interval(Duration::from_secs(60));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = interval.tick() => {
                let report = app.run_adaptive_lighting_pass(false).await;
                if report.updated > 0 {
                    tracing::debug!(
                        updated = report.updated,
                        kelvin = report.kelvin,
                        brightness = report.brightness,
                        "Applied circadian adaptive lighting pass"
                    );
                }
                maybe_dispatch_scheduled_briefing(&app).await;
            }
        }
    }

    app.runtime()
        .upsert_task(
            "adaptive-lighting-and-briefing",
            "intelligence",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

async fn maybe_dispatch_scheduled_briefing(app: &AppService) {
    let Ok(Some(mut pref)) = app.store().get_preference("briefing.schedule_v1").await else {
        return;
    };
    let enabled = pref
        .get("enabled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !enabled {
        return;
    }
    let morning_enabled = pref
        .get("morning_enabled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let evening_enabled = pref
        .get("evening_enabled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let morning_hour = pref
        .get("morning_hour")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(7) as u32;
    let evening_hour = pref
        .get("evening_hour")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(20) as u32;
    let last_slot = pref
        .get("last_sent_slot")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");

    let now_local = chrono::Local::now();
    let hour = now_local.hour();
    let day_str = now_local.format("%Y-%m-%d").to_string();

    let slot_opt = if morning_enabled && hour == morning_hour {
        Some((format!("{day_str}-morning"), "Morning Home Briefing"))
    } else if evening_enabled && hour == evening_hour {
        Some((format!("{day_str}-evening"), "Evening Home Briefing"))
    } else {
        None
    };

    let Some((slot_key, title)) = slot_opt else {
        return;
    };
    if last_slot == slot_key {
        return;
    }

    // Compile crisp digest summary directly from store
    let resources = app.store().list_resources().await.unwrap_or_default();
    let offline = resources
        .iter()
        .filter(|r| {
            r.health == sentinel_core::ResourceHealth::Unreachable
                || r.state
                    .get("reachable")
                    .and_then(serde_json::Value::as_bool)
                    == Some(false)
        })
        .count();
    let unread_rss = app
        .store()
        .list_feed_articles(None, true, false, None, 200)
        .await
        .map(|v| v.len())
        .unwrap_or(0);
    let cutoff = chrono::Utc::now() - chrono::Duration::hours(12);
    let events = app
        .store()
        .list_events(None, None, 200)
        .await
        .unwrap_or_default();
    let detections = events
        .iter()
        .filter(|e| {
            e.timestamp >= cutoff
                && matches!(e.event_type.as_str(), "smart.detected" | "doorbell.ring")
        })
        .count();
    let temp_part = resources
        .iter()
        .find(|r| r.kind == sentinel_core::ResourceKind::Thermostat)
        .and_then(|r| {
            r.state
                .get("current_temp_f")
                .and_then(serde_json::Value::as_f64)
        })
        .map(|t| format!(" · {t:.0}°F indoors"))
        .unwrap_or_default();
    let status_part = if offline == 0 {
        format!("All {} devices online", resources.len())
    } else {
        format!("{offline} device(s) offline")
    };
    let body =
        format!("{status_part} · {detections} camera alerts{temp_part} · {unread_rss} unread RSS");

    let payload = sentinel_application::PushNotificationPayload {
        title: title.to_string(),
        body,
        url: "/".into(),
        tag: format!("sentinel-briefing-{slot_key}"),
        badge_increment: 0,
        image: None,
        event_type: Some("briefing.daily".into()),
        resource_id: None,
        actions: vec![
            sentinel_application::PushNotificationAction {
                action: "open_home".into(),
                title: "Open Briefing".into(),
                url: Some("/".into()),
            },
            sentinel_application::PushNotificationAction {
                action: "open_reader".into(),
                title: "Read RSS".into(),
                url: Some("/reader".into()),
            },
        ],
    };
    let delivered = app.dispatch_household_push(&payload).await;
    if let Some(obj) = pref.as_object_mut() {
        obj.insert("last_sent_slot".into(), json!(slot_key));
    }
    let _ = app
        .store()
        .set_preference("briefing.schedule_v1".to_string(), pref)
        .await;
    tracing::info!(
        slot = slot_key,
        delivered,
        "Dispatched scheduled daily home briefing"
    );
}

async fn probe_tcp_ms(addr: &str) -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(addr)).await {
        Ok(Ok(stream)) => {
            drop(stream);
            Some(start.elapsed().as_secs_f64() * 1000.0)
        }
        _ => None,
    }
}

async fn probe_dns_ms(host_port: &str) -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host(host_port)).await {
        Ok(Ok(mut addrs)) => addrs.next().map(|_| start.elapsed().as_secs_f64() * 1000.0),
        _ => None,
    }
}

/// Bounded, rate-limited event-driven autonomous triage runner subscribed to the Main Bus:
/// reacts to uptime state transitions, quiet-hour priority smart detections, and periodic
/// Prometheus/NUT UPS + Loki log-volume spike anomalies without ever executing mutations.
async fn run_autonomous_triage_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "autonomous-triage",
            "ai-agent",
            TaskLifecycleState::Running,
            vec!["event-bus".into(), "storage".into()],
            None,
            false,
        )
        .await;

    let mut rx = app.runtime().subscribe_signals();
    let mut poll_interval = tokio::time::interval(Duration::from_secs(600));
    poll_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    // Wait briefly after startup so integrations & uptime monitors complete initial sync
    tokio::select! {
        _ = cancel.cancelled() => return,
        _ = tokio::time::sleep(Duration::from_secs(45)) => {}
    }

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = poll_interval.tick() => {
                app.run_scheduled_triage_poll().await;
            }
            signal = rx.recv() => {
                let Ok(sentinel_application::runtime_state::RuntimeSignal::Event { event, .. }) = signal else {
                    continue;
                };
                let et = event.event_type.as_str();
                match et {
                    "uptime.monitor.down" | "uptime.monitor.recovered" => {
                        let name = event
                            .payload
                            .get("name")
                            .or_else(|| event.payload.get("monitor"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("Monitor");
                        let msg = event
                            .payload
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("State transition detected");
                        let is_down = et == "uptime.monitor.down";
                        let sev = if is_down { "critical" } else { "info" };
                        let title = if is_down {
                            format!("{name} is down")
                        } else {
                            format!("{name} recovered")
                        };
                        let app_c = app.clone();
                        let tkey = format!("uptime:{et}:{name}");
                        let ctx = format!("{title}: {msg}");
                        tokio::spawn(async move {
                            let _ = app_c
                                .run_autonomous_triage(&tkey, "uptime_transition", sev, &title, &ctx)
                                .await;
                        });
                    }
                    "person.detected" | "package.detected" => {
                        // Only auto-triage camera detections during quiet hours (22:00–06:30 local)
                        let hour = chrono::Local::now().hour();
                        let is_quiet = !(7..22).contains(&hour);
                        if is_quiet {
                            let cam = event
                                .payload
                                .get("camera")
                                .or_else(|| event.payload.get("resource_name"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("Exterior camera")
                                .to_string();
                            let kind_label = if et == "package.detected" { "Package" } else { "Person" };
                            let title = format!("{kind_label} detected at {cam} (quiet hours)");
                            let tkey = format!("camera:{et}:{cam}");
                            let detail = format!("{kind_label} spotted by {cam} during quiet hours.");
                            let app_c = app.clone();
                            tokio::spawn(async move {
                                let _ = app_c
                                    .run_autonomous_triage(
                                        &tkey,
                                        "camera_priority",
                                        "warning",
                                        &title,
                                        &detail,
                                    )
                                    .await;
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    app.runtime()
        .upsert_task(
            "autonomous-triage",
            "ai-agent",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}
