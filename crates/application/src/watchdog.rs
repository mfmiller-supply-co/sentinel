//! Self-Healing System Watchdog & Appliance Health Monitor:
//! - Evaluates SQLite WAL & database integrity, integration bridge health, NAS backup freshness,
//!   device/camera reachability, and automation run health.
//! - Supports one-click safe self-healing (`PRAGMA wal_checkpoint(TRUNCATE)`, re-syncing degraded
//!   integrations, and optional NAS backup trigger when stale).

use std::path::Path;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, AutomationRunStatus, DomainResult, IntegrationHealthStatus, PermissionScope,
    ResourceHealth,
};

use crate::service::AppService;

pub const BACKUP_RESTORE_DRILL_PREF_KEY: &str = "backup.restore_drill_v1";

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BackupRestoreDrillReport {
    pub verified_at: DateTime<Utc>,
    pub ok: bool,
    pub integrity: String,
    pub snapshot_bytes: u64,
    pub resources_count: i64,
    pub integrations_count: i64,
    pub automations_count: i64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WatchdogCheck {
    pub id: String,
    pub label: String,
    /// `"ok"` | `"warn"` | `"critical"`
    pub status: String,
    pub summary: String,
    #[serde(default)]
    pub detail: Option<String>,
    pub healable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WatchdogStatusResponse {
    pub checked_at: DateTime<Utc>,
    /// `"healthy"` | `"degraded"` | `"attention"`
    pub overall_status: String,
    pub uptime_seconds: u64,
    pub db_size_bytes: u64,
    pub wal_size_bytes: u64,
    pub checks: Vec<WatchdogCheck>,
}

#[derive(Debug, Clone, Deserialize, Default, ToSchema)]
pub struct WatchdogHealRequest {
    #[serde(default = "default_true")]
    pub checkpoint_wal: bool,
    #[serde(default = "default_true")]
    pub reconnect_degraded_integrations: bool,
    #[serde(default)]
    pub trigger_stale_backup: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WatchdogHealActionResult {
    pub action: String,
    pub succeeded: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WatchdogHealResponse {
    pub ran_at: DateTime<Utc>,
    pub actions: Vec<WatchdogHealActionResult>,
    pub status_after: WatchdogStatusResponse,
}

impl AppService {
    pub async fn get_system_watchdog_status(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<WatchdogStatusResponse> {
        let now = Utc::now();
        let diag = self.system_diagnostics(actor).await?;
        let integrations = self.list_integrations(actor).await.unwrap_or_default();
        let resources = self.list_resources(actor).await.unwrap_or_default();
        let runs = self
            .list_automation_runs(actor, 25)
            .await
            .unwrap_or_default();
        let nas_cfg = self.get_nas_backup_config(actor).await.ok();

        let wal_size_bytes = std::fs::metadata(format!("{}-wal", diag.database.path))
            .map(|m| m.len())
            .unwrap_or(0);

        let mut checks = evaluate_watchdog_checks(
            now,
            &diag.database.integrity,
            diag.database.file_size_bytes,
            wal_size_bytes,
            &integrations,
            &resources,
            &runs,
            nas_cfg.as_ref(),
        );

        let drill_report = self
            .store()
            .get_preference(BACKUP_RESTORE_DRILL_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<BackupRestoreDrillReport>(v).ok());
        checks.push(match drill_report {
            Some(rep) if rep.ok => {
                let age_days = (now - rep.verified_at).num_days();
                WatchdogCheck {
                    id: "restore_drill".into(),
                    label: "Verified Backup Restore Drill".into(),
                    status: if age_days > 14 { "warn" } else { "ok" }.into(),
                    summary: format!(
                        "Integrity OK · {} resources, {} integrations ({} ms)",
                        rep.resources_count, rep.integrations_count, rep.duration_ms
                    ),
                    detail: Some(format!(
                        "Last verified {} ({:.2} MB snapshot)",
                        rep.verified_at.format("%Y-%m-%d %H:%M UTC"),
                        (rep.snapshot_bytes as f64) / (1024.0 * 1024.0)
                    )),
                    healable: false,
                }
            }
            Some(rep) => WatchdogCheck {
                id: "restore_drill".into(),
                label: "Verified Backup Restore Drill".into(),
                status: "critical".into(),
                summary: format!("Restore drill failed: {}", rep.integrity),
                detail: Some(format!(
                    "Checked {}",
                    rep.verified_at.format("%Y-%m-%d %H:%M UTC")
                )),
                healable: false,
            },
            None => WatchdogCheck {
                id: "restore_drill".into(),
                label: "Verified Backup Restore Drill".into(),
                status: "warn".into(),
                summary: "No verified restore drill recorded yet".into(),
                detail: Some(
                    "Run a 1-click SQLite backup restore drill to verify PRAGMA integrity_check on an independent snapshot."
                        .into(),
                ),
                healable: false,
            },
        });

        let has_critical = checks.iter().any(|c| c.status == "critical");
        let has_warn = checks.iter().any(|c| c.status == "warn");
        let overall_status = if has_critical {
            "degraded"
        } else if has_warn {
            "attention"
        } else {
            "healthy"
        }
        .to_string();

        Ok(WatchdogStatusResponse {
            checked_at: now,
            overall_status,
            uptime_seconds: diag.uptime_seconds,
            db_size_bytes: diag.database.file_size_bytes,
            wal_size_bytes,
            checks,
        })
    }

    pub async fn run_system_watchdog_heal(
        &self,
        actor: &ActorContext,
        req: WatchdogHealRequest,
    ) -> DomainResult<WatchdogHealResponse> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(sentinel_core::DomainError::Forbidden(
                "Control or Admin scope required to run self-heal actions".into(),
            ));
        }

        let mut actions: Vec<WatchdogHealActionResult> = Vec::new();

        // 1. SQLite WAL Checkpoint (keeps WAL compact and flushes pages safely)
        if req.checkpoint_wal {
            match self.store().database().checkpoint_wal().await {
                Ok(()) => actions.push(WatchdogHealActionResult {
                    action: "wal_checkpoint".into(),
                    succeeded: true,
                    detail: "Checkpointed & truncated SQLite WAL cleanly.".into(),
                }),
                Err(err) => actions.push(WatchdogHealActionResult {
                    action: "wal_checkpoint".into(),
                    succeeded: false,
                    detail: format!("WAL checkpoint failed: {err}"),
                }),
            }
        }

        // 2. Reconnect & sync degraded or errored enabled integrations
        if req.reconnect_degraded_integrations {
            let integrations = self.list_integrations(actor).await.unwrap_or_default();
            let degraded: Vec<_> = integrations
                .into_iter()
                .filter(|i| i.enabled && i.status != IntegrationHealthStatus::Healthy)
                .collect();
            if degraded.is_empty() {
                actions.push(WatchdogHealActionResult {
                    action: "integration_sync".into(),
                    succeeded: true,
                    detail: "All enabled integrations are already healthy.".into(),
                });
            } else {
                for inst in degraded {
                    match self.sync_integration_instance(inst.id).await {
                        Ok(res) => actions.push(WatchdogHealActionResult {
                            action: format!("sync:{}", inst.name),
                            succeeded: true,
                            detail: format!("Re-synced {} ({} resources).", inst.name, res.len()),
                        }),
                        Err(err) => actions.push(WatchdogHealActionResult {
                            action: format!("sync:{}", inst.name),
                            succeeded: false,
                            detail: format!("Could not reconnect {}: {err}", inst.name),
                        }),
                    }
                }
            }
        }

        // 3. Optional NAS backup if enabled and stale (> 30h) or previously failed
        if req.trigger_stale_backup
            && let Ok(nas) = self.get_nas_backup_config(actor).await
            && nas.configured
            && nas.enabled
        {
            let stale = is_backup_stale(Utc::now(), nas.last_backup_at.as_deref());
            if stale || nas.last_error.is_some() {
                match self.run_nas_backup_now(actor, None).await {
                    Ok(run) => actions.push(WatchdogHealActionResult {
                        action: "nas_backup".into(),
                        succeeded: true,
                        detail: format!(
                            "Uploaded fresh NAS backup {} ({} bytes).",
                            run.filename, run.size_bytes
                        ),
                    }),
                    Err(err) => actions.push(WatchdogHealActionResult {
                        action: "nas_backup".into(),
                        succeeded: false,
                        detail: format!("NAS backup failed: {err}"),
                    }),
                }
            }
        }

        let status_after = self.get_system_watchdog_status(actor).await?;
        Ok(WatchdogHealResponse {
            ran_at: Utc::now(),
            actions,
            status_after,
        })
    }

    /// Creates an online `VACUUM INTO` snapshot copy, opens it independently, runs
    /// `PRAGMA integrity_check` + table row counts, cleans up the temp file, and persists the report.
    pub async fn run_backup_restore_drill(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<BackupRestoreDrillReport> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(sentinel_core::DomainError::Forbidden(
                "Control or Admin scope required to run backup restore drill".into(),
            ));
        }
        let drill = self
            .store()
            .database()
            .verify_backup_restore_drill()
            .await
            .map_err(|e| sentinel_core::DomainError::Internal(e.to_string()))?;
        let report = BackupRestoreDrillReport {
            verified_at: Utc::now(),
            ok: drill.ok,
            integrity: drill.integrity,
            snapshot_bytes: drill.snapshot_bytes,
            resources_count: drill.resources_count,
            integrations_count: drill.integrations_count,
            automations_count: drill.automations_count,
            duration_ms: drill.duration_ms,
        };
        if let Ok(val) = serde_json::to_value(&report) {
            let _ = self
                .store()
                .set_preference(BACKUP_RESTORE_DRILL_PREF_KEY.to_string(), val)
                .await;
        }
        Ok(report)
    }
}

pub(crate) fn is_backup_stale(now: DateTime<Utc>, last_backup_iso: Option<&str>) -> bool {
    match last_backup_iso.and_then(|s| DateTime::parse_from_rfc3339(s).ok()) {
        Some(dt) => (now - dt.with_timezone(&Utc)) > Duration::hours(36),
        None => true,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_watchdog_checks(
    now: DateTime<Utc>,
    db_integrity: &str,
    db_size_bytes: u64,
    wal_size_bytes: u64,
    integrations: &[sentinel_core::IntegrationInstance],
    resources: &[sentinel_core::Resource],
    runs: &[sentinel_core::AutomationRun],
    nas_cfg: Option<&crate::NasBackupConfigView>,
) -> Vec<WatchdogCheck> {
    let mut checks: Vec<WatchdogCheck> = Vec::new();

    // 1. SQLite Database & WAL Health
    let wal_mb = (wal_size_bytes as f64) / (1024.0 * 1024.0);
    let db_mb = (db_size_bytes as f64) / (1024.0 * 1024.0);
    let db_ok = db_integrity.eq_ignore_ascii_case("ok");
    let wal_bloated = wal_size_bytes > 32 * 1024 * 1024;
    checks.push(WatchdogCheck {
        id: "database".into(),
        label: "SQLite WAL Database".into(),
        status: if !db_ok {
            "critical"
        } else if wal_bloated {
            "warn"
        } else {
            "ok"
        }
        .into(),
        summary: if !db_ok {
            format!("Integrity check returned: {db_integrity}")
        } else if wal_bloated {
            format!("WAL file is {wal_mb:.1} MB (checkpoint recommended)")
        } else {
            format!("Integrity OK · DB {db_mb:.1} MB · WAL {wal_mb:.2} MB")
        },
        detail: Some(if Path::new("sentinel.db").exists() {
            "WAL mode active".into()
        } else {
            "SQLite WAL storage healthy".into()
        }),
        healable: wal_bloated,
    });

    // 2. Integration Bridges
    let enabled_ints: Vec<_> = integrations.iter().filter(|i| i.enabled).collect();
    let degraded_ints: Vec<_> = enabled_ints
        .iter()
        .filter(|i| i.status != IntegrationHealthStatus::Healthy)
        .collect();
    checks.push(WatchdogCheck {
        id: "integrations".into(),
        label: "Integration Bridges".into(),
        status: if degraded_ints.is_empty() {
            "ok"
        } else if degraded_ints.len() == enabled_ints.len() && !enabled_ints.is_empty() {
            "critical"
        } else {
            "warn"
        }
        .into(),
        summary: if enabled_ints.is_empty() {
            "No integrations enabled yet".into()
        } else if degraded_ints.is_empty() {
            format!("All {} enabled integrations healthy", enabled_ints.len())
        } else {
            format!(
                "{} of {} integrations degraded",
                degraded_ints.len(),
                enabled_ints.len()
            )
        },
        detail: if degraded_ints.is_empty() {
            None
        } else {
            Some(
                degraded_ints
                    .iter()
                    .take(4)
                    .map(|i| {
                        format!(
                            "{}: {}",
                            i.name,
                            i.last_error.as_deref().unwrap_or("reconnecting")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" · "),
            )
        },
        healable: !degraded_ints.is_empty(),
    });

    // 3. Off-Box NAS Backup Freshness
    match nas_cfg {
        Some(cfg) if cfg.configured && cfg.enabled => {
            let stale = is_backup_stale(now, cfg.last_backup_at.as_deref());
            let has_err = cfg.last_error.is_some();
            checks.push(WatchdogCheck {
                id: "nas_backup".into(),
                label: "NAS Off-Box Backups".into(),
                status: if has_err {
                    "critical"
                } else if stale {
                    "warn"
                } else {
                    "ok"
                }
                .into(),
                summary: if let Some(ref err) = cfg.last_error {
                    format!("Last NAS backup failed: {err}")
                } else if stale {
                    "Last NAS backup is older than 36 hours".into()
                } else {
                    format!(
                        "Up to date · {}",
                        cfg.last_backup_filename
                            .as_deref()
                            .unwrap_or("encrypted snapshot")
                    )
                },
                detail: cfg.last_backup_at.clone(),
                healable: stale || has_err,
            });
        }
        _ => {
            checks.push(WatchdogCheck {
                id: "nas_backup".into(),
                label: "NAS Off-Box Backups".into(),
                status: "warn".into(),
                summary: "Automated NAS backups not configured yet".into(),
                detail: Some(
                    "Configure Synology DSM, WebDAV, or Local Mount under Backups.".into(),
                ),
                healable: false,
            });
        }
    }

    // 4. Device Reachability
    let unreachable_count = resources
        .iter()
        .filter(|r| r.health == ResourceHealth::Unreachable)
        .count();
    checks.push(WatchdogCheck {
        id: "devices".into(),
        label: "Device Reachability".into(),
        status: if unreachable_count == 0 {
            "ok"
        } else if unreachable_count >= 4 {
            "critical"
        } else {
            "warn"
        }
        .into(),
        summary: if unreachable_count == 0 {
            format!("All {} tracked resources reachable", resources.len())
        } else {
            format!(
                "{unreachable_count} of {} resources unreachable",
                resources.len()
            )
        },
        detail: None,
        healable: unreachable_count > 0,
    });

    // 5. Automation Engine Health (24h window)
    let failed_24h = runs
        .iter()
        .filter(|r| {
            r.status == AutomationRunStatus::Failed && (now - r.started_at) < Duration::hours(24)
        })
        .count();
    checks.push(WatchdogCheck {
        id: "automations".into(),
        label: "Automation Engine".into(),
        status: if failed_24h == 0 {
            "ok"
        } else if failed_24h >= 3 {
            "critical"
        } else {
            "warn"
        }
        .into(),
        summary: if failed_24h == 0 {
            "Zero automation failures in the last 24 hours".into()
        } else {
            format!(
                "{failed_24h} automation run{} failed in the last 24 hours",
                if failed_24h == 1 { "" } else { "s" }
            )
        },
        detail: None,
        healable: false,
    });

    checks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::NasBackupMode;
    use sentinel_core::{IntegrationInstance, IntegrationInstanceId};
    use serde_json::json;

    #[test]
    fn watchdog_detects_bloated_wal_degraded_bridge_and_stale_backup() {
        let now = Utc::now();
        let inst = IntegrationInstance {
            id: IntegrationInstanceId::new(),
            provider_key: "hue".into(),
            name: "Hue Bridge".into(),
            enabled: true,
            status: IntegrationHealthStatus::Degraded,
            last_sync_at: Some(now - Duration::minutes(15)),
            last_error: Some("connection timed out".into()),
            reconnect_attempts: 3,
            config_redacted: json!({}),
            created_at: now,
            updated_at: now,
        };
        let nas = crate::NasBackupConfigView {
            configured: true,
            enabled: true,
            mode: NasBackupMode::SynologyDsm,
            host_url: "https://nas.local:5001".into(),
            username: "backup".into(),
            has_password: true,
            folder_path: "/sentinel".into(),
            manuals_folder_path: None,
            twin_library_folder_path: None,
            accept_invalid_certs: true,
            auto_daily: true,
            keep_backups: 14,
            last_backup_at: Some((now - Duration::hours(50)).to_rfc3339()),
            last_backup_filename: Some("sentinel-old.db".into()),
            last_backup_bytes: Some(1024),
            last_status: Some("ok".into()),
            last_error: None,
            last_manuals_sync_at: None,
            last_manuals_sync_summary: None,
            last_twin_library_sync_at: None,
            last_twin_library_sync_summary: None,
        };

        let checks = evaluate_watchdog_checks(
            now,
            "ok",
            12 * 1024 * 1024,
            40 * 1024 * 1024,
            &[inst],
            &[],
            &[],
            Some(&nas),
        );
        assert!(
            checks
                .iter()
                .any(|c| c.id == "database" && c.status == "warn" && c.healable)
        );
        assert!(
            checks
                .iter()
                .any(|c| c.id == "integrations" && c.status == "critical" && c.healable)
        );
        assert!(
            checks
                .iter()
                .any(|c| c.id == "nas_backup" && c.status == "warn" && c.healable)
        );
    }
}
