//! Native Prometheus + Grafana Observability Service for Sentinel (`/telemetry`).
//!
//! Exposes strictly typed, curated PromQL snapshots & downsampled time-series with a
//! short in-memory TTL cache (12s) — never an arbitrary open PromQL proxy.
//!
//! Configuration lives in `user_preferences` under `observability.prometheus_v1`
//! with optional `SENTINEL_PROMETHEUS_URL` / `SENTINEL_GRAFANA_URL` env overrides.
//! Every host, UniFi AP, switch, and NUT UPS is discovered dynamically from Prometheus labels.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::{ActorContext, DomainError, DomainResult, PermissionScope};

use crate::service::AppService;

pub const OBSERVABILITY_PREF_KEY: &str = "observability.prometheus_v1";
const CACHE_TTL: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct GrafanaDashboardLinks {
    #[serde(default = "default_dash_hosts")]
    pub hosts: String,
    #[serde(default = "default_dash_unifi_aps")]
    pub unifi_aps: String,
    #[serde(default = "default_dash_unifi_clients")]
    pub unifi_clients: String,
    #[serde(default = "default_dash_unifi_switch")]
    pub unifi_switch: String,
    #[serde(default = "default_dash_unifi_gateway")]
    pub unifi_gateway: String,
    #[serde(default = "default_dash_ups")]
    pub ups: String,
}

fn default_dash_hosts() -> String {
    "/d/rYdddlPWk".into()
}
fn default_dash_unifi_aps() -> String {
    "/d/g5wFWqxZk".into()
}
fn default_dash_unifi_clients() -> String {
    "/d/jMfvAjxWz".into()
}
fn default_dash_unifi_switch() -> String {
    "/d/FsfxpWaZz".into()
}
fn default_dash_unifi_gateway() -> String {
    "/d/4Yo8IZ-Wk".into()
}
fn default_dash_ups() -> String {
    "/d/80-PUnWMk".into()
}

impl Default for GrafanaDashboardLinks {
    fn default() -> Self {
        Self {
            hosts: default_dash_hosts(),
            unifi_aps: default_dash_unifi_aps(),
            unifi_clients: default_dash_unifi_clients(),
            unifi_switch: default_dash_unifi_switch(),
            unifi_gateway: default_dash_unifi_gateway(),
            ups: default_dash_ups(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct TelemetryObsConfig {
    #[serde(default)]
    pub prometheus_url: Option<String>,
    #[serde(default)]
    pub grafana_url: Option<String>,
    #[serde(default)]
    pub hosts_job: Option<String>,
    #[serde(default)]
    pub grafana_dashboards: GrafanaDashboardLinks,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TimeSeriesSample {
    /// Unix epoch timestamp in seconds
    pub ts: i64,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HostTelemetrySummary {
    pub host: String,
    pub role: Option<String>,
    pub instance: String,
    pub kernel: Option<String>,
    pub cpu_pct: Option<f64>,
    pub mem_used_bytes: Option<f64>,
    pub mem_total_bytes: Option<f64>,
    pub mem_pct: Option<f64>,
    pub disk_root_pct: Option<f64>,
    pub load_1m: Option<f64>,
    pub load_5m: Option<f64>,
    pub load_15m: Option<f64>,
    pub uptime_secs: Option<f64>,
    pub net_rx_bps: Option<f64>,
    pub net_tx_bps: Option<f64>,
    pub cpu_series: Vec<TimeSeriesSample>,
    pub net_rx_series: Vec<TimeSeriesSample>,
    pub net_tx_series: Vec<TimeSeriesSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WifiBandTelemetry {
    pub band: String,
    pub clients: u64,
    pub channel_util_pct: Option<f64>,
    pub tx_retries: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AccessPointTelemetry {
    pub name: String,
    pub cpu_pct: Option<f64>,
    pub mem_pct: Option<f64>,
    pub total_clients: u64,
    pub bands: Vec<WifiBandTelemetry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PoePortTelemetry {
    pub switch_name: String,
    pub port_num: u64,
    pub port_name: String,
    pub watts: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NetworkTelemetrySummary {
    pub gateway_name: Option<String>,
    pub gateway_cpu_pct: Option<f64>,
    pub gateway_mem_pct: Option<f64>,
    pub wan_rx_mbps: Option<f64>,
    pub wan_tx_mbps: Option<f64>,
    pub wan_latency_ms: Option<f64>,
    pub total_poe_watts: f64,
    pub active_poe_ports: Vec<PoePortTelemetry>,
    pub access_points: Vec<AccessPointTelemetry>,
    pub total_wifi_clients: u64,
    pub wan_rx_series: Vec<TimeSeriesSample>,
    pub wan_tx_series: Vec<TimeSeriesSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsTelemetrySummary {
    pub id: String,
    pub label: String,
    pub location: Option<String>,
    pub model: Option<String>,
    pub instance: String,
    pub status_flags: Vec<String>,
    pub status_label: String,
    pub on_battery: bool,
    pub battery_charge_pct: Option<f64>,
    pub battery_runtime_secs: Option<f64>,
    pub input_voltage: Option<f64>,
    pub ups_load_pct: Option<f64>,
    pub nominal_realpower_w: Option<f64>,
    pub voltage_series: Vec<TimeSeriesSample>,
    pub load_series: Vec<TimeSeriesSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PrometheusTargetView {
    pub job: String,
    pub instance: String,
    pub label: String,
    pub health: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ScraperHealthSummary {
    pub up: usize,
    pub total: usize,
    pub targets: Vec<PrometheusTargetView>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetryOverviewResponse {
    pub available: bool,
    pub configured: bool,
    pub range: String,
    pub fetched_at: DateTime<Utc>,
    pub cached: bool,
    pub prometheus_url: Option<String>,
    pub grafana_url: Option<String>,
    pub hosts_job: Option<String>,
    pub grafana_dashboards: GrafanaDashboardLinks,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub scraper_health: ScraperHealthSummary,
    pub hosts: Vec<HostTelemetrySummary>,
    pub network: NetworkTelemetrySummary,
    pub ups_units: Vec<UpsTelemetrySummary>,
}

fn cache_store() -> &'static Mutex<HashMap<String, (Instant, TelemetryOverviewResponse)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, TelemetryOverviewResponse)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prom_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub fn normalize_telemetry_range(raw: Option<&str>) -> (&'static str, i64, &'static str) {
    match raw.unwrap_or("6h").trim().to_ascii_lowercase().as_str() {
        "1h" => ("1h", 3600, "30s"),
        "6h" => ("6h", 6 * 3600, "120s"),
        "24h" => ("24h", 24 * 3600, "300s"),
        "7d" => ("7d", 7 * 24 * 3600, "1800s"),
        _ => ("6h", 6 * 3600, "120s"),
    }
}

#[derive(Debug, Clone)]
struct PromInstantSample {
    metric: HashMap<String, String>,
    value: f64,
}

#[derive(Debug, Clone)]
struct PromRangeSeries {
    metric: HashMap<String, String>,
    points: Vec<TimeSeriesSample>,
}

fn parse_metric_map(v: &Value) -> HashMap<String, String> {
    v.as_object()
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, val)| val.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

fn parse_prom_float(raw: Option<&Value>) -> Option<f64> {
    let val = match raw {
        Some(Value::String(s)) => s.parse::<f64>().ok(),
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }?;
    if val.is_finite() { Some(val) } else { None }
}

async fn prom_query_instant(
    client: &reqwest::Client,
    base_url: &str,
    expr: &str,
) -> Result<Vec<PromInstantSample>, String> {
    let url = format!("{base_url}/api/v1/query");
    let resp = client
        .get(&url)
        .query(&[("query", expr)])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Prometheus HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    let results = body
        .pointer("/data/result")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(results.len());
    for item in results {
        let Some(val) = parse_prom_float(item.pointer("/value/1")) else {
            continue;
        };
        out.push(PromInstantSample {
            metric: parse_metric_map(&item["metric"]),
            value: val,
        });
    }
    Ok(out)
}

async fn prom_query_range(
    client: &reqwest::Client,
    base_url: &str,
    expr: &str,
    start_ts: i64,
    end_ts: i64,
    step: &str,
) -> Result<Vec<PromRangeSeries>, String> {
    let url = format!("{base_url}/api/v1/query_range");
    let start_s = start_ts.to_string();
    let end_s = end_ts.to_string();
    let resp = client
        .get(&url)
        .query(&[
            ("query", expr),
            ("start", start_s.as_str()),
            ("end", end_s.as_str()),
            ("step", step),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Prometheus HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    let results = body
        .pointer("/data/result")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(results.len());
    for item in results {
        let mut points = Vec::new();
        if let Some(vals) = item.get("values").and_then(Value::as_array) {
            for pair in vals {
                let Some(ts_f) = pair.get(0).and_then(Value::as_f64) else {
                    continue;
                };
                let Some(v) = parse_prom_float(pair.get(1)) else {
                    continue;
                };
                points.push(TimeSeriesSample {
                    ts: ts_f.round() as i64,
                    value: round2(v),
                });
            }
        }
        out.push(PromRangeSeries {
            metric: parse_metric_map(&item["metric"]),
            points,
        });
    }
    Ok(out)
}

async fn prom_targets(
    client: &reqwest::Client,
    base_url: &str,
) -> Result<ScraperHealthSummary, String> {
    let url = format!("{base_url}/api/v1/targets");
    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Prometheus targets HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    let active = body
        .pointer("/data/activeTargets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut targets = Vec::with_capacity(active.len());
    for t in active {
        let labels = parse_metric_map(&t["labels"]);
        let job = labels
            .get("job")
            .cloned()
            .unwrap_or_else(|| "unknown".into());
        let instance = labels.get("instance").cloned().unwrap_or_default();
        let label = labels
            .get("host")
            .or_else(|| labels.get("ups"))
            .or_else(|| labels.get("location"))
            .cloned()
            .unwrap_or_else(|| {
                if !instance.is_empty() {
                    format!("{job} ({instance})")
                } else {
                    job.clone()
                }
            });
        let health = t
            .get("health")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        let last_error = t
            .get("lastError")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        targets.push(PrometheusTargetView {
            job,
            instance,
            label,
            health,
            last_error,
        });
    }
    targets.sort_by(|a, b| a.job.cmp(&b.job).then_with(|| a.label.cmp(&b.label)));
    let up = targets.iter().filter(|t| t.health == "up").count();
    let total = targets.len();
    Ok(ScraperHealthSummary { up, total, targets })
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn host_key(metric: &HashMap<String, String>) -> String {
    metric
        .get("host")
        .or_else(|| metric.get("nodename"))
        .or_else(|| metric.get("instance"))
        .cloned()
        .unwrap_or_else(|| "host".into())
}

fn ups_dedupe_key(metric: &HashMap<String, String>) -> String {
    let inst = metric.get("instance").map(String::as_str).unwrap_or("");
    let loc = metric.get("location").map(String::as_str).unwrap_or("");
    let model = metric.get("model").map(String::as_str).unwrap_or("");
    format!("{inst}|{loc}|{model}")
}

fn ups_has_explicit_name(metric: &HashMap<String, String>) -> bool {
    metric
        .get("ups")
        .map(String::as_str)
        .is_some_and(|s| !s.trim().is_empty())
}

fn preferred_ups_insert(
    map: &mut HashMap<String, (bool, HashMap<String, String>, f64)>,
    sample: &PromInstantSample,
) {
    let key = ups_dedupe_key(&sample.metric);
    let has_name = ups_has_explicit_name(&sample.metric);
    match map.get(&key) {
        Some((existing_named, _, _)) if *existing_named && !has_name => {}
        _ => {
            map.insert(key, (has_name, sample.metric.clone(), sample.value));
        }
    }
}

fn preferred_ups_series_insert(
    map: &mut HashMap<String, (bool, Vec<TimeSeriesSample>)>,
    series: &PromRangeSeries,
) {
    let key = ups_dedupe_key(&series.metric);
    let has_name = ups_has_explicit_name(&series.metric);
    match map.get(&key) {
        Some((existing_named, existing_pts))
            if *existing_named && !has_name && !existing_pts.is_empty() => {}
        Some((_, existing_pts)) if existing_pts.len() > series.points.len() && !has_name => {}
        _ => {
            map.insert(key, (has_name, series.points.clone()));
        }
    }
}

fn format_ups_status_label(flags: &[String]) -> String {
    if flags.is_empty() {
        return "UNKNOWN".into();
    }
    let has = |f: &str| flags.iter().any(|x| x.eq_ignore_ascii_case(f));
    let mut parts = Vec::new();
    if has("OB") {
        parts.push("On Battery (OB)");
    } else if has("OL") {
        parts.push("Online (OL)");
    }
    if has("LB") {
        parts.push("Low Battery");
    }
    if has("CHRG") {
        parts.push("Charging");
    }
    if has("DISCHRG") {
        parts.push("Discharging");
    }
    if has("BOOST") {
        parts.push("AVR Boost");
    }
    if has("TRIM") {
        parts.push("AVR Trim");
    }
    if parts.is_empty() {
        flags.join(" · ")
    } else {
        parts.join(" · ")
    }
}

fn empty_network() -> NetworkTelemetrySummary {
    NetworkTelemetrySummary {
        gateway_name: None,
        gateway_cpu_pct: None,
        gateway_mem_pct: None,
        wan_rx_mbps: None,
        wan_tx_mbps: None,
        wan_latency_ms: None,
        total_poe_watts: 0.0,
        active_poe_ports: Vec::new(),
        access_points: Vec::new(),
        total_wifi_clients: 0,
        wan_rx_series: Vec::new(),
        wan_tx_series: Vec::new(),
    }
}

impl AppService {
    pub async fn get_telemetry_obs_config(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<TelemetryObsConfig> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing observe scope for telemetry observability config".into(),
            ));
        }
        let mut cfg = self
            .store()
            .get_preference(OBSERVABILITY_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<TelemetryObsConfig>(v).ok())
            .unwrap_or_default();

        if cfg
            .prometheus_url
            .as_deref()
            .is_none_or(|s| s.trim().is_empty())
            && let Ok(env_url) = std::env::var("SENTINEL_PROMETHEUS_URL")
            && !env_url.trim().is_empty()
        {
            cfg.prometheus_url = Some(env_url.trim().trim_end_matches('/').to_string());
        }
        if cfg
            .grafana_url
            .as_deref()
            .is_none_or(|s| s.trim().is_empty())
            && let Ok(env_url) = std::env::var("SENTINEL_GRAFANA_URL")
            && !env_url.trim().is_empty()
        {
            cfg.grafana_url = Some(env_url.trim().trim_end_matches('/').to_string());
        }
        if cfg.hosts_job.as_deref().is_none_or(|s| s.trim().is_empty())
            && let Ok(env_job) = std::env::var("SENTINEL_PROMETHEUS_HOSTS_JOB")
            && !env_job.trim().is_empty()
        {
            cfg.hosts_job = sanitize_prom_label_value(&env_job);
        } else {
            cfg.hosts_job = cfg.hosts_job.as_deref().and_then(sanitize_prom_label_value);
        }
        Ok(cfg)
    }

    pub async fn save_telemetry_obs_config(
        &self,
        actor: &ActorContext,
        mut cfg: TelemetryObsConfig,
    ) -> DomainResult<TelemetryObsConfig> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope for telemetry observability config".into(),
            ));
        }
        cfg.prometheus_url = cfg
            .prometheus_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        cfg.grafana_url = cfg
            .grafana_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        cfg.hosts_job = cfg.hosts_job.as_deref().and_then(sanitize_prom_label_value);
        let val = serde_json::to_value(&cfg)
            .map_err(|e| DomainError::Internal(format!("serialize telemetry obs config: {e}")))?;
        self.store()
            .set_preference(OBSERVABILITY_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        if let Ok(mut guard) = cache_store().lock() {
            guard.clear();
        }
        Ok(cfg)
    }

    pub async fn get_telemetry_overview(
        &self,
        actor: &ActorContext,
        range_raw: Option<&str>,
    ) -> DomainResult<TelemetryOverviewResponse> {
        let cfg = self.get_telemetry_obs_config(actor).await?;
        let (range_label, window_secs, step) = normalize_telemetry_range(range_raw);

        let Some(prom_url) = cfg
            .prometheus_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.trim_end_matches('/').to_string())
        else {
            return Ok(TelemetryOverviewResponse {
                available: false,
                configured: false,
                range: range_label.into(),
                fetched_at: Utc::now(),
                cached: false,
                prometheus_url: None,
                grafana_url: cfg.grafana_url,
                hosts_job: cfg.hosts_job,
                grafana_dashboards: cfg.grafana_dashboards,
                error: Some(
                    "Prometheus URL is not configured yet. Configure it in Telemetry Settings or set SENTINEL_PROMETHEUS_URL."
                        .into(),
                ),
                scraper_health: ScraperHealthSummary {
                    up: 0,
                    total: 0,
                    targets: Vec::new(),
                },
                hosts: Vec::new(),
                network: empty_network(),
                ups_units: Vec::new(),
            });
        };

        let hosts_job = cfg.hosts_job.as_deref().and_then(sanitize_prom_label_value);
        let cache_key = format!(
            "{prom_url}|{}|{range_label}",
            hosts_job.as_deref().unwrap_or("")
        );
        if let Ok(guard) = cache_store().lock()
            && let Some((ts, cached_resp)) = guard.get(&cache_key)
            && ts.elapsed() < CACHE_TTL
        {
            let mut resp = cached_resp.clone();
            resp.cached = true;
            return Ok(resp);
        }

        let client = prom_http_client();
        let end_ts = Utc::now().timestamp();
        let start_ts = end_ts - window_secs;

        let host_sel = build_host_selector(hosts_job.as_deref());
        let net_if_filter =
            r#"device!~"lo|veth.*|docker.*|br-.*|fwbr.*|fwpr.*|fwln.*|tap.*|tailscale.*""#;
        let host_uname_expr = format!("node_uname_info{{{host_sel}}}");
        let host_cpu_expr = format!(
            r#"100 - (avg by (host, instance) (rate(node_cpu_seconds_total{{{host_sel},mode="idle"}}[2m])) * 100)"#
        );
        let host_mem_total_expr = format!("node_memory_MemTotal_bytes{{{host_sel}}}");
        let host_mem_used_expr = format!(
            "node_memory_MemTotal_bytes{{{host_sel}}} - node_memory_MemAvailable_bytes{{{host_sel}}}"
        );
        let host_disk_root_expr = format!(
            r#"100 * (1 - (node_filesystem_avail_bytes{{{host_sel},mountpoint="/",fstype!="tmpfs"}} / node_filesystem_size_bytes{{{host_sel},mountpoint="/",fstype!="tmpfs"}}))"#
        );
        let host_load1_expr = format!("node_load1{{{host_sel}}}");
        let host_load5_expr = format!("node_load5{{{host_sel}}}");
        let host_load15_expr = format!("node_load15{{{host_sel}}}");
        let host_uptime_expr = format!("time() - node_boot_time_seconds{{{host_sel}}}");
        let host_net_rx_expr = format!(
            "sum by (host, instance) (rate(node_network_receive_bytes_total{{{host_sel},{net_if_filter}}}[2m])) * 8"
        );
        let host_net_tx_expr = format!(
            "sum by (host, instance) (rate(node_network_transmit_bytes_total{{{host_sel},{net_if_filter}}}[2m])) * 8"
        );

        // Batch 1: Targets + Host instant metrics
        let batch_hosts_fut = async {
            tokio::join!(
                prom_targets(&client, &prom_url),
                prom_query_instant(&client, &prom_url, &host_uname_expr),
                prom_query_instant(&client, &prom_url, &host_cpu_expr),
                prom_query_instant(&client, &prom_url, &host_mem_total_expr),
                prom_query_instant(&client, &prom_url, &host_mem_used_expr),
                prom_query_instant(&client, &prom_url, &host_disk_root_expr),
                prom_query_instant(&client, &prom_url, &host_load1_expr),
                prom_query_instant(&client, &prom_url, &host_load5_expr),
                prom_query_instant(&client, &prom_url, &host_load15_expr),
                prom_query_instant(&client, &prom_url, &host_uptime_expr),
                prom_query_instant(&client, &prom_url, &host_net_rx_expr),
                prom_query_instant(&client, &prom_url, &host_net_tx_expr),
            )
        };

        // Batch 2: UniFi unpoller instant metrics
        let batch_unifi_fut = async {
            tokio::join!(
                prom_query_instant(&client, &prom_url, "unpoller_device_wan_receive_rate_bytes"),
                prom_query_instant(
                    &client,
                    &prom_url,
                    "unpoller_device_wan_transmit_rate_bytes"
                ),
                prom_query_instant(&client, &prom_url, "unpoller_device_wan_latency_seconds"),
                prom_query_instant(&client, &prom_url, "unpoller_device_cpu_utilization_ratio"),
                prom_query_instant(
                    &client,
                    &prom_url,
                    "unpoller_device_memory_utilization_ratio"
                ),
                prom_query_instant(&client, &prom_url, "unpoller_device_port_poe_watts > 0"),
                prom_query_instant(
                    &client,
                    &prom_url,
                    "unpoller_device_radio_channel_utilization_total_ratio"
                ),
                prom_query_instant(
                    &client,
                    &prom_url,
                    "sum by (name, band) (unpoller_device_radio_stations)"
                ),
                prom_query_instant(&client, &prom_url, "unpoller_device_radio_transmit_retries"),
            )
        };

        // Batch 3: NUT UPS instant metrics
        let batch_nut_fut = async {
            tokio::join!(
                prom_query_instant(&client, &prom_url, "network_ups_tools_ups_status == 1"),
                prom_query_instant(&client, &prom_url, "network_ups_tools_battery_charge"),
                prom_query_instant(&client, &prom_url, "network_ups_tools_battery_runtime"),
                prom_query_instant(&client, &prom_url, "network_ups_tools_input_voltage"),
                prom_query_instant(&client, &prom_url, "network_ups_tools_ups_load"),
                prom_query_instant(
                    &client,
                    &prom_url,
                    "network_ups_tools_ups_realpower_nominal"
                ),
            )
        };

        // Batch 4: Downsampled Range Queries for Charts
        let batch_ranges_fut = async {
            tokio::join!(
                prom_query_range(&client, &prom_url, &host_cpu_expr, start_ts, end_ts, step),
                prom_query_range(
                    &client,
                    &prom_url,
                    &host_net_rx_expr,
                    start_ts,
                    end_ts,
                    step
                ),
                prom_query_range(
                    &client,
                    &prom_url,
                    &host_net_tx_expr,
                    start_ts,
                    end_ts,
                    step
                ),
                prom_query_range(
                    &client,
                    &prom_url,
                    "sum(unpoller_device_wan_receive_rate_bytes) * 8 / 1000000",
                    start_ts,
                    end_ts,
                    step
                ),
                prom_query_range(
                    &client,
                    &prom_url,
                    "sum(unpoller_device_wan_transmit_rate_bytes) * 8 / 1000000",
                    start_ts,
                    end_ts,
                    step
                ),
                prom_query_range(
                    &client,
                    &prom_url,
                    "network_ups_tools_input_voltage",
                    start_ts,
                    end_ts,
                    step
                ),
                prom_query_range(
                    &client,
                    &prom_url,
                    "network_ups_tools_ups_load",
                    start_ts,
                    end_ts,
                    step
                ),
            )
        };

        let (hosts_pack, unifi_pack, nut_pack, ranges_pack) = tokio::join!(
            batch_hosts_fut,
            batch_unifi_fut,
            batch_nut_fut,
            batch_ranges_fut
        );

        let (
            targets_res,
            uname_res,
            cpu_res,
            mem_total_res,
            mem_used_res,
            disk_root_res,
            load1_res,
            load5_res,
            load15_res,
            uptime_res,
            host_rx_res,
            host_tx_res,
        ) = hosts_pack;

        if let Err(err) = targets_res {
            return Ok(TelemetryOverviewResponse {
                available: false,
                configured: true,
                range: range_label.into(),
                fetched_at: Utc::now(),
                cached: false,
                prometheus_url: Some(prom_url),
                grafana_url: cfg.grafana_url,
                hosts_job: hosts_job.clone(),
                grafana_dashboards: cfg.grafana_dashboards,
                error: Some(format!("Prometheus unreachable: {err}")),
                scraper_health: ScraperHealthSummary {
                    up: 0,
                    total: 0,
                    targets: Vec::new(),
                },
                hosts: Vec::new(),
                network: empty_network(),
                ups_units: Vec::new(),
            });
        }
        let scraper_health = targets_res.unwrap_or(ScraperHealthSummary {
            up: 0,
            total: 0,
            targets: Vec::new(),
        });

        let (
            wan_rx_res,
            wan_tx_res,
            wan_lat_res,
            dev_cpu_res,
            dev_mem_res,
            poe_res,
            radio_util_res,
            radio_sta_res,
            radio_ret_res,
        ) = unifi_pack;

        let (
            ups_status_res,
            ups_charge_res,
            ups_runtime_res,
            ups_volt_res,
            ups_load_res,
            ups_nom_w_res,
        ) = nut_pack;

        let (
            cpu_range_res,
            host_rx_range_res,
            host_tx_range_res,
            wan_rx_range_res,
            wan_tx_range_res,
            ups_volt_range_res,
            ups_load_range_res,
        ) = ranges_pack;

        // ── 1. Assemble Hosts ────────────────────────────────────────────────
        let mut hosts_map: BTreeMap<String, HostTelemetrySummary> = BTreeMap::new();
        for s in uname_res.unwrap_or_default() {
            let h = host_key(&s.metric);
            hosts_map.insert(
                h.clone(),
                HostTelemetrySummary {
                    host: h,
                    role: s.metric.get("role").cloned(),
                    instance: s.metric.get("instance").cloned().unwrap_or_default(),
                    kernel: s.metric.get("release").cloned(),
                    cpu_pct: None,
                    mem_used_bytes: None,
                    mem_total_bytes: None,
                    mem_pct: None,
                    disk_root_pct: None,
                    load_1m: None,
                    load_5m: None,
                    load_15m: None,
                    uptime_secs: None,
                    net_rx_bps: None,
                    net_tx_bps: None,
                    cpu_series: Vec::new(),
                    net_rx_series: Vec::new(),
                    net_tx_series: Vec::new(),
                },
            );
        }

        fn ensure_host<'a>(
            map: &'a mut BTreeMap<String, HostTelemetrySummary>,
            metric: &HashMap<String, String>,
        ) -> &'a mut HostTelemetrySummary {
            let h = host_key(metric);
            map.entry(h.clone())
                .or_insert_with(|| HostTelemetrySummary {
                    host: h,
                    role: metric.get("role").cloned(),
                    instance: metric.get("instance").cloned().unwrap_or_default(),
                    kernel: None,
                    cpu_pct: None,
                    mem_used_bytes: None,
                    mem_total_bytes: None,
                    mem_pct: None,
                    disk_root_pct: None,
                    load_1m: None,
                    load_5m: None,
                    load_15m: None,
                    uptime_secs: None,
                    net_rx_bps: None,
                    net_tx_bps: None,
                    cpu_series: Vec::new(),
                    net_rx_series: Vec::new(),
                    net_tx_series: Vec::new(),
                })
        }

        for s in cpu_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).cpu_pct =
                Some(round1(s.value.clamp(0.0, 100.0)));
        }
        for s in mem_total_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).mem_total_bytes = Some(s.value);
        }
        for s in mem_used_res.unwrap_or_default() {
            let entry = ensure_host(&mut hosts_map, &s.metric);
            entry.mem_used_bytes = Some(s.value);
            if let Some(tot) = entry.mem_total_bytes
                && tot > 0.0
            {
                entry.mem_pct = Some(round1((s.value / tot * 100.0).clamp(0.0, 100.0)));
            }
        }
        for s in disk_root_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).disk_root_pct =
                Some(round1(s.value.clamp(0.0, 100.0)));
        }
        for s in load1_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).load_1m = Some(round2(s.value));
        }
        for s in load5_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).load_5m = Some(round2(s.value));
        }
        for s in load15_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).load_15m = Some(round2(s.value));
        }
        for s in uptime_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).uptime_secs = Some(s.value.max(0.0));
        }
        for s in host_rx_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).net_rx_bps = Some(s.value.max(0.0));
        }
        for s in host_tx_res.unwrap_or_default() {
            ensure_host(&mut hosts_map, &s.metric).net_tx_bps = Some(s.value.max(0.0));
        }
        // Attach historical range series ONLY to currently active hosts discovered above so
        // decommissioned / old scrape targets (e.g. initial localhost:9100) never spawn blank cards.
        for ser in cpu_range_res.unwrap_or_default() {
            let h = host_key(&ser.metric);
            if let Some(entry) = hosts_map.get_mut(&h) {
                entry.cpu_series = ser.points;
            }
        }
        for ser in host_rx_range_res.unwrap_or_default() {
            let h = host_key(&ser.metric);
            if let Some(entry) = hosts_map.get_mut(&h) {
                entry.net_rx_series = ser.points;
            }
        }
        for ser in host_tx_range_res.unwrap_or_default() {
            let h = host_key(&ser.metric);
            if let Some(entry) = hosts_map.get_mut(&h) {
                entry.net_tx_series = ser.points;
            }
        }
        hosts_map.retain(|_, h| {
            !is_loopback_instance(&h.instance)
                && (h.cpu_pct.is_some()
                    || h.mem_total_bytes.is_some()
                    || h.uptime_secs.is_some()
                    || h.kernel.is_some())
        });
        let hosts: Vec<HostTelemetrySummary> = hosts_map.into_values().collect();

        // ── 2. Assemble UniFi Network & Wi-Fi 7 ──────────────────────────────
        let mut network = empty_network();
        let wan_rx_samples = wan_rx_res.unwrap_or_default();
        if !wan_rx_samples.is_empty() {
            let total_bps: f64 = wan_rx_samples.iter().map(|s| s.value * 8.0).sum();
            network.wan_rx_mbps = Some(round2(total_bps / 1_000_000.0));
            network.gateway_name = wan_rx_samples
                .first()
                .and_then(|s| s.metric.get("name").cloned());
        }
        let wan_tx_samples = wan_tx_res.unwrap_or_default();
        if !wan_tx_samples.is_empty() {
            let total_bps: f64 = wan_tx_samples.iter().map(|s| s.value * 8.0).sum();
            network.wan_tx_mbps = Some(round2(total_bps / 1_000_000.0));
        }
        if let Some(lat) = wan_lat_res.unwrap_or_default().first() {
            network.wan_latency_ms = Some(round1(lat.value * 1000.0));
        }

        let mut ap_map: BTreeMap<String, AccessPointTelemetry> = BTreeMap::new();
        for s in dev_cpu_res.unwrap_or_default() {
            let dev_type = s.metric.get("type").map(String::as_str).unwrap_or("");
            let name = s
                .metric
                .get("name")
                .cloned()
                .unwrap_or_else(|| "Device".into());
            let pct = round1((s.value * 100.0).clamp(0.0, 100.0));
            if dev_type == "udm" || dev_type == "ugw" || dev_type == "uxg" {
                network.gateway_name = Some(name);
                network.gateway_cpu_pct = Some(pct);
            } else if dev_type == "uap" {
                ap_map
                    .entry(name.clone())
                    .or_insert_with(|| AccessPointTelemetry {
                        name,
                        cpu_pct: None,
                        mem_pct: None,
                        total_clients: 0,
                        bands: Vec::new(),
                    })
                    .cpu_pct = Some(pct);
            }
        }
        for s in dev_mem_res.unwrap_or_default() {
            let dev_type = s.metric.get("type").map(String::as_str).unwrap_or("");
            let name = s
                .metric
                .get("name")
                .cloned()
                .unwrap_or_else(|| "Device".into());
            let pct = round1((s.value * 100.0).clamp(0.0, 100.0));
            if dev_type == "udm" || dev_type == "ugw" || dev_type == "uxg" {
                network.gateway_mem_pct = Some(pct);
            } else if dev_type == "uap" {
                ap_map
                    .entry(name.clone())
                    .or_insert_with(|| AccessPointTelemetry {
                        name,
                        cpu_pct: None,
                        mem_pct: None,
                        total_clients: 0,
                        bands: Vec::new(),
                    })
                    .mem_pct = Some(pct);
            }
        }

        // Per-AP radio bands
        let mut ap_bands: BTreeMap<(String, String), WifiBandTelemetry> = BTreeMap::new();
        for s in radio_util_res.unwrap_or_default() {
            let name = s.metric.get("name").cloned().unwrap_or_default();
            let band = s.metric.get("band").cloned().unwrap_or_else(|| "?".into());
            if name.is_empty() {
                continue;
            }
            ap_bands
                .entry((name, band.clone()))
                .or_insert_with(|| WifiBandTelemetry {
                    band,
                    clients: 0,
                    channel_util_pct: None,
                    tx_retries: None,
                })
                .channel_util_pct = Some(round1((s.value * 100.0).clamp(0.0, 100.0)));
        }
        for s in radio_sta_res.unwrap_or_default() {
            let name = s.metric.get("name").cloned().unwrap_or_default();
            let band = s.metric.get("band").cloned().unwrap_or_else(|| "?".into());
            if name.is_empty() {
                continue;
            }
            ap_bands
                .entry((name, band.clone()))
                .or_insert_with(|| WifiBandTelemetry {
                    band,
                    clients: 0,
                    channel_util_pct: None,
                    tx_retries: None,
                })
                .clients = s.value.max(0.0).round() as u64;
        }
        for s in radio_ret_res.unwrap_or_default() {
            let name = s.metric.get("name").cloned().unwrap_or_default();
            let band = s.metric.get("band").cloned().unwrap_or_else(|| "?".into());
            if name.is_empty() {
                continue;
            }
            ap_bands
                .entry((name, band.clone()))
                .or_insert_with(|| WifiBandTelemetry {
                    band,
                    clients: 0,
                    channel_util_pct: None,
                    tx_retries: None,
                })
                .tx_retries = Some(s.value.max(0.0).round());
        }
        for ((ap_name, _band_key), band_info) in ap_bands {
            let ap = ap_map
                .entry(ap_name.clone())
                .or_insert_with(|| AccessPointTelemetry {
                    name: ap_name,
                    cpu_pct: None,
                    mem_pct: None,
                    total_clients: 0,
                    bands: Vec::new(),
                });
            ap.total_clients += band_info.clients;
            ap.bands.push(band_info);
        }
        for ap in ap_map.values_mut() {
            ap.bands.sort_by(|a, b| a.band.cmp(&b.band));
        }
        network.access_points = ap_map.into_values().collect();
        network.total_wifi_clients = network.access_points.iter().map(|a| a.total_clients).sum();

        // Active PoE Ports
        let mut poe_ports: Vec<PoePortTelemetry> = poe_res
            .unwrap_or_default()
            .into_iter()
            .map(|s| {
                let switch_name = s
                    .metric
                    .get("name")
                    .cloned()
                    .unwrap_or_else(|| "Switch".into());
                let port_num = s
                    .metric
                    .get("port_num")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                let port_name = s
                    .metric
                    .get("port_name")
                    .cloned()
                    .unwrap_or_else(|| format!("Port {port_num}"));
                PoePortTelemetry {
                    switch_name,
                    port_num,
                    port_name,
                    watts: round2(s.value),
                }
            })
            .collect();
        poe_ports.sort_by(|a, b| {
            b.watts
                .partial_cmp(&a.watts)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        network.total_poe_watts = round1(poe_ports.iter().map(|p| p.watts).sum());
        network.active_poe_ports = poe_ports;

        network.wan_rx_series = wan_rx_range_res
            .unwrap_or_default()
            .into_iter()
            .next()
            .map(|s| s.points)
            .unwrap_or_default();
        network.wan_tx_series = wan_tx_range_res
            .unwrap_or_default()
            .into_iter()
            .next()
            .map(|s| s.points)
            .unwrap_or_default();

        // ── 3. Assemble Dynamic NUT UPS Units (deduped cleanly) ──────────────
        let mut charge_map = HashMap::new();
        for s in ups_charge_res.unwrap_or_default() {
            preferred_ups_insert(&mut charge_map, &s);
        }
        let mut runtime_map = HashMap::new();
        for s in ups_runtime_res.unwrap_or_default() {
            preferred_ups_insert(&mut runtime_map, &s);
        }
        let mut volt_map = HashMap::new();
        for s in ups_volt_res.unwrap_or_default() {
            preferred_ups_insert(&mut volt_map, &s);
        }
        let mut load_map = HashMap::new();
        for s in ups_load_res.unwrap_or_default() {
            preferred_ups_insert(&mut load_map, &s);
        }
        let mut nom_w_map = HashMap::new();
        for s in ups_nom_w_res.unwrap_or_default() {
            preferred_ups_insert(&mut nom_w_map, &s);
        }

        let mut flags_map: HashMap<String, Vec<String>> = HashMap::new();
        let mut meta_map: HashMap<String, HashMap<String, String>> = HashMap::new();
        for s in ups_status_res.unwrap_or_default() {
            let key = ups_dedupe_key(&s.metric);
            let entry = flags_map.entry(key.clone()).or_default();
            if let Some(flag) = s.metric.get("flag")
                && !entry.contains(flag)
            {
                entry.push(flag.clone());
            }
            if ups_has_explicit_name(&s.metric) || !meta_map.contains_key(&key) {
                meta_map.insert(key, s.metric);
            }
        }
        for (k, (_, m, _)) in &charge_map {
            if ups_has_explicit_name(m) || !meta_map.contains_key(k) {
                meta_map.insert(k.clone(), m.clone());
            }
        }

        let mut volt_series_map = HashMap::new();
        for ser in ups_volt_range_res.unwrap_or_default() {
            preferred_ups_series_insert(&mut volt_series_map, &ser);
        }
        let mut load_series_map = HashMap::new();
        for ser in ups_load_range_res.unwrap_or_default() {
            preferred_ups_series_insert(&mut load_series_map, &ser);
        }

        let mut ups_units: Vec<UpsTelemetrySummary> = meta_map
            .into_iter()
            .map(|(key, m)| {
                let location = m.get("location").cloned();
                let model = m.get("model").cloned();
                let ups_label = m
                    .get("ups")
                    .cloned()
                    .or_else(|| match (location.as_deref(), model.as_deref()) {
                        (Some(l), Some(md)) => Some(format!("{l} · {md}")),
                        (Some(l), None) => Some(l.to_string()),
                        (None, Some(md)) => Some(md.to_string()),
                        (None, None) => m.get("instance").cloned(),
                    })
                    .unwrap_or_else(|| "UPS".into());
                let mut status_flags = flags_map.remove(&key).unwrap_or_default();
                status_flags.sort();
                let on_battery = status_flags
                    .iter()
                    .any(|f| f.eq_ignore_ascii_case("OB") || f.eq_ignore_ascii_case("LB"));
                let status_label = format_ups_status_label(&status_flags);

                UpsTelemetrySummary {
                    id: m.get("ups").cloned().unwrap_or_else(|| key.clone()),
                    label: ups_label,
                    location,
                    model,
                    instance: m.get("instance").cloned().unwrap_or_default(),
                    status_flags,
                    status_label,
                    on_battery,
                    battery_charge_pct: charge_map.get(&key).map(|(_, _, v)| round1(*v)),
                    battery_runtime_secs: runtime_map.get(&key).map(|(_, _, v)| v.max(0.0)),
                    input_voltage: volt_map.get(&key).map(|(_, _, v)| round1(*v)),
                    ups_load_pct: load_map.get(&key).map(|(_, _, v)| round1(*v)),
                    nominal_realpower_w: nom_w_map.get(&key).map(|(_, _, v)| v.max(0.0)),
                    voltage_series: volt_series_map
                        .remove(&key)
                        .map(|(_, pts)| pts)
                        .unwrap_or_default(),
                    load_series: load_series_map
                        .remove(&key)
                        .map(|(_, pts)| pts)
                        .unwrap_or_default(),
                }
            })
            .collect();
        ups_units.sort_by(|a, b| a.label.cmp(&b.label));

        let response = TelemetryOverviewResponse {
            available: true,
            configured: true,
            range: range_label.into(),
            fetched_at: Utc::now(),
            cached: false,
            prometheus_url: Some(prom_url),
            grafana_url: cfg.grafana_url,
            hosts_job,
            grafana_dashboards: cfg.grafana_dashboards,
            error: None,
            scraper_health,
            hosts,
            network,
            ups_units,
        };

        if let Ok(mut guard) = cache_store().lock() {
            guard.insert(cache_key, (Instant::now(), response.clone()));
        }

        Ok(response)
    }

    /// Compact JSON summary used by the `telemetry_summary` MCP & AI Agent tools.
    pub async fn telemetry_summary_json(&self, actor: &ActorContext) -> DomainResult<Value> {
        let ov = self.get_telemetry_overview(actor, Some("1h")).await?;
        let hosts: Vec<Value> = ov
            .hosts
            .iter()
            .map(|h| {
                json!({
                    "host": h.host,
                    "role": h.role,
                    "cpu_pct": h.cpu_pct,
                    "mem_pct": h.mem_pct,
                    "disk_root_pct": h.disk_root_pct,
                    "load_1m": h.load_1m,
                    "uptime_hours": h.uptime_secs.map(|s| round1(s / 3600.0)),
                    "net_rx_mbps": h.net_rx_bps.map(|b| round2(b / 1_000_000.0)),
                    "net_tx_mbps": h.net_tx_bps.map(|b| round2(b / 1_000_000.0)),
                })
            })
            .collect();
        let aps: Vec<Value> = ov
            .network
            .access_points
            .iter()
            .map(|ap| {
                json!({
                    "name": ap.name,
                    "total_clients": ap.total_clients,
                    "cpu_pct": ap.cpu_pct,
                    "mem_pct": ap.mem_pct,
                    "bands": ap.bands,
                })
            })
            .collect();
        let ups: Vec<Value> = ov
            .ups_units
            .iter()
            .map(|u| {
                json!({
                    "label": u.label,
                    "location": u.location,
                    "model": u.model,
                    "status": u.status_label,
                    "on_battery": u.on_battery,
                    "battery_charge_pct": u.battery_charge_pct,
                    "battery_runtime_mins": u.battery_runtime_secs.map(|s| round1(s / 60.0)),
                    "input_voltage": u.input_voltage,
                    "ups_load_pct": u.ups_load_pct,
                })
            })
            .collect();

        let mut out = json!({
            "ok": ov.available,
            "configured": ov.configured,
            "fetched_at": ov.fetched_at,
            "scraper_health": {
                "up": ov.scraper_health.up,
                "total": ov.scraper_health.total,
            },
            "hosts": hosts,
            "network": {
                "gateway_name": ov.network.gateway_name,
                "gateway_cpu_pct": ov.network.gateway_cpu_pct,
                "gateway_mem_pct": ov.network.gateway_mem_pct,
                "wan_rx_mbps": ov.network.wan_rx_mbps,
                "wan_tx_mbps": ov.network.wan_tx_mbps,
                "wan_latency_ms": ov.network.wan_latency_ms,
                "total_poe_watts": ov.network.total_poe_watts,
                "total_wifi_clients": ov.network.total_wifi_clients,
                "access_points": aps,
            },
            "ups_units": ups,
        });
        if let Some(err) = ov.error.filter(|s| !s.trim().is_empty())
            && let Some(obj) = out.as_object_mut()
        {
            obj.insert("error".into(), json!(err));
        }
        Ok(out)
    }
}

fn sanitize_prom_label_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn build_host_selector(hosts_job: Option<&str>) -> String {
    let loopback_excl = r#"instance!~"localhost:.*|127\\.0\\.0\\.1:.*""#;
    match hosts_job.and_then(sanitize_prom_label_value) {
        Some(job) => format!(r#"job="{job}",{loopback_excl}"#),
        None => loopback_excl.to_string(),
    }
}

fn is_loopback_instance(instance: &str) -> bool {
    let lower = instance.trim().to_ascii_lowercase();
    lower.starts_with("localhost:")
        || lower == "localhost"
        || lower.starts_with("127.0.0.1:")
        || lower == "127.0.0.1"
        || lower.starts_with("[::1]:")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_host_selector_and_filters_loopback_instances() {
        assert_eq!(
            build_host_selector(Some("homelab_hosts")),
            r#"job="homelab_hosts",instance!~"localhost:.*|127\\.0\\.0\\.1:.*""#
        );
        assert_eq!(
            build_host_selector(Some("bad\"job")),
            r#"instance!~"localhost:.*|127\\.0\\.0\\.1:.*""#
        );
        assert!(is_loopback_instance("localhost:9100"));
        assert!(is_loopback_instance("127.0.0.1:9100"));
        assert!(!is_loopback_instance("10.0.0.29:9100"));
    }

    #[test]
    fn normalizes_supported_ranges_and_ups_status_flags() {
        assert_eq!(normalize_telemetry_range(Some("1h")), ("1h", 3600, "30s"));
        assert_eq!(
            normalize_telemetry_range(Some("24h")),
            ("24h", 86400, "300s")
        );
        assert_eq!(
            normalize_telemetry_range(Some("7d")),
            ("7d", 604800, "1800s")
        );
        assert_eq!(
            normalize_telemetry_range(Some("bogus")),
            ("6h", 21600, "120s")
        );

        assert_eq!(format_ups_status_label(&["OL".into()]), "Online (OL)");
        assert_eq!(
            format_ups_status_label(&["OB".into(), "DISCHRG".into()]),
            "On Battery (OB) · Discharging"
        );
    }

    #[test]
    fn dedupes_nut_series_preferring_labeled_ups() {
        let mut map = HashMap::new();
        let unlabeled = PromInstantSample {
            metric: HashMap::from([
                ("instance".into(), "10.0.0.10".into()),
                ("location".into(), "office".into()),
                ("model".into(), "CP1500".into()),
            ]),
            value: 99.0,
        };
        let labeled = PromInstantSample {
            metric: HashMap::from([
                ("instance".into(), "10.0.0.10".into()),
                ("location".into(), "office".into()),
                ("model".into(), "CP1500".into()),
                ("ups".into(), "office-cp1500".into()),
            ]),
            value: 100.0,
        };
        preferred_ups_insert(&mut map, &unlabeled);
        preferred_ups_insert(&mut map, &labeled);
        assert_eq!(map.len(), 1);
        let Some((_, m, v)) = map.values().next() else {
            panic!("expected deduped UPS sample");
        };
        assert_eq!(m.get("ups").map(String::as_str), Some("office-cp1500"));
        assert_eq!(*v, 100.0);
    }
}
