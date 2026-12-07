#![allow(clippy::type_complexity)]

use diesel::prelude::*;

use sentinel_core::{AutomationDefinition, AutomationId, AutomationRun, AutomationRunStatus};

use crate::pool::{StorageError, StorageResult};
use crate::schema::{automation_runs, automations};

use super::{Store, fmt_dt, parse_dt, serde_from_tag, serde_to_tag};

impl Store {
    // ==================== AUTOMATIONS ====================

    pub async fn upsert_automation(
        &self,
        def: &AutomationDefinition,
    ) -> StorageResult<AutomationDefinition> {
        let d = def.clone();
        let id_str = d.id.to_string();
        let triggers_json = serde_json::to_string(&d.triggers)?;
        let conditions_json = serde_json::to_string(&d.conditions)?;
        let actions_json = serde_json::to_string(&d.actions)?;
        let policy_json = serde_json::to_string(&d.policy)?;
        let cat = fmt_dt(d.created_at);
        let uat = fmt_dt(d.updated_at);
        self.db
            .run(move |conn| {
                diesel::replace_into(automations::table)
                    .values((
                        automations::id.eq(&id_str),
                        automations::name.eq(&d.name),
                        automations::description.eq(&d.description),
                        automations::enabled.eq(i32::from(d.enabled)),
                        automations::triggers_json.eq(&triggers_json),
                        automations::conditions_json.eq(&conditions_json),
                        automations::actions_json.eq(&actions_json),
                        automations::policy_json.eq(&policy_json),
                        automations::created_at.eq(&cat),
                        automations::updated_at.eq(&uat),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(def.clone())
    }

    pub async fn list_automations(&self) -> StorageResult<Vec<AutomationDefinition>> {
        self.db
            .run(|conn| {
                type Row = (
                    String,
                    String,
                    Option<String>,
                    i32,
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                );
                let rows: Vec<Row> = automations::table
                    .select((
                        automations::id,
                        automations::name,
                        automations::description,
                        automations::enabled,
                        automations::triggers_json,
                        automations::conditions_json,
                        automations::actions_json,
                        automations::policy_json,
                        automations::created_at,
                        automations::updated_at,
                    ))
                    .order(automations::name.asc())
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: AutomationId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(AutomationDefinition {
                        id,
                        name: r.1,
                        description: r.2,
                        enabled: r.3 != 0,
                        triggers: serde_json::from_str(&r.4)?,
                        conditions: serde_json::from_str(&r.5)?,
                        actions: serde_json::from_str(&r.6)?,
                        policy: serde_json::from_str(&r.7)?,
                        created_at: parse_dt(&r.8),
                        updated_at: parse_dt(&r.9),
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn delete_automation(&self, id: AutomationId) -> StorageResult<()> {
        let id_str = id.to_string();
        self.db
            .run(move |conn| {
                let n = diesel::delete(automations::table.filter(automations::id.eq(&id_str)))
                    .execute(conn)?;
                if n == 0 {
                    return Err(StorageError::NotFound(format!("automation {id_str}")));
                }
                Ok(())
            })
            .await
    }

    pub async fn save_automation_run(&self, run: &AutomationRun) -> StorageResult<()> {
        let r = run.clone();
        let auto_id_str = r.automation_id.to_string();
        let trig_str = r.trigger_event_id.map(|e| e.to_string());
        let corr_str = r.correlation_id.to_string();
        let status_str = serde_to_tag(&r.status)?;
        let invoked_str = serde_json::to_string(&r.invoked_commands)?;
        let started_str = fmt_dt(r.started_at);
        let completed_str = r.completed_at.map(fmt_dt);
        self.db
            .run(move |conn| {
                diesel::replace_into(automation_runs::table)
                    .values((
                        automation_runs::id.eq(&r.id),
                        automation_runs::automation_id.eq(&auto_id_str),
                        automation_runs::automation_name.eq(&r.automation_name),
                        automation_runs::trigger_event_id.eq(&trig_str),
                        automation_runs::correlation_id.eq(&corr_str),
                        automation_runs::status.eq(&status_str),
                        automation_runs::invoked_commands_json.eq(&invoked_str),
                        automation_runs::summary.eq(&r.summary),
                        automation_runs::started_at.eq(&started_str),
                        automation_runs::completed_at.eq(&completed_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_automation_runs(&self, limit: i64) -> StorageResult<Vec<AutomationRun>> {
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                );
                let rows: Vec<Row> = automation_runs::table
                    .select((
                        automation_runs::id,
                        automation_runs::automation_id,
                        automation_runs::automation_name,
                        automation_runs::trigger_event_id,
                        automation_runs::correlation_id,
                        automation_runs::status,
                        automation_runs::invoked_commands_json,
                        automation_runs::summary,
                        automation_runs::started_at,
                        automation_runs::completed_at,
                    ))
                    .order(automation_runs::started_at.desc())
                    .limit(limit.clamp(1, 200))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let automation_id: AutomationId = r.1.parse().unwrap_or_default();
                    let status: AutomationRunStatus = serde_from_tag(&r.5)?;
                    out.push(AutomationRun {
                        id: r.0,
                        automation_id,
                        automation_name: r.2,
                        trigger_event_id: r.3.as_deref().and_then(|s| s.parse().ok()),
                        correlation_id: r.4.parse().unwrap_or_default(),
                        status,
                        invoked_commands: serde_json::from_str(&r.6)?,
                        summary: r.7,
                        started_at: parse_dt(&r.8),
                        completed_at: r.9.as_deref().map(parse_dt),
                    });
                }
                Ok(out)
            })
            .await
    }
}
