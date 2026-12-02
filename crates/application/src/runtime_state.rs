use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Instant;

use chrono::{DateTime, Utc};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock, broadcast};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    ActorId, AutomationStatsSummary, CommandExecution, CommandExecutionId, CorrelationId,
    DiscoveredNetworkDevice, DomainEvent, IntegrationHealthStatus, IntegrationInstanceId,
    LatencyDistribution, LiveResourceState, Resource, ResourceFreshnessSummary, ResourceHealth,
    ResourceId, RuntimeErrorEntry, RuntimeIntrospection, StateFreshness, SupervisedTaskInfo,
    TaskLifecycleState,
};

/// Active WebSocket presence record for a single client tab / PWA connection.
#[derive(Debug, Clone)]
pub struct LiveDeviceSession {
    pub connection_id: String,
    pub device_id: String,
    pub user_id: ActorId,
    pub current_route: String,
    pub visibility: String,
    pub kiosk_mode: bool,
    pub connected_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Aggregated live presence across one or more open connections for a single linked device.
#[derive(Debug, Clone)]
pub struct AggregatedLiveDevice {
    pub current_route: String,
    pub visibility: String,
    pub kiosk_mode: bool,
    pub active_connections: usize,
    pub connected_at: DateTime<Utc>,
}

/// Real-time command dispatched from one device (or admin) to another online linked device.
#[derive(Debug, Clone)]
pub struct TargetedDeviceCommand {
    pub user_id: ActorId,
    pub target_device_id: String,
    pub action: String,
    pub payload: Value,
    pub from_device_name: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub enum RuntimeSignal {
    StateUpdate {
        sequence: u64,
        resource_id: ResourceId,
        live_state: LiveResourceState,
        correlation_id: Option<CorrelationId>,
        timestamp: DateTime<Utc>,
    },
    Event {
        sequence: u64,
        event: DomainEvent,
    },
    CommandProgress {
        sequence: u64,
        execution: CommandExecution,
        timestamp: DateTime<Utc>,
    },
    IntegrationLifecycle {
        sequence: u64,
        integration_id: IntegrationInstanceId,
        status: IntegrationHealthStatus,
        reconnect_attempts: u32,
        last_error: Option<String>,
        timestamp: DateTime<Utc>,
    },
}

impl RuntimeSignal {
    #[must_use]
    pub fn sequence(&self) -> u64 {
        match self {
            Self::StateUpdate { sequence, .. }
            | Self::Event { sequence, .. }
            | Self::CommandProgress { sequence, .. }
            | Self::IntegrationLifecycle { sequence, .. } => *sequence,
        }
    }
}

/// Authoritative in-memory state registry + sequenced replay ring + runtime telemetry.
#[derive(Clone)]
pub struct RuntimeHub {
    started_at: Instant,
    seq: Arc<AtomicU64>,
    live_states: Arc<RwLock<HashMap<ResourceId, LiveResourceState>>>,
    replay_ring: Arc<RwLock<VecDeque<RuntimeSignal>>>,
    replay_capacity: usize,
    signals_tx: broadcast::Sender<RuntimeSignal>,
    restart_tx: broadcast::Sender<IntegrationInstanceId>,
    discovery_scan_tx: broadcast::Sender<()>,
    device_cmd_tx: broadcast::Sender<TargetedDeviceCommand>,
    live_devices: Arc<RwLock<HashMap<String, LiveDeviceSession>>>,
    discovered_devices: Arc<RwLock<BTreeMap<String, DiscoveredNetworkDevice>>>,
    tasks: Arc<RwLock<BTreeMap<String, SupervisedTaskInfo>>>,
    recent_errors: Arc<RwLock<VecDeque<RuntimeErrorEntry>>>,
    latency_samples: Arc<Mutex<VecDeque<f64>>>,
    active_commands: Arc<Mutex<HashMap<CommandExecutionId, CancellationToken>>>,
    resource_locks: Arc<Mutex<HashMap<ResourceId, Arc<Mutex<()>>>>>,
    active_ws_connections: Arc<AtomicUsize>,
    active_subscriptions: Arc<AtomicUsize>,
    outbound_queue_depth: Arc<AtomicUsize>,
    event_throughput_total: Arc<AtomicU64>,
    command_throughput_total: Arc<AtomicU64>,
    dropped_messages_total: Arc<AtomicU64>,
}

impl RuntimeHub {
    #[must_use]
    pub fn new(replay_capacity: usize) -> Self {
        let (signals_tx, _) = broadcast::channel(1024);
        let (restart_tx, _) = broadcast::channel(64);
        let (discovery_scan_tx, _) = broadcast::channel(16);
        let (device_cmd_tx, _) = broadcast::channel(128);
        Self {
            started_at: Instant::now(),
            seq: Arc::new(AtomicU64::new(0)),
            live_states: Arc::new(RwLock::new(HashMap::new())),
            replay_ring: Arc::new(RwLock::new(VecDeque::with_capacity(replay_capacity))),
            replay_capacity: replay_capacity.max(128),
            signals_tx,
            restart_tx,
            discovery_scan_tx,
            device_cmd_tx,
            live_devices: Arc::new(RwLock::new(HashMap::new())),
            discovered_devices: Arc::new(RwLock::new(BTreeMap::new())),
            tasks: Arc::new(RwLock::new(BTreeMap::new())),
            recent_errors: Arc::new(RwLock::new(VecDeque::with_capacity(50))),
            latency_samples: Arc::new(Mutex::new(VecDeque::with_capacity(512))),
            active_commands: Arc::new(Mutex::new(HashMap::new())),
            resource_locks: Arc::new(Mutex::new(HashMap::new())),
            active_ws_connections: Arc::new(AtomicUsize::new(0)),
            active_subscriptions: Arc::new(AtomicUsize::new(0)),
            outbound_queue_depth: Arc::new(AtomicUsize::new(0)),
            event_throughput_total: Arc::new(AtomicU64::new(0)),
            command_throughput_total: Arc::new(AtomicU64::new(0)),
            dropped_messages_total: Arc::new(AtomicU64::new(0)),
        }
    }

    #[must_use]
    pub fn current_sequence(&self) -> u64 {
        self.seq.load(Ordering::SeqCst)
    }

    fn next_sequence(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    #[must_use]
    pub fn subscribe_signals(&self) -> broadcast::Receiver<RuntimeSignal> {
        self.signals_tx.subscribe()
    }

    #[must_use]
    pub fn subscribe_restarts(&self) -> broadcast::Receiver<IntegrationInstanceId> {
        self.restart_tx.subscribe()
    }

    pub fn request_integration_restart(&self, id: IntegrationInstanceId) {
        let _ = self.restart_tx.send(id);
    }

    #[must_use]
    pub fn subscribe_discovery_scans(&self) -> broadcast::Receiver<()> {
        self.discovery_scan_tx.subscribe()
    }

    pub fn trigger_discovery_scan(&self) {
        let _ = self.discovery_scan_tx.send(());
    }

    #[must_use]
    pub fn subscribe_device_commands(&self) -> broadcast::Receiver<TargetedDeviceCommand> {
        self.device_cmd_tx.subscribe()
    }

    pub fn send_device_command(&self, cmd: TargetedDeviceCommand) {
        let _ = self.device_cmd_tx.send(cmd);
    }

    pub async fn register_device_presence(&self, session: LiveDeviceSession) {
        let mut map = self.live_devices.write().await;
        if let Some(existing) = map.get(&session.connection_id) {
            let mut updated = session;
            updated.connected_at = existing.connected_at;
            map.insert(updated.connection_id.clone(), updated);
        } else {
            map.insert(session.connection_id.clone(), session);
        }
    }

    pub async fn unregister_device_connection(
        &self,
        connection_id: &str,
    ) -> Option<LiveDeviceSession> {
        self.live_devices.write().await.remove(connection_id)
    }

    pub async fn live_device_presence(&self) -> HashMap<String, AggregatedLiveDevice> {
        let map = self.live_devices.read().await;
        let mut out: HashMap<String, AggregatedLiveDevice> = HashMap::new();
        for sess in map.values() {
            out.entry(sess.device_id.clone())
                .and_modify(|agg| {
                    agg.active_connections += 1;
                    if sess.connected_at < agg.connected_at {
                        agg.connected_at = sess.connected_at;
                    }
                    let incoming_visible = sess.visibility == "visible";
                    let existing_visible = agg.visibility == "visible";
                    if (incoming_visible && !existing_visible)
                        || (incoming_visible == existing_visible)
                    {
                        agg.current_route = sess.current_route.clone();
                        agg.visibility = sess.visibility.clone();
                    }
                    if sess.kiosk_mode {
                        agg.kiosk_mode = true;
                    }
                })
                .or_insert_with(|| AggregatedLiveDevice {
                    current_route: sess.current_route.clone(),
                    visibility: sess.visibility.clone(),
                    kiosk_mode: sess.kiosk_mode,
                    active_connections: 1,
                    connected_at: sess.connected_at,
                });
        }
        out
    }

    /// Upserts a discovered LAN device into the live discovery registry.
    /// Returns `true` if this is a newly discovered device.
    pub async fn upsert_discovered_device(&self, mut dev: DiscoveredNetworkDevice) -> bool {
        let mut map = self.discovered_devices.write().await;
        if let Some(existing) = map.get(&dev.id) {
            dev.first_seen_at = existing.first_seen_at;
            map.insert(dev.id.clone(), dev);
            false
        } else {
            map.insert(dev.id.clone(), dev);
            true
        }
    }

    pub async fn list_discovered_devices(&self) -> Vec<DiscoveredNetworkDevice> {
        let map = self.discovered_devices.read().await;
        let mut out: Vec<_> = map.values().cloned().collect();
        out.sort_by(|a, b| {
            a.already_configured
                .cmp(&b.already_configured)
                .then_with(|| a.provider_key.cmp(&b.provider_key))
                .then_with(|| a.display_name.cmp(&b.display_name))
        });
        out
    }

    pub async fn prune_stale_discovered_devices(&self, max_age_secs: i64) {
        let cutoff = Utc::now() - chrono::Duration::seconds(max_age_secs.max(60));
        let mut map = self.discovered_devices.write().await;
        map.retain(|_, v| v.last_seen_at >= cutoff);
    }

    async fn emit_signal(&self, sig: RuntimeSignal) {
        {
            let mut ring = self.replay_ring.write().await;
            if ring.len() >= self.replay_capacity {
                ring.pop_front();
            }
            ring.push_back(sig.clone());
        }
        let _ = self.signals_tx.send(sig);
    }

    /// Replays retained signals strictly after `last_sequence`.
    /// Returns `(signals, reconciliation_required)` so clients detect gaps reliably.
    pub async fn replay_since(&self, last_sequence: u64) -> (Vec<RuntimeSignal>, bool) {
        let current = self.current_sequence();
        if last_sequence >= current {
            return (Vec::new(), false);
        }
        let ring = self.replay_ring.read().await;
        let Some(first) = ring.front() else {
            return (Vec::new(), current > last_sequence);
        };
        if last_sequence + 1 < first.sequence() {
            return (Vec::new(), true);
        }
        let replayed: Vec<RuntimeSignal> = ring
            .iter()
            .filter(|s| s.sequence() > last_sequence)
            .cloned()
            .collect();
        (replayed, false)
    }

    pub async fn hydrate_resources(&self, resources: &[Resource]) {
        let mut map = self.live_states.write().await;
        for r in resources {
            let freshness = compute_freshness(r.health, r.last_seen_at);
            map.entry(r.id).or_insert_with(|| LiveResourceState {
                resource_id: r.id,
                integration_instance_id: r.integration_instance_id,
                observed_state: r.state.clone(),
                desired_state: None,
                pending_commands: Vec::new(),
                availability: r.health,
                freshness,
                state_version: 1,
                last_observed_at: r.last_seen_at,
                last_confirmed_at: r.last_seen_at,
            });
        }
    }

    pub async fn record_observed_resource(
        &self,
        resource: &Resource,
        correlation_id: Option<CorrelationId>,
        confirmed: bool,
    ) -> LiveResourceState {
        let now = Utc::now();
        let live = {
            let mut map = self.live_states.write().await;
            let entry = map.entry(resource.id).or_insert_with(|| LiveResourceState {
                resource_id: resource.id,
                integration_instance_id: resource.integration_instance_id,
                observed_state: resource.state.clone(),
                desired_state: None,
                pending_commands: Vec::new(),
                availability: resource.health,
                freshness: compute_freshness(resource.health, resource.last_seen_at),
                state_version: 0,
                last_observed_at: Some(now),
                last_confirmed_at: None,
            });
            entry.observed_state = resource.state.clone();
            entry.availability = resource.health;
            entry.freshness = compute_freshness(resource.health, Some(now));
            entry.last_observed_at = Some(now);
            if confirmed {
                entry.last_confirmed_at = Some(now);
                entry.desired_state = None;
            }
            entry.state_version += 1;
            entry.clone()
        };

        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::StateUpdate {
            sequence: seq,
            resource_id: resource.id,
            live_state: live.clone(),
            correlation_id,
            timestamp: now,
        })
        .await;
        live
    }

    pub async fn mark_command_pending(
        &self,
        resource_id: ResourceId,
        integration_instance_id: IntegrationInstanceId,
        execution_id: CommandExecutionId,
        desired_patch: Option<Value>,
        correlation_id: CorrelationId,
    ) {
        let now = Utc::now();
        let live = {
            let mut map = self.live_states.write().await;
            let entry = map.entry(resource_id).or_insert_with(|| LiveResourceState {
                resource_id,
                integration_instance_id,
                observed_state: Value::Object(Default::default()),
                desired_state: None,
                pending_commands: Vec::new(),
                availability: ResourceHealth::Unknown,
                freshness: StateFreshness::Unknown,
                state_version: 0,
                last_observed_at: None,
                last_confirmed_at: None,
            });
            if !entry.pending_commands.contains(&execution_id) {
                entry.pending_commands.push(execution_id);
            }
            if desired_patch.is_some() {
                entry.desired_state = desired_patch;
            }
            entry.state_version += 1;
            entry.clone()
        };

        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::StateUpdate {
            sequence: seq,
            resource_id,
            live_state: live,
            correlation_id: Some(correlation_id),
            timestamp: now,
        })
        .await;
    }

    pub async fn clear_command_pending(
        &self,
        resource_id: ResourceId,
        execution_id: CommandExecutionId,
        confirmed_state: Option<Value>,
        correlation_id: CorrelationId,
    ) {
        let now = Utc::now();
        let live = {
            let mut map = self.live_states.write().await;
            let Some(entry) = map.get_mut(&resource_id) else {
                return;
            };
            entry.pending_commands.retain(|id| *id != execution_id);
            if let Some(obs) = confirmed_state {
                entry.observed_state = obs;
                entry.last_observed_at = Some(now);
                entry.last_confirmed_at = Some(now);
                entry.freshness = compute_freshness(entry.availability, Some(now));
            }
            if entry.pending_commands.is_empty() {
                entry.desired_state = None;
            }
            entry.state_version += 1;
            entry.clone()
        };

        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::StateUpdate {
            sequence: seq,
            resource_id,
            live_state: live,
            correlation_id: Some(correlation_id),
            timestamp: now,
        })
        .await;
    }

    pub async fn snapshot_live_states(&self, filter_ids: &[ResourceId]) -> Vec<LiveResourceState> {
        let map = self.live_states.read().await;
        if filter_ids.is_empty() {
            map.values().cloned().collect()
        } else {
            filter_ids
                .iter()
                .filter_map(|id| map.get(id).cloned())
                .collect()
        }
    }

    pub async fn emit_event(&self, event: DomainEvent) {
        self.event_throughput_total.fetch_add(1, Ordering::Relaxed);
        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::Event {
            sequence: seq,
            event,
        })
        .await;
    }

    pub async fn emit_command_progress(&self, execution: CommandExecution) {
        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::CommandProgress {
            sequence: seq,
            execution,
            timestamp: Utc::now(),
        })
        .await;
    }

    pub async fn emit_integration_lifecycle(
        &self,
        integration_id: IntegrationInstanceId,
        status: IntegrationHealthStatus,
        reconnect_attempts: u32,
        last_error: Option<String>,
    ) {
        if let Some(ref err) = last_error {
            self.record_error(format!("integration:{integration_id}"), err.clone())
                .await;
        }
        let seq = self.next_sequence();
        self.emit_signal(RuntimeSignal::IntegrationLifecycle {
            sequence: seq,
            integration_id,
            status,
            reconnect_attempts,
            last_error,
            timestamp: Utc::now(),
        })
        .await;
    }

    pub async fn resource_lock(&self, resource_id: ResourceId) -> Arc<Mutex<()>> {
        let mut locks = self.resource_locks.lock().await;
        locks
            .entry(resource_id)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn register_active_command(&self, id: CommandExecutionId, cancel: CancellationToken) {
        self.active_commands.lock().await.insert(id, cancel);
    }

    pub async fn unregister_active_command(&self, id: CommandExecutionId) {
        self.active_commands.lock().await.remove(&id);
    }

    pub async fn cancel_command(&self, id: CommandExecutionId) -> bool {
        if let Some(tok) = self.active_commands.lock().await.get(&id) {
            tok.cancel();
            true
        } else {
            false
        }
    }

    pub async fn record_command_latency(&self, elapsed_ms: f64) {
        self.command_throughput_total
            .fetch_add(1, Ordering::Relaxed);
        let mut q = self.latency_samples.lock().await;
        if q.len() >= 512 {
            q.pop_front();
        }
        q.push_back(elapsed_ms);
    }

    pub async fn upsert_task(
        &self,
        name: impl Into<String>,
        kind: impl Into<String>,
        state: TaskLifecycleState,
        dependencies: Vec<String>,
        last_error: Option<String>,
        increment_restart: bool,
    ) {
        let name = name.into();
        let now = Utc::now();
        if let Some(ref err) = last_error {
            self.record_error(name.clone(), err.clone()).await;
        }
        let mut tasks = self.tasks.write().await;
        let entry = tasks
            .entry(name.clone())
            .or_insert_with(|| SupervisedTaskInfo {
                name,
                kind: kind.into(),
                state,
                restart_count: 0,
                dependencies: dependencies.clone(),
                last_error: last_error.clone(),
                started_at: now,
                last_transition_at: now,
            });
        entry.state = state;
        if !dependencies.is_empty() {
            entry.dependencies = dependencies;
        }
        entry.last_error = last_error;
        entry.last_transition_at = now;
        if increment_restart {
            entry.restart_count = entry.restart_count.saturating_add(1);
        }
    }

    pub async fn record_error(&self, source: String, message: String) {
        let mut errs = self.recent_errors.write().await;
        if errs.len() >= 50 {
            errs.pop_front();
        }
        errs.push_back(RuntimeErrorEntry {
            timestamp: Utc::now(),
            source,
            message,
        });
    }

    pub fn ws_connected(&self) {
        self.active_ws_connections.fetch_add(1, Ordering::Relaxed);
    }

    pub fn ws_disconnected(&self, remaining_subs: usize) {
        self.active_ws_connections.fetch_sub(1, Ordering::Relaxed);
        if remaining_subs > 0 {
            self.active_subscriptions
                .fetch_sub(remaining_subs, Ordering::Relaxed);
        }
    }

    pub fn subscription_added(&self) {
        self.active_subscriptions.fetch_add(1, Ordering::Relaxed);
    }

    pub fn subscription_removed(&self) {
        self.active_subscriptions.fetch_sub(1, Ordering::Relaxed);
    }

    pub fn record_dropped_message(&self) {
        self.dropped_messages_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn queue_enqueued(&self) {
        self.outbound_queue_depth.fetch_add(1, Ordering::Relaxed);
    }

    pub fn queue_dequeued(&self) {
        self.outbound_queue_depth.fetch_sub(1, Ordering::Relaxed);
    }

    pub async fn introspection(
        &self,
        automation_stats: AutomationStatsSummary,
    ) -> RuntimeIntrospection {
        let mut samples: Vec<f64> = self.latency_samples.lock().await.iter().copied().collect();
        samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let latency = LatencyDistribution {
            p50_ms: percentile(&samples, 0.50),
            p95_ms: percentile(&samples, 0.95),
            p99_ms: percentile(&samples, 0.99),
            sample_count: samples.len(),
        };

        let mut freshness = ResourceFreshnessSummary {
            fresh: 0,
            stale: 0,
            unknown: 0,
            offline: 0,
        };
        for st in self.live_states.read().await.values() {
            match compute_freshness(st.availability, st.last_observed_at) {
                StateFreshness::Fresh => freshness.fresh += 1,
                StateFreshness::Stale => freshness.stale += 1,
                StateFreshness::Unknown => freshness.unknown += 1,
                StateFreshness::Offline => freshness.offline += 1,
            }
        }

        RuntimeIntrospection {
            schema_version: 1,
            version: env!("CARGO_PKG_VERSION").to_string(),
            uptime_seconds: self.started_at.elapsed().as_secs(),
            current_sequence: self.current_sequence(),
            active_ws_connections: self.active_ws_connections.load(Ordering::Relaxed),
            active_subscriptions: self.active_subscriptions.load(Ordering::Relaxed),
            event_throughput_total: self.event_throughput_total.load(Ordering::Relaxed),
            command_throughput_total: self.command_throughput_total.load(Ordering::Relaxed),
            dropped_messages_total: self.dropped_messages_total.load(Ordering::Relaxed),
            outbound_queue_depth: self.outbound_queue_depth.load(Ordering::Relaxed),
            command_latency: latency,
            memory_rss_bytes: read_process_rss_bytes(),
            supervised_tasks: self.tasks.read().await.values().cloned().collect(),
            resource_freshness: freshness,
            automation_stats,
            recent_errors: self.recent_errors.read().await.iter().cloned().collect(),
        }
    }
}

fn compute_freshness(health: ResourceHealth, last_seen: Option<DateTime<Utc>>) -> StateFreshness {
    if health == ResourceHealth::Unreachable {
        return StateFreshness::Offline;
    }
    let Some(ts) = last_seen else {
        return StateFreshness::Unknown;
    };
    let age = Utc::now().signed_duration_since(ts);
    if age.num_seconds() > 300 {
        StateFreshness::Stale
    } else {
        StateFreshness::Fresh
    }
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * p).round() as usize;
    (sorted[idx.min(sorted.len() - 1)] * 100.0).round() / 100.0
}

fn read_process_rss_bytes() -> u64 {
    // On Linux (Debian / Ubuntu / Arch / Proxmox LXC / Docker), read /proc/self/statm directly with zero unsafe code.
    if let Ok(statm) = std::fs::read_to_string("/proc/self/statm")
        && let Some(rss_pages) = statm
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u64>().ok())
    {
        return rss_pages * 4096;
    }
    0
}
