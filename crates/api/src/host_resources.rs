//! Lightweight host system resource telemetry (`GET /api/v1/system/host-resources`)
//! for the machine / location where Sentinel is installed (CPU, RAM, Storage, Temperature, Uptime).
//!
//! Uses zero external crates: native `/proc` + `/sys` reads on Linux, `sysctl`/`vm_stat` fallback on macOS,
//! and POSIX `df -kP` on Sentinel's `data_dir` partition, cached for 5 seconds to keep polling overhead near zero.

use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode};
use serde::Serialize;

use sentinel_core::PermissionScope;

use crate::{ApiError, ApiState, authenticate};

const CACHE_TTL: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize)]
pub struct HostResourcesSnapshot {
    pub hostname: String,
    pub os: String,
    pub arch: String,
    pub cpu_cores: usize,
    pub cpu_used_pct: f32,
    pub load_avg_1m: Option<f32>,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub ram_used_pct: f32,
    pub storage_used_bytes: u64,
    pub storage_total_bytes: u64,
    pub storage_used_pct: f32,
    pub storage_mount: String,
    pub cpu_temp_c: Option<f32>,
    pub host_uptime_seconds: Option<u64>,
}

static SNAPSHOT_CACHE: OnceLock<Mutex<Option<(Instant, HostResourcesSnapshot)>>> = OnceLock::new();
static LINUX_CPU_PREV: OnceLock<Mutex<Option<(u64, u64)>>> = OnceLock::new();

pub(crate) async fn get_host_resources(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HostResourcesSnapshot>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }

    let cache = SNAPSHOT_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock()
        && let Some((ts, ref snap)) = *guard
        && ts.elapsed() < CACHE_TTL
    {
        return Ok(Json(snap.clone()));
    }

    let data_dir = state.app.store().database().data_dir().to_path_buf();
    let snap = tokio::task::spawn_blocking(move || sample_host_resources(&data_dir))
        .await
        .map_err(|e| ApiError::internal(format!("host metrics task failed: {e}"), corr))?;

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), snap.clone()));
    }

    Ok(Json(snap))
}

fn sample_host_resources(data_dir: &Path) -> HostResourcesSnapshot {
    let hostname = read_hostname();
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

    let (cpu_used_pct, load_avg_1m) = read_cpu_and_load(cpu_cores);
    let (ram_used_bytes, ram_total_bytes, ram_used_pct) = read_memory();
    let (storage_used_bytes, storage_total_bytes, storage_used_pct, storage_mount) =
        read_storage_for_path(data_dir);
    let cpu_temp_c = read_cpu_temp_c();
    let host_uptime_seconds = read_host_uptime_seconds();

    HostResourcesSnapshot {
        hostname,
        os,
        arch,
        cpu_cores,
        cpu_used_pct: round1(cpu_used_pct),
        load_avg_1m: load_avg_1m.map(round2),
        ram_used_bytes,
        ram_total_bytes,
        ram_used_pct: round1(ram_used_pct),
        storage_used_bytes,
        storage_total_bytes,
        storage_used_pct: round1(storage_used_pct),
        storage_mount,
        cpu_temp_c: cpu_temp_c.map(round1),
        host_uptime_seconds,
    }
}

fn round1(v: f32) -> f32 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f32) -> f32 {
    (v * 100.0).round() / 100.0
}

fn read_hostname() -> String {
    if let Ok(raw) = std::fs::read_to_string("/etc/hostname") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.split('.').next().unwrap_or(trimmed).to_string();
        }
    }
    if let Ok(out) = Command::new("hostname").output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout);
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return trimmed.split('.').next().unwrap_or(trimmed).to_string();
        }
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "sentinel-host".into())
}

fn parse_proc_stat_totals(raw: &str) -> Option<(u64, u64)> {
    let first = raw.lines().find(|l| l.starts_with("cpu "))?;
    let nums: Vec<u64> = first
        .split_whitespace()
        .skip(1)
        .filter_map(|t| t.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return None;
    }
    let total: u64 = nums.iter().copied().sum();
    let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
    let busy = total.saturating_sub(idle);
    Some((busy, total))
}

fn parse_proc_meminfo(raw: &str) -> Option<(u64, u64, f32)> {
    let mut mem_total_kb: Option<u64> = None;
    let mut mem_avail_kb: Option<u64> = None;
    let mut mem_free_kb: u64 = 0;
    let mut buffers_kb: u64 = 0;
    let mut cached_kb: u64 = 0;

    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let Some(val) = parts.next().and_then(|v| v.parse::<u64>().ok()) else {
            continue;
        };
        match key {
            "MemTotal:" => mem_total_kb = Some(val),
            "MemAvailable:" => mem_avail_kb = Some(val),
            "MemFree:" => mem_free_kb = val,
            "Buffers:" => buffers_kb = val,
            "Cached:" => cached_kb = val,
            _ => {}
        }
    }
    let total_kb = mem_total_kb?;
    if total_kb == 0 {
        return None;
    }
    let avail_kb = mem_avail_kb.unwrap_or_else(|| mem_free_kb + buffers_kb + cached_kb);
    let used_kb = total_kb.saturating_sub(avail_kb);
    let pct = (used_kb as f32 / total_kb as f32) * 100.0;
    Some((
        used_kb.saturating_mul(1024),
        total_kb.saturating_mul(1024),
        pct.clamp(0.0, 100.0),
    ))
}

fn parse_df_kp_output(raw: &str) -> Option<(u64, u64, f32, String)> {
    // POSIX `df -kP`: header line + data line: Filesystem 1024-blocks Used Available Capacity Mounted on
    let line = raw.lines().nth(1)?;
    let cols: Vec<&str> = line.split_whitespace().collect();
    if cols.len() < 6 {
        return None;
    }
    let total_kb = cols[1].parse::<u64>().ok()?;
    let used_kb = cols[2].parse::<u64>().ok()?;
    let mount = cols[5..].join(" ");
    if total_kb == 0 {
        return None;
    }
    let pct = (used_kb as f32 / total_kb as f32) * 100.0;
    Some((
        used_kb.saturating_mul(1024),
        total_kb.saturating_mul(1024),
        pct.clamp(0.0, 100.0),
        mount,
    ))
}

fn read_cpu_and_load(cpu_cores: usize) -> (f32, Option<f32>) {
    // Linux native `/proc/loadavg` + `/proc/stat`
    let load_1m = std::fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f32>().ok())
        .or_else(read_macos_load_1m);

    if let Ok(stat_raw) = std::fs::read_to_string("/proc/stat")
        && let Some((busy, total)) = parse_proc_stat_totals(&stat_raw)
    {
        let prev_lock = LINUX_CPU_PREV.get_or_init(|| Mutex::new(None));
        let mut pct = load_1m
            .map(|l| ((l / (cpu_cores.max(1) as f32)) * 100.0).clamp(0.0, 100.0))
            .unwrap_or(0.0);
        if let Ok(mut guard) = prev_lock.lock() {
            if let Some((prev_busy, prev_total)) = *guard {
                let d_total = total.saturating_sub(prev_total);
                let d_busy = busy.saturating_sub(prev_busy);
                if d_total > 0 {
                    pct = ((d_busy as f32 / d_total as f32) * 100.0).clamp(0.0, 100.0);
                }
            }
            *guard = Some((busy, total));
        }
        return (pct, load_1m);
    }

    // macOS fallback: sum process %cpu normalized by cores (or load average fallback)
    if let Ok(out) = Command::new("ps").args(["-A", "-o", "%cpu"]).output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout);
        let sum: f32 = s
            .lines()
            .skip(1)
            .filter_map(|l| l.trim().parse::<f32>().ok())
            .sum();
        let pct = (sum / (cpu_cores.max(1) as f32)).clamp(0.0, 100.0);
        return (pct, load_1m);
    }

    let fallback = load_1m
        .map(|l| ((l / (cpu_cores.max(1) as f32)) * 100.0).clamp(0.0, 100.0))
        .unwrap_or(0.0);
    (fallback, load_1m)
}

fn read_macos_load_1m() -> Option<f32> {
    let out = Command::new("sysctl")
        .args(["-n", "vm.loadavg"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout);
    s.trim()
        .trim_matches(|c| c == '{' || c == '}')
        .split_whitespace()
        .next()?
        .parse::<f32>()
        .ok()
}

fn read_memory() -> (u64, u64, f32) {
    if let Ok(raw) = std::fs::read_to_string("/proc/meminfo")
        && let Some(parsed) = parse_proc_meminfo(&raw)
    {
        return parsed;
    }

    // macOS fallback via `sysctl -n hw.memsize` + `vm_stat`
    let total_bytes = Command::new("sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<u64>()
                .ok()
        })
        .unwrap_or(0);

    if total_bytes > 0
        && let Ok(out) = Command::new("vm_stat").output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout);
        let page_size: u64 = s
            .lines()
            .next()
            .and_then(|l| {
                let start = l.find("page size of ")? + "page size of ".len();
                let rest = &l[start..];
                rest.split_whitespace().next()?.parse::<u64>().ok()
            })
            .unwrap_or(4096);
        let mut active = 0u64;
        let mut wired = 0u64;
        let mut compressed = 0u64;
        for line in s.lines() {
            let parse_pages = |line: &str| -> u64 {
                line.split(':')
                    .nth(1)
                    .and_then(|v| v.trim().trim_end_matches('.').parse::<u64>().ok())
                    .unwrap_or(0)
            };
            if line.starts_with("Pages active:") {
                active = parse_pages(line);
            } else if line.starts_with("Pages wired down:") {
                wired = parse_pages(line);
            } else if line.starts_with("Pages occupied by compressor:") {
                compressed = parse_pages(line);
            }
        }
        let used_bytes = (active + wired + compressed)
            .saturating_mul(page_size)
            .min(total_bytes);
        let pct = ((used_bytes as f32 / total_bytes as f32) * 100.0).clamp(0.0, 100.0);
        return (used_bytes, total_bytes, pct);
    }

    (0, total_bytes, 0.0)
}

fn read_storage_for_path(path: &Path) -> (u64, u64, f32, String) {
    let target = if path.exists() {
        path.to_path_buf()
    } else {
        Path::new("/").to_path_buf()
    };
    if let Ok(out) = Command::new("df").arg("-kP").arg(&target).output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout);
        if let Some(parsed) = parse_df_kp_output(&s) {
            return parsed;
        }
    }
    (0, 0, 0.0, "/".into())
}

fn read_cpu_temp_c() -> Option<f32> {
    let candidates = [
        "/sys/class/thermal/thermal_zone0/temp",
        "/sys/class/thermal/thermal_zone1/temp",
    ];
    for p in candidates {
        if let Ok(raw) = std::fs::read_to_string(p)
            && let Ok(val) = raw.trim().parse::<f32>()
        {
            let c = if val > 200.0 { val / 1000.0 } else { val };
            if (5.0..120.0).contains(&c) {
                return Some(c);
            }
        }
    }
    None
}

fn read_host_uptime_seconds() -> Option<u64> {
    if let Ok(raw) = std::fs::read_to_string("/proc/uptime")
        && let Some(first) = raw.split_whitespace().next()
        && let Ok(secs) = first.parse::<f64>()
        && secs.is_finite()
        && secs >= 0.0
    {
        return Some(secs as u64);
    }
    None
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_proc_stat_and_meminfo() {
        let stat = "cpu  1200 100 300 8400 200 0 0 0 0 0\ncpu0 600 50 150 4200 100 0 0 0 0 0\n";
        let (busy, total) = parse_proc_stat_totals(stat).expect("proc stat parsed");
        assert_eq!(total, 10200);
        assert_eq!(busy, 1600);

        let mem = "\
MemTotal:        8000000 kB
MemFree:         1000000 kB
MemAvailable:    6000000 kB
Buffers:          200000 kB
Cached:          4800000 kB
";
        let (used, total_b, pct) = parse_proc_meminfo(mem).expect("meminfo parsed");
        assert_eq!(total_b, 8_000_000 * 1024);
        assert_eq!(used, 2_000_000 * 1024);
        assert!((pct - 25.0).abs() < 0.01);
    }

    #[test]
    fn parses_posix_df_kp_output() {
        let df = "\
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/mmcblk0p2   122000000  48800000  73200000      40% /
";
        let (used, total, pct, mount) = parse_df_kp_output(df).expect("df parsed");
        assert_eq!(total, 122_000_000 * 1024);
        assert_eq!(used, 48_800_000 * 1024);
        assert!((pct - 40.0).abs() < 0.01);
        assert_eq!(mount, "/");
    }
}
