use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::Instant;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock, broadcast, mpsc};
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_core::{
    ActorId, AutomationStatsSummary, CapabilityKind, CommandExecution, CommandExecutionId,
    CorrelationId, DiscoveredNetworkDevice, DomainEvent, ExecutionLocality,
    IntegrationHealthStatus, IntegrationInstance, IntegrationInstanceId, LatencyDistribution,
    LiveResourceState, MetricValue, NormalizedLanClient, Resource, ResourceFreshnessSummary,
    ResourceHealth, ResourceId, RuntimeErrorEntry, RuntimeIntrospection, StateFreshness,
    SupervisedTaskInfo, TaskLifecycleState, TelemetrySample, canonicalize_metric_name,
};
use sentinel_integrations::IntegrationRegistry;

const TELEMETRY_CHANNEL_CAPACITY: usize = 4096;
const MAX_LATEST_TELEMETRY_KEYS: usize = 2048;
const MAX_METRIC_TOTAL_KEYS: usize = 512;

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
    Telemetry {
        sequence: u64,
        sample: TelemetrySample,
    },
}

impl RuntimeSignal {
    #[must_use]
    pub fn sequence(&self) -> u64 {
        match self {
            Self::StateUpdate { sequence, .. }
            | Self::Event { sequence, .. }
            | Self::CommandProgress { sequence, .. }
            | Self::IntegrationLifecycle { sequence, .. }
            | Self::Telemetry { sequence, .. } => *sequence,
        }
    }
}

/// Auto-introspected Factorio-style 4-lane Main Bus topology snapshot derived strictly from in-memory state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureTopology {
    pub generated_at: DateTime<Utc>,
    pub providers: Vec<ArchitectureProviderNode>,
    pub lanes: Vec<ArchitectureBusLane>,
    pub consumers: Vec<ArchitectureConsumerNode>,
    pub flows: Vec<ArchitectureEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureProviderNode {
    pub provider_key: String,
    pub display_name: String,
    pub category: String,
    pub locality: String,
    pub instance_count: usize,
    pub enabled_instances: usize,
    pub health_status: String,
    pub resource_count: usize,
    pub capabilities: Vec<String>,
    pub active_lanes: Vec<String>,
    pub telemetry_samples_last_min: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureMetricSummary {
    pub metric: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub sample_count: u64,
    pub rate_per_min: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_value: Option<MetricValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_ts: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureBusLane {
    pub lane_id: String,
    pub label: String,
    pub description: String,
    pub status: String,
    pub throughput_per_min: u64,
    pub total_count: u64,
    #[serde(default)]
    pub active_metrics: Vec<ArchitectureMetricSummary>,
    #[serde(default)]
    pub media_providers: Vec<String>,
    pub schema_validated_commands: usize,
    pub tracked_resources: usize,
    pub tracked_lan_clients: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureConsumerNode {
    pub consumer_id: String,
    pub label: String,
    pub status: String,
    pub subscribed_lanes: Vec<String>,
    pub active_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureEdge {
    pub from: String,
    pub to: String,
    pub lane_id: String,
    pub rate_per_min: u64,
}

#[derive(Debug, Clone)]
struct CachedIntegrationInstance {
    id: IntegrationInstanceId,
    provider_key: String,
    enabled: bool,
    status: IntegrationHealthStatus,
}

#[derive(Debug, Clone)]
struct CachedResourceMeta {
    integration_instance_id: IntegrationInstanceId,
}

struct TelemetryWindow {
    total_buckets: [(u64, u64); 60],
    provider_buckets: HashMap<String, [(u64, u64); 60]>,
    metric_buckets: HashMap<String, [(u64, u64); 60]>,
    metric_totals: HashMap<String, u64>,
    latest_samples: HashMap<(String, String), TelemetrySample>,
    state_buckets: [(u64, u64); 60],
    command_buckets: [(u64, u64); 60],
    media_buckets: [(u64, u64); 60],
    media_provider_buckets: HashMap<String, [(u64, u64); 60]>,
}

impl Default for TelemetryWindow {
    fn default() -> Self {
        Self {
            total_buckets: [(0, 0); 60],
            provider_buckets: HashMap::new(),
            metric_buckets: HashMap::new(),
            metric_totals: HashMap::new(),
            latest_samples: HashMap::new(),
            state_buckets: [(0, 0); 60],
            command_buckets: [(0, 0); 60],
            media_buckets: [(0, 0); 60],
            media_provider_buckets: HashMap::new(),
        }
    }
}

fn current_epoch_sec() -> u64 {
    Utc::now().timestamp().max(0) as u64
}

fn bump_bucket(arr: &mut [(u64, u64); 60], now_sec: u64, delta: u64) {
    let idx = (now_sec % 60) as usize;
    if arr[idx].0 == now_sec {
        arr[idx].1 = arr[idx].1.saturating_add(delta);
    } else {
        arr[idx] = (now_sec, delta);
    }
}

fn sum_bucket(arr: &[(u64, u64); 60], now_sec: u64) -> u64 {
    arr.iter()
        .filter(|(sec, _)| *sec > 0 && now_sec.saturating_sub(*sec) < 60)
        .map(|(_, cnt)| *cnt)
        .sum()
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
    state_update_total: Arc<AtomicU64>,
    media_activity_total: Arc<AtomicU64>,
    active_media_streams: Arc<AtomicUsize>,
    telemetry_total_samples: Arc<AtomicU64>,
    telemetry_persisted_samples: Arc<AtomicU64>,
    telemetry_dropped_samples: Arc<AtomicU64>,
    telemetry_window: Arc<std::sync::RwLock<TelemetryWindow>>,
    telemetry_ingest_tx: mpsc::Sender<TelemetrySample>,
    telemetry_ingest_rx: Arc<std::sync::Mutex<Option<mpsc::Receiver<TelemetrySample>>>>,
    telemetry_persist_tx: mpsc::Sender<TelemetrySample>,
    telemetry_persist_rx: Arc<std::sync::Mutex<Option<mpsc::Receiver<TelemetrySample>>>>,
    lan_clients: Arc<std::sync::RwLock<HashMap<Uuid, Vec<NormalizedLanClient>>>>,
    cached_instances: Arc<std::sync::RwLock<Vec<CachedIntegrationInstance>>>,
    cached_resource_meta: Arc<std::sync::RwLock<HashMap<ResourceId, CachedResourceMeta>>>,
    cached_homekit_bridged: Arc<AtomicUsize>,
    cached_enabled_automations: Arc<AtomicUsize>,
    cached_mcp_tools: Arc<AtomicUsize>,
    cache_hydrated: Arc<AtomicBool>,
}

impl RuntimeHub {
    #[must_use]
    pub fn new(replay_capacity: usize) -> Self {
        let (signals_tx, _) = broadcast::channel(1024);
        let (restart_tx, _) = broadcast::channel(64);
        let (discovery_scan_tx, _) = broadcast::channel(16);
        let (device_cmd_tx, _) = broadcast::channel(128);
        let (telemetry_ingest_tx, telemetry_ingest_rx) = mpsc::channel(TELEMETRY_CHANNEL_CAPACITY);
        let (telemetry_persist_tx, telemetry_persist_rx) =
            mpsc::channel(TELEMETRY_CHANNEL_CAPACITY);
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
            state_update_total: Arc::new(AtomicU64::new(0)),
            media_activity_total: Arc::new(AtomicU64::new(0)),
            active_media_streams: Arc::new(AtomicUsize::new(0)),
            telemetry_total_samples: Arc::new(AtomicU64::new(0)),
            telemetry_persisted_samples: Arc::new(AtomicU64::new(0)),
            telemetry_dropped_samples: Arc::new(AtomicU64::new(0)),
            telemetry_window: Arc::new(std::sync::RwLock::new(TelemetryWindow::default())),
            telemetry_ingest_tx,
            telemetry_ingest_rx: Arc::new(std::sync::Mutex::new(Some(telemetry_ingest_rx))),
            telemetry_persist_tx,
            telemetry_persist_rx: Arc::new(std::sync::Mutex::new(Some(telemetry_persist_rx))),
            lan_clients: Arc::new(std::sync::RwLock::new(HashMap::new())),
            cached_instances: Arc::new(std::sync::RwLock::new(Vec::new())),
            cached_resource_meta: Arc::new(std::sync::RwLock::new(HashMap::new())),
            cached_homekit_bridged: Arc::new(AtomicUsize::new(0)),
            cached_enabled_automations: Arc::new(AtomicUsize::new(0)),
            cached_mcp_tools: Arc::new(AtomicUsize::new(0)),
            cache_hydrated: Arc::new(AtomicBool::new(false)),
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

    #[must_use]
    pub fn telemetry_ingest_sender(&self) -> mpsc::Sender<TelemetrySample> {
        self.telemetry_ingest_tx.clone()
    }

    pub fn take_telemetry_ingest_receiver(&self) -> Option<mpsc::Receiver<TelemetrySample>> {
        self.telemetry_ingest_rx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }

    pub fn take_telemetry_persist_receiver(&self) -> Option<mpsc::Receiver<TelemetrySample>> {
        self.telemetry_persist_rx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }

    /// Emits a single canonical `TelemetrySample` onto the Telemetry Bus, updating
    /// rolling 60s counters, latest-value snapshots, bounded persistence queue, and WS broadcast.
    pub fn emit_telemetry(&self, sample: TelemetrySample) {
        self.record_telemetry_samples_internal(vec![sample], true);
    }

    /// Emits a batch of `TelemetrySample` records onto the Telemetry Bus.
    pub fn emit_telemetry_batch(&self, samples: Vec<TelemetrySample>) {
        if !samples.is_empty() {
            self.record_telemetry_samples_internal(samples, true);
        }
    }

    /// Records telemetry samples that were already persisted directly (e.g. `POST /telemetry/ingest`),
    /// updating in-memory counters, rolling 60s rates, persisted baseline, and WS broadcast without re-enqueueing.
    pub fn record_persisted_telemetry_observed(&self, samples: Vec<TelemetrySample>) {
        if samples.is_empty() {
            return;
        }
        let count = samples.len() as u64;
        self.record_telemetry_samples_internal(samples, false);
        self.telemetry_persisted_samples
            .fetch_add(count, Ordering::Relaxed);
    }

    pub fn record_persisted_telemetry(&self, count: usize) {
        if count > 0 {
            self.telemetry_persisted_samples
                .fetch_add(count as u64, Ordering::Relaxed);
        }
    }

    pub fn set_telemetry_persisted_baseline(&self, count: u64) {
        self.telemetry_persisted_samples
            .store(count, Ordering::Relaxed);
    }

    #[must_use]
    pub fn telemetry_stats(&self) -> (u64, u64, u64) {
        (
            self.telemetry_total_samples.load(Ordering::Relaxed),
            self.telemetry_persisted_samples.load(Ordering::Relaxed),
            self.telemetry_dropped_samples.load(Ordering::Relaxed),
        )
    }

    fn record_telemetry_samples_internal(
        &self,
        samples: Vec<TelemetrySample>,
        enqueue_persist: bool,
    ) {
        let now_sec = current_epoch_sec();
        let mut normalized = Vec::with_capacity(samples.len());
        for mut sample in samples {
            let metric = canonicalize_metric_name(&sample.metric).into_owned();
            if metric.is_empty() {
                continue;
            }
            if let MetricValue::Number(v) = sample.value
                && !v.is_finite()
            {
                continue;
            }
            if sample.id.trim().is_empty() {
                sample.id = Uuid::now_v7().to_string();
            }
            if sample.provider_key.trim().is_empty() {
                sample.provider_key = "external".to_string();
            }
            if sample.resolution.trim().is_empty() {
                sample.resolution = "raw".to_string();
            }
            sample.metric = metric;
            normalized.push(sample);
        }

        if normalized.is_empty() {
            return;
        }

        self.telemetry_total_samples
            .fetch_add(normalized.len() as u64, Ordering::Relaxed);

        {
            let mut win = self
                .telemetry_window
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            bump_bucket(&mut win.total_buckets, now_sec, normalized.len() as u64);
            for s in &normalized {
                let p_entry = win
                    .provider_buckets
                    .entry(s.provider_key.clone())
                    .or_insert([(0, 0); 60]);
                bump_bucket(p_entry, now_sec, 1);

                if win.metric_buckets.len() < MAX_METRIC_TOTAL_KEYS
                    || win.metric_buckets.contains_key(&s.metric)
                {
                    let m_entry = win
                        .metric_buckets
                        .entry(s.metric.clone())
                        .or_insert([(0, 0); 60]);
                    bump_bucket(m_entry, now_sec, 1);
                }
                if win.metric_totals.len() < MAX_METRIC_TOTAL_KEYS
                    || win.metric_totals.contains_key(&s.metric)
                {
                    let total = win.metric_totals.entry(s.metric.clone()).or_insert(0);
                    *total = total.saturating_add(1);
                }

                let scope_key = s
                    .resource_id
                    .map(|id| id.to_string())
                    .unwrap_or_else(|| s.provider_key.clone());
                let key = (scope_key, s.metric.clone());
                if win.latest_samples.len() < MAX_LATEST_TELEMETRY_KEYS
                    || win.latest_samples.contains_key(&key)
                {
                    let should_replace = win
                        .latest_samples
                        .get(&key)
                        .is_none_or(|prev| s.ts >= prev.ts);
                    if should_replace {
                        win.latest_samples.insert(key, s.clone());
                    }
                }
            }
        }

        let seq = self.current_sequence();
        let mut dropped_now = 0u64;
        for s in normalized {
            if enqueue_persist && self.telemetry_persist_tx.try_send(s.clone()).is_err() {
                dropped_now += 1;
            }
            let _ = self.signals_tx.send(RuntimeSignal::Telemetry {
                sequence: seq,
                sample: s,
            });
        }
        if dropped_now > 0 {
            let total_dropped = self
                .telemetry_dropped_samples
                .fetch_add(dropped_now, Ordering::Relaxed)
                + dropped_now;
            if total_dropped == dropped_now || total_dropped % 100 < dropped_now {
                tracing::warn!(
                    dropped_now,
                    total_dropped,
                    "telemetry persistence channel saturated; samples dropped from DB write queue"
                );
            }
        }
    }

    pub fn record_media_activity(&self, provider_key: &str) {
        self.media_activity_total.fetch_add(1, Ordering::Relaxed);
        let now_sec = current_epoch_sec();
        let mut win = self
            .telemetry_window
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        bump_bucket(&mut win.media_buckets, now_sec, 1);
        let entry = win
            .media_provider_buckets
            .entry(provider_key.to_string())
            .or_insert([(0, 0); 60]);
        bump_bucket(entry, now_sec, 1);
    }

    pub fn set_active_media_streams(&self, count: usize) {
        self.active_media_streams.store(count, Ordering::Relaxed);
    }

    /// Replaces the normalized LAN client snapshot for a specific integration instance.
    pub fn update_lan_clients(&self, instance_id: Uuid, clients: Vec<NormalizedLanClient>) {
        let mut map = self
            .lan_clients
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.insert(instance_id, clients);
    }

    pub fn clear_lan_clients(&self, instance_id: Uuid) {
        let mut map = self
            .lan_clients
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.remove(&instance_id);
    }

    /// Returns deduplicated canonical LAN clients across all reporting network providers.
    #[must_use]
    pub fn list_lan_clients(&self) -> Vec<NormalizedLanClient> {
        let map = self
            .lan_clients
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut by_mac: HashMap<String, NormalizedLanClient> = HashMap::new();
        for list in map.values() {
            for client in list {
                let norm: String = client
                    .mac
                    .chars()
                    .filter(char::is_ascii_hexdigit)
                    .map(|c| c.to_ascii_lowercase())
                    .collect();
                let key = if norm.is_empty() {
                    client.mac.trim().to_ascii_lowercase()
                } else {
                    norm
                };
                if key.is_empty() {
                    continue;
                }
                match by_mac.get(&key) {
                    Some(existing) if existing.last_seen > client.last_seen => {}
                    _ => {
                        by_mac.insert(key, client.clone());
                    }
                }
            }
        }
        let mut out: Vec<NormalizedLanClient> = by_mac.into_values().collect();
        out.sort_by(|a, b| {
            let ah = a.hostname.as_deref().unwrap_or("").to_ascii_lowercase();
            let bh = b.hostname.as_deref().unwrap_or("").to_ascii_lowercase();
            ah.cmp(&bh).then_with(|| a.mac.cmp(&b.mac))
        });
        out
    }

    pub fn set_cached_integrations(&self, instances: Vec<IntegrationInstance>) {
        let mut guard = self
            .cached_instances
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = instances
            .into_iter()
            .map(|inst| CachedIntegrationInstance {
                id: inst.id,
                provider_key: inst.provider_key,
                enabled: inst.enabled,
                status: inst.status,
            })
            .collect();
        self.cache_hydrated.store(true, Ordering::Relaxed);
    }

    pub fn set_cached_consumer_counts(
        &self,
        homekit_bridged: usize,
        enabled_automations: usize,
        mcp_tools: usize,
    ) {
        self.cached_homekit_bridged
            .store(homekit_bridged, Ordering::Relaxed);
        self.cached_enabled_automations
            .store(enabled_automations, Ordering::Relaxed);
        self.cached_mcp_tools.store(mcp_tools, Ordering::Relaxed);
    }

    pub fn set_cached_homekit_bridged(&self, count: usize) {
        self.cached_homekit_bridged.store(count, Ordering::Relaxed);
    }

    pub fn set_cached_enabled_automations(&self, count: usize) {
        self.cached_enabled_automations
            .store(count, Ordering::Relaxed);
    }

    #[must_use]
    pub fn is_cache_hydrated(&self) -> bool {
        self.cache_hydrated.load(Ordering::Relaxed)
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
        {
            let mut meta_map = self
                .cached_resource_meta
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            meta_map.clear();
            for r in resources {
                meta_map.insert(
                    r.id,
                    CachedResourceMeta {
                        integration_instance_id: r.integration_instance_id,
                    },
                );
            }
        }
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
        self.state_update_total.fetch_add(1, Ordering::Relaxed);
        {
            let now_sec = current_epoch_sec();
            let mut win = self
                .telemetry_window
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            bump_bucket(&mut win.state_buckets, now_sec, 1);
        }
        {
            let mut meta_map = self
                .cached_resource_meta
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            meta_map.insert(
                resource.id,
                CachedResourceMeta {
                    integration_instance_id: resource.integration_instance_id,
                },
            );
        }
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
        {
            let mut guard = self
                .cached_instances
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(inst) = guard.iter_mut().find(|i| i.id == integration_id) {
                inst.status = status;
            }
        }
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
        {
            let now_sec = current_epoch_sec();
            let mut win = self
                .telemetry_window
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            bump_bucket(&mut win.command_buckets, now_sec, 1);
        }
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

    /// Builds a living 4-lane Main Bus architecture snapshot strictly from registered
    /// `IntegrationRegistry` descriptors, in-memory counters, rolling 60s rate windows,
    /// and cached resource/instance metadata (zero SQLite table scans).
    pub async fn architecture_snapshot(
        &self,
        registry: &IntegrationRegistry,
        schema_validated_commands: usize,
        event_subscribers: usize,
    ) -> ArchitectureTopology {
        let now = Utc::now();
        let now_sec = current_epoch_sec();

        let live_states_count = self.live_states.read().await.len();
        let tasks_snapshot: Vec<SupervisedTaskInfo> =
            self.tasks.read().await.values().cloned().collect();

        let instances = self
            .cached_instances
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let resource_meta = self
            .cached_resource_meta
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let tracked_lan_clients = self.list_lan_clients().len();
        let tracked_resources = live_states_count.max(resource_meta.len());

        let (
            state_rate,
            cmd_rate,
            telemetry_rate,
            media_rate,
            provider_rates,
            media_provider_rates,
            active_metrics,
        ) = {
            let win = self
                .telemetry_window
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let state_rate = sum_bucket(&win.state_buckets, now_sec);
            let cmd_rate = sum_bucket(&win.command_buckets, now_sec);
            let telemetry_rate = sum_bucket(&win.total_buckets, now_sec);
            let media_rate = sum_bucket(&win.media_buckets, now_sec);

            let mut p_rates: HashMap<String, u64> = HashMap::new();
            for (k, arr) in &win.provider_buckets {
                p_rates.insert(k.clone(), sum_bucket(arr, now_sec));
            }
            let mut mp_rates: HashMap<String, u64> = HashMap::new();
            for (k, arr) in &win.media_provider_buckets {
                mp_rates.insert(k.clone(), sum_bucket(arr, now_sec));
            }

            // Summarize latest sample per metric across all tracked scopes
            let mut latest_by_metric: HashMap<String, &TelemetrySample> = HashMap::new();
            for ((_, metric), sample) in &win.latest_samples {
                match latest_by_metric.get(metric) {
                    Some(prev) if prev.ts > sample.ts => {}
                    _ => {
                        latest_by_metric.insert(metric.clone(), sample);
                    }
                }
            }

            let mut metrics_list: Vec<ArchitectureMetricSummary> = win
                .metric_totals
                .iter()
                .map(|(metric, total_count)| {
                    let rate = win
                        .metric_buckets
                        .get(metric)
                        .map_or(0, |arr| sum_bucket(arr, now_sec));
                    let latest = latest_by_metric.get(metric).copied();
                    ArchitectureMetricSummary {
                        metric: metric.clone(),
                        unit: latest.and_then(|s| s.unit.clone()),
                        sample_count: *total_count,
                        rate_per_min: rate,
                        latest_value: latest.map(|s| s.value.clone()),
                        latest_ts: latest.map(|s| s.ts),
                    }
                })
                .collect();
            metrics_list.sort_by(|a, b| {
                b.rate_per_min
                    .cmp(&a.rate_per_min)
                    .then_with(|| b.sample_count.cmp(&a.sample_count))
                    .then_with(|| a.metric.cmp(&b.metric))
            });
            metrics_list.truncate(32);

            (
                state_rate,
                cmd_rate,
                telemetry_rate,
                media_rate,
                p_rates,
                mp_rates,
                metrics_list,
            )
        };

        // Group resource counts by integration_instance_id
        let mut resources_by_instance: HashMap<IntegrationInstanceId, usize> = HashMap::new();
        for meta in resource_meta.values() {
            *resources_by_instance
                .entry(meta.integration_instance_id)
                .or_insert(0) += 1;
        }

        let mut provider_nodes = Vec::new();
        let mut media_provider_keys = Vec::new();
        let mut flows = Vec::new();

        for prov in registry.providers() {
            let desc = prov.descriptor();
            let key = desc.provider_key.clone();
            let matching_insts: Vec<&CachedIntegrationInstance> =
                instances.iter().filter(|i| i.provider_key == key).collect();
            let instance_count = matching_insts.len();
            let enabled_instances = matching_insts.iter().filter(|i| i.enabled).count();
            let resource_count: usize = matching_insts
                .iter()
                .map(|i| resources_by_instance.get(&i.id).copied().unwrap_or(0))
                .sum();

            let health_status = if instance_count == 0 {
                "unconfigured"
            } else if enabled_instances == 0 {
                "offline"
            } else if matching_insts
                .iter()
                .any(|i| i.enabled && i.status == IntegrationHealthStatus::Healthy)
            {
                if matching_insts
                    .iter()
                    .any(|i| i.enabled && i.status == IntegrationHealthStatus::Degraded)
                {
                    "degraded"
                } else {
                    "healthy"
                }
            } else if matching_insts.iter().any(|i| {
                i.enabled
                    && matches!(
                        i.status,
                        IntegrationHealthStatus::Degraded
                            | IntegrationHealthStatus::Reconnecting
                            | IntegrationHealthStatus::Initializing
                    )
            }) {
                "degraded"
            } else {
                "offline"
            }
            .to_string();

            let category = desc
                .ui_schema
                .get("category")
                .and_then(Value::as_str)
                .unwrap_or("integration")
                .to_string();
            let locality = match desc.execution_locality {
                ExecutionLocality::FullyLocal => "local",
                ExecutionLocality::LocalPreferredCloudOptional => "hybrid",
                ExecutionLocality::CloudRequired => "cloud",
            }
            .to_string();

            let capabilities: Vec<String> = desc
                .supported_capabilities
                .iter()
                .filter_map(|c| {
                    serde_json::to_value(c)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_string))
                })
                .collect();

            let telemetry_samples_last_min = provider_rates.get(&key).copied().unwrap_or(0);
            let is_media = prov.as_media_provider().is_some();
            if is_media {
                media_provider_keys.push(key.clone());
            }

            let mut active_lanes = Vec::new();
            if enabled_instances > 0 || resource_count > 0 {
                active_lanes.push("state".to_string());
                flows.push(ArchitectureEdge {
                    from: format!("provider:{key}"),
                    to: "lane:state".to_string(),
                    lane_id: "state".to_string(),
                    rate_per_min: if resource_count > 0 {
                        state_rate.min(resource_count as u64)
                    } else {
                        0
                    },
                });
            }
            if !desc.available_commands.is_empty() && (enabled_instances > 0 || instance_count == 0)
            {
                active_lanes.push("command".to_string());
                if enabled_instances > 0 {
                    flows.push(ArchitectureEdge {
                        from: "lane:command".to_string(),
                        to: format!("provider:{key}"),
                        lane_id: "command".to_string(),
                        rate_per_min: cmd_rate,
                    });
                }
            }
            if telemetry_samples_last_min > 0
                || desc.supported_capabilities.iter().any(|c| {
                    matches!(
                        c,
                        CapabilityKind::EnergyMonitoring
                            | CapabilityKind::TemperatureSensing
                            | CapabilityKind::HumiditySensing
                            | CapabilityKind::BarometricPressure
                            | CapabilityKind::NetworkConnectivity
                            | CapabilityKind::NetworkGateway
                            | CapabilityKind::AirQualitySensing
                    )
                })
            {
                active_lanes.push("telemetry".to_string());
                if enabled_instances > 0 || telemetry_samples_last_min > 0 {
                    flows.push(ArchitectureEdge {
                        from: format!("provider:{key}"),
                        to: "lane:telemetry".to_string(),
                        lane_id: "telemetry".to_string(),
                        rate_per_min: telemetry_samples_last_min,
                    });
                }
            }
            if is_media {
                active_lanes.push("media".to_string());
                if enabled_instances > 0 {
                    flows.push(ArchitectureEdge {
                        from: format!("provider:{key}"),
                        to: "lane:media".to_string(),
                        lane_id: "media".to_string(),
                        rate_per_min: media_provider_rates.get(&key).copied().unwrap_or(0),
                    });
                }
            }

            provider_nodes.push(ArchitectureProviderNode {
                provider_key: key,
                display_name: desc.display_name,
                category,
                locality,
                instance_count,
                enabled_instances,
                health_status,
                resource_count,
                capabilities,
                active_lanes,
                telemetry_samples_last_min,
            });
        }

        let state_total = self.state_update_total.load(Ordering::Relaxed);
        let cmd_total = self.command_throughput_total.load(Ordering::Relaxed);
        let telemetry_total = self
            .telemetry_total_samples
            .load(Ordering::Relaxed)
            .max(self.telemetry_persisted_samples.load(Ordering::Relaxed));
        let telemetry_dropped = self.telemetry_dropped_samples.load(Ordering::Relaxed);
        let media_total = self.media_activity_total.load(Ordering::Relaxed);
        let active_streams = self.active_media_streams.load(Ordering::Relaxed) as u64;

        let lanes = vec![
            ArchitectureBusLane {
                lane_id: "state".to_string(),
                label: "State Bus".to_string(),
                description: "Normalized ResourceState snapshots, patches & LAN client presence"
                    .to_string(),
                status: if state_rate > 0 || tracked_resources > 0 {
                    "flowing".to_string()
                } else {
                    "idle".to_string()
                },
                throughput_per_min: state_rate,
                total_count: state_total,
                active_metrics: Vec::new(),
                media_providers: Vec::new(),
                schema_validated_commands: 0,
                tracked_resources,
                tracked_lan_clients,
            },
            ArchitectureBusLane {
                lane_id: "command".to_string(),
                label: "Command Bus".to_string(),
                description:
                    "Schema-validated canonical commands, policy checks & provider dispatch"
                        .to_string(),
                status: if cmd_rate > 0 {
                    "flowing".to_string()
                } else {
                    "idle".to_string()
                },
                throughput_per_min: cmd_rate,
                total_count: cmd_total,
                active_metrics: Vec::new(),
                media_providers: Vec::new(),
                schema_validated_commands,
                tracked_resources: 0,
                tracked_lan_clients: 0,
            },
            ArchitectureBusLane {
                lane_id: "telemetry".to_string(),
                label: "Telemetry Bus".to_string(),
                description:
                    "Canonical TelemetrySample stream, 60s rate counters & SQLite time-series"
                        .to_string(),
                status: if telemetry_dropped > 0 && telemetry_rate == 0 {
                    "degraded".to_string()
                } else if telemetry_rate > 0 || !active_metrics.is_empty() {
                    "flowing".to_string()
                } else {
                    "idle".to_string()
                },
                throughput_per_min: telemetry_rate,
                total_count: telemetry_total,
                active_metrics,
                media_providers: Vec::new(),
                schema_validated_commands: 0,
                tracked_resources: 0,
                tracked_lan_clients: 0,
            },
            ArchitectureBusLane {
                lane_id: "media".to_string(),
                label: "Media Lane".to_string(),
                description:
                    "Multi-lens CameraMediaProvider snapshots, RTSP/HLS streams & clip exports"
                        .to_string(),
                status: if media_rate > 0 || active_streams > 0 {
                    "flowing".to_string()
                } else {
                    "idle".to_string()
                },
                throughput_per_min: media_rate,
                total_count: media_total.max(active_streams),
                active_metrics: Vec::new(),
                media_providers: media_provider_keys,
                schema_validated_commands: 0,
                tracked_resources: 0,
                tracked_lan_clients: 0,
            },
        ];

        let ws_conns = self.active_ws_connections.load(Ordering::Relaxed) as u64;
        let ws_subs = self.active_subscriptions.load(Ordering::Relaxed) as u64;
        let homekit_bridged = self.cached_homekit_bridged.load(Ordering::Relaxed) as u64;
        let enabled_autos = self.cached_enabled_automations.load(Ordering::Relaxed) as u64;
        let mcp_tools = self.cached_mcp_tools.load(Ordering::Relaxed) as u64;

        let homekit_running = tasks_snapshot
            .iter()
            .find(|t| t.name == "homekit-bridge")
            .map(|t| t.state == TaskLifecycleState::Running)
            .unwrap_or(homekit_bridged > 0);
        let auto_running = tasks_snapshot
            .iter()
            .find(|t| t.name == "automation-engine")
            .map(|t| t.state == TaskLifecycleState::Running)
            .unwrap_or(enabled_autos > 0);

        let consumers = vec![
            ArchitectureConsumerNode {
                consumer_id: "http_api".to_string(),
                label: "HTTP API".to_string(),
                status: "active".to_string(),
                subscribed_lanes: vec![
                    "state".into(),
                    "command".into(),
                    "telemetry".into(),
                    "media".into(),
                ],
                active_count: tracked_resources as u64,
            },
            ArchitectureConsumerNode {
                consumer_id: "websocket".to_string(),
                label: "WebSocket".to_string(),
                status: if ws_conns > 0 { "active" } else { "idle" }.to_string(),
                subscribed_lanes: vec![
                    "state".into(),
                    "command".into(),
                    "telemetry".into(),
                    "media".into(),
                ],
                active_count: ws_conns.max(ws_subs),
            },
            ArchitectureConsumerNode {
                consumer_id: "homekit".to_string(),
                label: "HomeKit Bridge".to_string(),
                status: if homekit_running {
                    "active"
                } else if homekit_bridged > 0 {
                    "idle"
                } else {
                    "disabled"
                }
                .to_string(),
                subscribed_lanes: vec!["state".into(), "command".into(), "media".into()],
                active_count: homekit_bridged,
            },
            ArchitectureConsumerNode {
                consumer_id: "automation".to_string(),
                label: "Automation Engine".to_string(),
                status: if auto_running { "active" } else { "idle" }.to_string(),
                subscribed_lanes: vec!["state".into(), "command".into()],
                active_count: enabled_autos,
            },
            ArchitectureConsumerNode {
                consumer_id: "mcp".to_string(),
                label: "MCP Server".to_string(),
                status: if mcp_tools > 0 || schema_validated_commands > 0 {
                    "active"
                } else {
                    "idle"
                }
                .to_string(),
                subscribed_lanes: vec!["state".into(), "command".into(), "telemetry".into()],
                active_count: if mcp_tools > 0 {
                    mcp_tools
                } else {
                    schema_validated_commands as u64
                },
            },
            ArchitectureConsumerNode {
                consumer_id: "ai_agent".to_string(),
                label: "AI Agent".to_string(),
                status: "active".to_string(),
                subscribed_lanes: vec![
                    "state".into(),
                    "command".into(),
                    "telemetry".into(),
                    "media".into(),
                ],
                active_count: event_subscribers as u64,
            },
            ArchitectureConsumerNode {
                consumer_id: "stats_rollups".to_string(),
                label: "Stats & Rollups".to_string(),
                status: if telemetry_total > 0 {
                    "active"
                } else {
                    "idle"
                }
                .to_string(),
                subscribed_lanes: vec!["telemetry".into()],
                active_count: telemetry_total,
            },
            ArchitectureConsumerNode {
                consumer_id: "dashboard".to_string(),
                label: "Dashboard & PWA".to_string(),
                status: if ws_conns > 0 { "active" } else { "idle" }.to_string(),
                subscribed_lanes: vec![
                    "state".into(),
                    "command".into(),
                    "telemetry".into(),
                    "media".into(),
                ],
                active_count: self.live_devices.read().await.len() as u64,
            },
        ];

        for c in &consumers {
            for lane_id in &c.subscribed_lanes {
                let rate = match lane_id.as_str() {
                    "state" => state_rate,
                    "command" => cmd_rate,
                    "telemetry" => telemetry_rate,
                    "media" => media_rate,
                    _ => 0,
                };
                flows.push(ArchitectureEdge {
                    from: format!("lane:{lane_id}"),
                    to: format!("consumer:{}", c.consumer_id),
                    lane_id: lane_id.clone(),
                    rate_per_min: rate,
                });
            }
        }

        // Deduplicate flows if needed while preserving order
        let mut seen_edges = BTreeSet::new();
        flows.retain(|e| seen_edges.insert((e.from.clone(), e.to.clone(), e.lane_id.clone())));

        ArchitectureTopology {
            generated_at: now,
            providers: provider_nodes,
            lanes,
            consumers,
            flows,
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
