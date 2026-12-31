//! Live Homelab, Uptime Kuma, NUT UPS, Proxmox, NAS & UniFi PoE Pulse.
//!
//! All target endpoints live in `user_preferences` under `homelab.pulse_config_v1`
//! (never hardcoded in source) so any household deployment can point Sentinel at its
//! own Uptime Kuma status page, NUT UPS daemon(s), and hypervisor.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, DomainError, DomainResult, PermissionScope,
    ResourceId,
};

use crate::service::AppService;

pub const HOMELAB_PULSE_PREF_KEY: &str = "homelab.pulse_config_v1";

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NutUpsTarget {
    pub label: String,
    pub host: String,
    #[serde(default = "default_nut_port")]
    pub port: u16,
    #[serde(default = "default_nut_ups_name")]
    pub ups_name: String,
}

fn default_nut_port() -> u16 {
    3493
}

fn default_nut_ups_name() -> String {
    "ups".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct HomelabPulseConfig {
    #[serde(default)]
    pub uptime_kuma_base_url: Option<String>,
    #[serde(default)]
    pub uptime_kuma_slug: Option<String>,
    #[serde(default)]
    pub proxmox_url: Option<String>,
    #[serde(default)]
    pub proxmox_label: Option<String>,
    #[serde(default)]
    pub proxmox_token_id: Option<String>,
    #[serde(default)]
    pub proxmox_token_secret: Option<String>,
    #[serde(default)]
    pub nut_targets: Vec<NutUpsTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeKumaProbeView {
    pub id: i64,
    pub name: String,
    pub group: Option<String>,
    /// `"up"` | `"down"` | `"pending"` | `"unknown"`
    pub status: String,
    pub ping_ms: Option<f64>,
    pub uptime_24h_pct: Option<f64>,
    pub last_checked_at: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeKumaPulseView {
    pub configured: bool,
    pub reachable: bool,
    pub title: Option<String>,
    pub up_count: usize,
    pub down_count: usize,
    pub probes: Vec<UptimeKumaProbeView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NutUpsReadingView {
    pub label: String,
    pub target: String,
    pub reachable: bool,
    /// e.g. `"OL"`, `"OB"`, `"OL CHRG"`, `"LB"`
    pub status: Option<String>,
    pub on_battery: bool,
    pub battery_charge_pct: Option<f64>,
    pub battery_runtime_secs: Option<u64>,
    pub load_pct: Option<f64>,
    pub input_voltage: Option<f64>,
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProxmoxPulseView {
    pub configured: bool,
    pub label: String,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PoeSwitchPortView {
    pub switch_resource_id: String,
    pub switch_name: String,
    pub switch_mac: String,
    pub port_idx: u64,
    pub port_name: String,
    pub up: bool,
    pub poe_power_w: Option<f64>,
    pub poe_mode: String,
    pub last_connection_mac: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomelabPulseResponse {
    pub checked_at: DateTime<Utc>,
    pub config: HomelabPulseConfig,
    pub uptime_kuma: UptimeKumaPulseView,
    pub ups_units: Vec<NutUpsReadingView>,
    pub proxmox: ProxmoxPulseView,
    pub poe_ports: Vec<PoeSwitchPortView>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct PowerCyclePoeRequest {
    pub switch_resource_id: Option<String>,
    pub switch_name: Option<String>,
    pub port_idx: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PowerCyclePoeResponse {
    pub ok: bool,
    pub switch_resource_id: String,
    pub switch_name: String,
    pub port_idx: u64,
    pub message: String,
}

fn pulse_http_client(accept_invalid_certs: bool) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .danger_accept_invalid_certs(accept_invalid_certs)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn parse_nut_var_lines(lines: &[String]) -> HashMap<String, String> {
    let mut vars = HashMap::new();
    for line in lines {
        let trimmed = line.trim();
        if !trimmed.starts_with("VAR ") {
            continue;
        }
        // Format: VAR <ups> <varname> "<value>"
        let rest = &trimmed[4..];
        let Some((_ups, after_ups)) = rest.split_once(' ') else {
            continue;
        };
        let Some((key, raw_val)) = after_ups.split_once(' ') else {
            continue;
        };
        let val = raw_val.trim().trim_matches('"').to_string();
        vars.insert(key.trim().to_string(), val);
    }
    vars
}

async fn query_nut_ups(target: &NutUpsTarget) -> NutUpsReadingView {
    let ups_name = if target.ups_name.trim().is_empty() {
        "ups"
    } else {
        target.ups_name.trim()
    };
    let addr = format!("{}:{}", target.host.trim(), target.port);
    let label = if target.label.trim().is_empty() {
        format!("{ups_name}@{}", target.host.trim())
    } else {
        target.label.trim().to_string()
    };
    let target_str = format!("{ups_name}@{addr}");

    let res = tokio::time::timeout(Duration::from_secs(3), async {
        let mut stream = TcpStream::connect(&addr).await.map_err(|e| e.to_string())?;
        stream
            .write_all(format!("LIST VAR {ups_name}\nLOGOUT\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;

        let mut reader = BufReader::new(stream);
        let mut lines = Vec::new();
        let mut buf = String::new();
        while lines.len() < 160 {
            buf.clear();
            let n = reader
                .read_line(&mut buf)
                .await
                .map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            let trimmed = buf.trim().to_string();
            if trimmed.starts_with("END LIST VAR") || trimmed == "OK Goodbye" {
                break;
            }
            if trimmed.starts_with("ERR ") {
                return Err(trimmed);
            }
            lines.push(trimmed);
        }
        Ok::<Vec<String>, String>(lines)
    })
    .await;

    match res {
        Ok(Ok(lines)) => {
            let vars = parse_nut_var_lines(&lines);
            let status = vars.get("ups.status").cloned();
            let on_battery = status
                .as_deref()
                .is_some_and(|s| s.split_whitespace().any(|tok| tok == "OB" || tok == "LB"));
            let battery_charge_pct = vars
                .get("battery.charge")
                .and_then(|s| s.parse::<f64>().ok());
            let battery_runtime_secs = vars
                .get("battery.runtime")
                .and_then(|s| s.parse::<f64>().ok())
                .map(|v| v.max(0.0).round() as u64);
            let load_pct = vars.get("ups.load").and_then(|s| s.parse::<f64>().ok());
            let input_voltage = vars
                .get("input.voltage")
                .and_then(|s| s.parse::<f64>().ok());
            let model = vars
                .get("ups.model")
                .or_else(|| vars.get("device.model"))
                .cloned();
            NutUpsReadingView {
                label,
                target: target_str,
                reachable: true,
                status,
                on_battery,
                battery_charge_pct,
                battery_runtime_secs,
                load_pct,
                input_voltage,
                model,
                error: None,
            }
        }
        Ok(Err(e)) => NutUpsReadingView {
            label,
            target: target_str,
            reachable: false,
            status: None,
            on_battery: false,
            battery_charge_pct: None,
            battery_runtime_secs: None,
            load_pct: None,
            input_voltage: None,
            model: None,
            error: Some(e),
        },
        Err(_) => NutUpsReadingView {
            label,
            target: target_str,
            reachable: false,
            status: None,
            on_battery: false,
            battery_charge_pct: None,
            battery_runtime_secs: None,
            load_pct: None,
            input_voltage: None,
            model: None,
            error: Some("Timed out connecting to NUT daemon".into()),
        },
    }
}

async fn fetch_uptime_kuma(cfg: &HomelabPulseConfig) -> UptimeKumaPulseView {
    let base = cfg
        .uptime_kuma_base_url
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .trim_end_matches('/');
    let slug = cfg
        .uptime_kuma_slug
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .trim_matches('/');

    if base.is_empty() || slug.is_empty() {
        return UptimeKumaPulseView {
            configured: false,
            reachable: false,
            title: None,
            up_count: 0,
            down_count: 0,
            probes: vec![],
            error: None,
        };
    }

    let client = pulse_http_client(true);
    let meta_url = format!("{base}/api/status-page/{slug}");
    let hb_url = format!("{base}/api/status-page/heartbeat/{slug}");

    let (meta_res, hb_res) = tokio::join!(client.get(&meta_url).send(), client.get(&hb_url).send());

    let meta_json: Value = match meta_res {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or(Value::Null),
        Ok(r) => {
            return UptimeKumaPulseView {
                configured: true,
                reachable: false,
                title: None,
                up_count: 0,
                down_count: 0,
                probes: vec![],
                error: Some(format!("Uptime Kuma returned HTTP {}", r.status())),
            };
        }
        Err(e) => {
            return UptimeKumaPulseView {
                configured: true,
                reachable: false,
                title: None,
                up_count: 0,
                down_count: 0,
                probes: vec![],
                error: Some(e.to_string()),
            };
        }
    };

    let hb_json: Value = match hb_res {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or(Value::Null),
        _ => Value::Null,
    };

    let title = meta_json
        .pointer("/config/title")
        .and_then(Value::as_str)
        .map(str::to_string);

    let heartbeat_list = hb_json.get("heartbeatList").and_then(Value::as_object);
    let uptime_list = hb_json.get("uptimeList").and_then(Value::as_object);

    let mut probes = Vec::new();
    if let Some(groups) = meta_json.get("publicGroupList").and_then(Value::as_array) {
        for grp in groups {
            let group_name = grp.get("name").and_then(Value::as_str).map(str::to_string);
            if let Some(monitors) = grp.get("monitorList").and_then(Value::as_array) {
                for m in monitors {
                    let Some(id) = m.get("id").and_then(Value::as_i64) else {
                        continue;
                    };
                    let name = m
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Probe")
                        .to_string();
                    let latest = heartbeat_list
                        .and_then(|map| map.get(&id.to_string()))
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.last());
                    let status_code = latest.and_then(|l| l.get("status")).and_then(Value::as_i64);
                    let status = match status_code {
                        Some(1) => "up",
                        Some(0) => "down",
                        Some(2) => "pending",
                        _ => "unknown",
                    }
                    .to_string();
                    let ping_ms = latest.and_then(|l| l.get("ping")).and_then(Value::as_f64);
                    let last_checked_at = latest
                        .and_then(|l| l.get("time"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let message = latest
                        .and_then(|l| l.get("msg"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let uptime_24h_pct = uptime_list
                        .and_then(|map| map.get(&format!("{id}_24")))
                        .and_then(Value::as_f64)
                        .map(|ratio| (ratio * 10_000.0).round() / 100.0);

                    probes.push(UptimeKumaProbeView {
                        id,
                        name,
                        group: group_name.clone(),
                        status,
                        ping_ms,
                        uptime_24h_pct,
                        last_checked_at,
                        message,
                    });
                }
            }
        }
    }

    let up_count = probes.iter().filter(|p| p.status == "up").count();
    let down_count = probes.iter().filter(|p| p.status == "down").count();

    UptimeKumaPulseView {
        configured: true,
        reachable: true,
        title,
        up_count,
        down_count,
        probes,
        error: None,
    }
}

async fn probe_proxmox(cfg: &HomelabPulseConfig) -> ProxmoxPulseView {
    let url = cfg.proxmox_url.as_deref().map(str::trim).unwrap_or("");
    let label = cfg
        .proxmox_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Proxmox VE")
        .to_string();

    if url.is_empty() {
        return ProxmoxPulseView {
            configured: false,
            label,
            reachable: false,
            latency_ms: None,
            error: None,
        };
    }

    let client = pulse_http_client(true);
    let t0 = Instant::now();
    match client.get(url).send().await {
        Ok(resp) => {
            let status = resp.status();
            let ok = status.is_success() || status.is_redirection() || status.as_u16() == 401;
            ProxmoxPulseView {
                configured: true,
                label,
                reachable: ok,
                latency_ms: Some(t0.elapsed().as_millis() as u64),
                error: if ok {
                    None
                } else {
                    Some(format!("HTTP {status}"))
                },
            }
        }
        Err(e) => ProxmoxPulseView {
            configured: true,
            label,
            reachable: false,
            latency_ms: None,
            error: Some(e.to_string()),
        },
    }
}

impl AppService {
    pub async fn get_homelab_pulse_config(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<HomelabPulseConfig> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing observe scope for homelab pulse config".into(),
            ));
        }
        let cfg = self
            .store()
            .get_preference(HOMELAB_PULSE_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<HomelabPulseConfig>(v).ok())
            .unwrap_or_default();
        Ok(cfg)
    }

    pub async fn save_homelab_pulse_config(
        &self,
        actor: &ActorContext,
        mut cfg: HomelabPulseConfig,
    ) -> DomainResult<HomelabPulseConfig> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope for homelab pulse config".into(),
            ));
        }
        cfg.uptime_kuma_base_url = cfg
            .uptime_kuma_base_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        cfg.uptime_kuma_slug = cfg
            .uptime_kuma_slug
            .map(|s| s.trim().trim_matches('/').to_string())
            .filter(|s| !s.is_empty());
        cfg.proxmox_url = cfg
            .proxmox_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        cfg.proxmox_label = cfg
            .proxmox_label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        cfg.nut_targets.retain(|t| !t.host.trim().is_empty());
        for t in &mut cfg.nut_targets {
            t.host = t.host.trim().to_string();
            t.label = t.label.trim().to_string();
            t.ups_name = if t.ups_name.trim().is_empty() {
                "ups".into()
            } else {
                t.ups_name.trim().to_string()
            };
            if t.port == 0 {
                t.port = 3493;
            }
        }
        let val = serde_json::to_value(&cfg)
            .map_err(|e| DomainError::Internal(format!("serialize homelab pulse config: {e}")))?;
        self.store()
            .set_preference(HOMELAB_PULSE_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(cfg)
    }

    pub async fn get_homelab_pulse(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<HomelabPulseResponse> {
        let cfg = self.get_homelab_pulse_config(actor).await?;

        let kuma_fut = fetch_uptime_kuma(&cfg);
        let proxmox_fut = probe_proxmox(&cfg);
        let nut_fut = async {
            let mut out = Vec::with_capacity(cfg.nut_targets.len());
            for target in &cfg.nut_targets {
                out.push(query_nut_ups(target).await);
            }
            out
        };
        let resources_fut = self.store().list_resources();

        let (uptime_kuma, proxmox, ups_units, resources_res) =
            tokio::join!(kuma_fut, proxmox_fut, nut_fut, resources_fut);

        let resources = resources_res.unwrap_or_default();
        let mut poe_ports = Vec::new();
        for res in &resources {
            let Some(ports) = res.state.get("poe_ports").and_then(Value::as_array) else {
                continue;
            };
            let switch_mac = res
                .state
                .get("mac")
                .or_else(|| res.metadata.get("mac"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            for p in ports {
                let Some(port_idx) = p.get("port_idx").and_then(Value::as_u64) else {
                    continue;
                };
                poe_ports.push(PoeSwitchPortView {
                    switch_resource_id: res.id.to_string(),
                    switch_name: res.name.clone(),
                    switch_mac: switch_mac.clone(),
                    port_idx,
                    port_name: p
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    up: p.get("up").and_then(Value::as_bool).unwrap_or(false),
                    poe_power_w: p.get("poe_power_w").and_then(Value::as_f64),
                    poe_mode: p
                        .get("poe_mode")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    last_connection_mac: p
                        .get("last_connection_mac")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                });
            }
        }
        poe_ports.sort_by(|a, b| {
            a.switch_name
                .cmp(&b.switch_name)
                .then_with(|| a.port_idx.cmp(&b.port_idx))
        });

        Ok(HomelabPulseResponse {
            checked_at: Utc::now(),
            config: cfg,
            uptime_kuma,
            ups_units,
            proxmox,
            poe_ports,
        })
    }

    /// Power-cycles a single UniFi switch PoE port via `network.power_cycle_poe_port`.
    pub async fn power_cycle_poe_port(
        &self,
        actor: &ActorContext,
        req: PowerCyclePoeRequest,
    ) -> DomainResult<PowerCyclePoeResponse> {
        if !(1..=64).contains(&req.port_idx) {
            return Err(DomainError::Validation(
                "port_idx must be between 1 and 64".into(),
            ));
        }

        let resources = self
            .store()
            .list_resources()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let target_switch = if let Some(ref raw_id) = req.switch_resource_id
            && let Ok(rid) = raw_id.parse::<ResourceId>()
        {
            resources.iter().find(|r| r.id == rid)
        } else if let Some(ref name) = req.switch_name {
            let needle = name.trim().to_ascii_lowercase();
            resources.iter().find(|r| {
                r.name.to_ascii_lowercase().contains(&needle)
                    && r.capabilities.iter().any(|c| {
                        c.supported_commands
                            .iter()
                            .any(|cmd| cmd == "network.power_cycle_poe_port")
                    })
            })
        } else {
            // Default to the first PoE-capable UniFi switch
            resources
                .iter()
                .find(|r| {
                    r.capabilities.iter().any(|c| {
                        c.supported_commands
                            .iter()
                            .any(|cmd| cmd == "network.power_cycle_poe_port")
                    }) && r
                        .state
                        .get("poe_ports")
                        .and_then(Value::as_array)
                        .is_some_and(|ports| {
                            ports.iter().any(|p| {
                                p.get("port_idx").and_then(Value::as_u64) == Some(req.port_idx)
                            })
                        })
                })
                .or_else(|| {
                    resources.iter().find(|r| {
                        r.capabilities.iter().any(|c| {
                            c.supported_commands
                                .iter()
                                .any(|cmd| cmd == "network.power_cycle_poe_port")
                        })
                    })
                })
        };

        let Some(switch) = target_switch else {
            return Err(DomainError::NotFound(
                "No PoE-capable UniFi switch found in Sentinel resources".into(),
            ));
        };

        let cmd_req = CommandRequest {
            resource_id: Some(switch.id),
            command_name: "network.power_cycle_poe_port".into(),
            input: json!({
                "port_idx": req.port_idx,
            }),
            idempotency_key: None,
            correlation_id: CorrelationId::new(),
            deadline_ms: None,
            confirmation_token: None,
        };
        self.execute_command(actor, cmd_req).await?;

        Ok(PowerCyclePoeResponse {
            ok: true,
            switch_resource_id: switch.id.to_string(),
            switch_name: switch.name.clone(),
            port_idx: req.port_idx,
            message: format!(
                "Power-cycled PoE Port {} on {} (device will reboot in ~15–30s).",
                req.port_idx, switch.name
            ),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nut_list_var_protocol_lines() {
        let lines = vec![
            "BEGIN LIST VAR ups".to_string(),
            r#"VAR ups battery.charge "100""#.to_string(),
            r#"VAR ups battery.runtime "2460""#.to_string(),
            r#"VAR ups ups.load "19""#.to_string(),
            r#"VAR ups ups.status "OL""#.to_string(),
            r#"VAR ups input.voltage "121.4""#.to_string(),
            r#"VAR ups ups.model "OR700LCDRM1U""#.to_string(),
        ];
        let vars = parse_nut_var_lines(&lines);
        assert_eq!(vars.get("battery.charge").map(String::as_str), Some("100"));
        assert_eq!(vars.get("ups.status").map(String::as_str), Some("OL"));
        assert_eq!(
            vars.get("ups.model").map(String::as_str),
            Some("OR700LCDRM1U")
        );
    }
}
