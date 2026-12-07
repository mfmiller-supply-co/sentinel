#![allow(clippy::type_complexity)]

use chrono::{DateTime, Utc};
use diesel::prelude::*;

use sentinel_core::{
    CommandExecution, CommandExecutionId, CommandStatus, CorrelationId, DomainEvent, EventId,
    ResourceId,
};

use crate::crypto::redact_json;
use crate::pool::{StorageError, StorageResult};
use crate::schema::{audit_records, command_executions, domain_events};

use super::{AuditRecord, Store, fmt_dt, parse_dt, serde_from_tag, serde_to_tag};

impl Store {
    // ==================== COMMAND EXECUTIONS ====================

    pub async fn save_command_execution(&self, exec: &CommandExecution) -> StorageResult<()> {
        let e = exec.clone();
        let id_str = e.id.to_string();
        let res_str = e.resource_id.map(|r| r.to_string());
        let actor_str = e.actor_id.to_string();
        let transport_str = serde_to_tag(&e.transport)?;
        let corr_str = e.correlation_id.to_string();
        let status_str = serde_to_tag(&e.status)?;
        let input_str = serde_json::to_string(&redact_json(&e.input_redacted))?;
        let output_str = e.output.as_ref().map(serde_json::to_string).transpose()?;
        let created_str = fmt_dt(e.created_at);
        let completed_str = e.completed_at.map(fmt_dt);

        self.db
            .run(move |conn| {
                diesel::replace_into(command_executions::table)
                    .values((
                        command_executions::id.eq(&id_str),
                        command_executions::command_name.eq(&e.command_name),
                        command_executions::resource_id.eq(&res_str),
                        command_executions::actor_id.eq(&actor_str),
                        command_executions::actor_label.eq(&e.actor_label),
                        command_executions::transport.eq(&transport_str),
                        command_executions::correlation_id.eq(&corr_str),
                        command_executions::idempotency_key.eq(&e.idempotency_key),
                        command_executions::status.eq(&status_str),
                        command_executions::input_redacted_json.eq(&input_str),
                        command_executions::output_json.eq(&output_str),
                        command_executions::error_message.eq(&e.error_message),
                        command_executions::created_at.eq(&created_str),
                        command_executions::completed_at.eq(&completed_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn find_command_by_idempotency_key(
        &self,
        key: String,
    ) -> StorageResult<Option<CommandExecution>> {
        self.db
            .run(move |conn| {
                let row: Option<CommandExecRow> = command_executions::table
                    .filter(command_executions::idempotency_key.eq(&key))
                    .select(command_exec_columns())
                    .first(conn)
                    .optional()?;
                row.map(row_to_command_exec).transpose()
            })
            .await
    }

    pub async fn list_command_executions(
        &self,
        limit: i64,
    ) -> StorageResult<Vec<CommandExecution>> {
        self.db
            .run(move |conn| {
                let rows: Vec<CommandExecRow> = command_executions::table
                    .select(command_exec_columns())
                    .order(command_executions::created_at.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                rows.into_iter().map(row_to_command_exec).collect()
            })
            .await
    }

    // ==================== DOMAIN EVENTS & AUDIT ====================

    pub async fn insert_event(&self, event: &DomainEvent) -> StorageResult<()> {
        if !event.persist {
            return Ok(());
        }
        let ev = event.clone();
        let id_str = ev.id.to_string();
        let res_str = ev.resource_id.map(|r| r.to_string());
        let ts_str = fmt_dt(ev.timestamp);
        let corr_str = ev.correlation_id.map(|c| c.to_string());
        let cause_str = ev.causation_id.map(|c| c.to_string());
        let sev_str = serde_to_tag(&ev.severity)?;
        let payload_str = serde_json::to_string(&redact_json(&ev.payload))?;
        self.db
            .run(move |conn| {
                diesel::insert_or_ignore_into(domain_events::table)
                    .values((
                        domain_events::id.eq(&id_str),
                        domain_events::event_type.eq(&ev.event_type),
                        domain_events::schema_version.eq(ev.schema_version as i32),
                        domain_events::source.eq(&ev.source),
                        domain_events::resource_id.eq(&res_str),
                        domain_events::timestamp.eq(&ts_str),
                        domain_events::correlation_id.eq(&corr_str),
                        domain_events::causation_id.eq(&cause_str),
                        domain_events::severity.eq(&sev_str),
                        domain_events::payload_json.eq(&payload_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_events(
        &self,
        resource_id: Option<ResourceId>,
        correlation_id: Option<CorrelationId>,
        limit: i64,
    ) -> StorageResult<Vec<DomainEvent>> {
        let res_filter = resource_id.map(|r| r.to_string());
        let corr_filter = correlation_id.map(|c| c.to_string());
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    i32,
                    String,
                    Option<String>,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                );
                let mut query = domain_events::table
                    .select((
                        domain_events::id,
                        domain_events::event_type,
                        domain_events::schema_version,
                        domain_events::source,
                        domain_events::resource_id,
                        domain_events::timestamp,
                        domain_events::correlation_id,
                        domain_events::causation_id,
                        domain_events::severity,
                        domain_events::payload_json,
                    ))
                    .into_boxed();
                if let Some(ref rf) = res_filter {
                    query = query.filter(domain_events::resource_id.eq(rf));
                }
                if let Some(ref cf) = corr_filter {
                    query = query.filter(domain_events::correlation_id.eq(cf));
                }
                let rows: Vec<Row> = query
                    .order(domain_events::timestamp.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: EventId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(DomainEvent {
                        id,
                        event_type: r.1,
                        schema_version: r.2.max(1) as u32,
                        source: r.3,
                        resource_id: r.4.as_deref().and_then(|s| s.parse().ok()),
                        timestamp: parse_dt(&r.5),
                        correlation_id: r.6.as_deref().and_then(|s| s.parse().ok()),
                        causation_id: r.7.as_deref().and_then(|s| s.parse().ok()),
                        severity: serde_from_tag(&r.8)?,
                        payload: serde_json::from_str(&r.9)?,
                        persist: true,
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn list_events_by_type_since(
        &self,
        event_type: &str,
        since: DateTime<Utc>,
        limit: i64,
    ) -> StorageResult<Vec<DomainEvent>> {
        let ev_type = event_type.to_string();
        let since_str = since.to_rfc3339();
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    i32,
                    String,
                    Option<String>,
                    String,
                    Option<String>,
                    Option<String>,
                    String,
                    String,
                );
                let rows: Vec<Row> = domain_events::table
                    .select((
                        domain_events::id,
                        domain_events::event_type,
                        domain_events::schema_version,
                        domain_events::source,
                        domain_events::resource_id,
                        domain_events::timestamp,
                        domain_events::correlation_id,
                        domain_events::causation_id,
                        domain_events::severity,
                        domain_events::payload_json,
                    ))
                    .filter(domain_events::event_type.eq(&ev_type))
                    .filter(domain_events::timestamp.ge(&since_str))
                    .order(domain_events::timestamp.asc())
                    .limit(limit.clamp(1, 10_000))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    let id: EventId =
                        r.0.parse()
                            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
                    out.push(DomainEvent {
                        id,
                        event_type: r.1,
                        schema_version: r.2.max(1) as u32,
                        source: r.3,
                        resource_id: r.4.as_deref().and_then(|s| s.parse().ok()),
                        timestamp: parse_dt(&r.5),
                        correlation_id: r.6.as_deref().and_then(|s| s.parse().ok()),
                        causation_id: r.7.as_deref().and_then(|s| s.parse().ok()),
                        severity: serde_from_tag(&r.8)?,
                        payload: serde_json::from_str(&r.9)?,
                        persist: true,
                    });
                }
                Ok(out)
            })
            .await
    }

    pub async fn insert_audit(&self, record: &AuditRecord) -> StorageResult<()> {
        let r = record.clone();
        let actor_str = r.actor_id.to_string();
        let transport_str = serde_to_tag(&r.transport)?;
        let corr_str = r.correlation_id.to_string();
        let detail_str = serde_json::to_string(&redact_json(&r.detail))?;
        let created_str = fmt_dt(r.created_at);
        self.db
            .run(move |conn| {
                diesel::insert_into(audit_records::table)
                    .values((
                        audit_records::id.eq(&r.id),
                        audit_records::actor_id.eq(&actor_str),
                        audit_records::actor_label.eq(&r.actor_label),
                        audit_records::transport.eq(&transport_str),
                        audit_records::action.eq(&r.action),
                        audit_records::target_type.eq(&r.target_type),
                        audit_records::target_id.eq(&r.target_id),
                        audit_records::outcome.eq(&r.outcome),
                        audit_records::correlation_id.eq(&corr_str),
                        audit_records::detail_json.eq(&detail_str),
                        audit_records::created_at.eq(&created_str),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await
    }

    pub async fn list_audit_records(&self, limit: i64) -> StorageResult<Vec<AuditRecord>> {
        self.db
            .run(move |conn| {
                type Row = (
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                    String,
                );
                let rows: Vec<Row> = audit_records::table
                    .select((
                        audit_records::id,
                        audit_records::actor_id,
                        audit_records::actor_label,
                        audit_records::transport,
                        audit_records::action,
                        audit_records::target_type,
                        audit_records::target_id,
                        audit_records::outcome,
                        audit_records::correlation_id,
                        audit_records::detail_json,
                        audit_records::created_at,
                    ))
                    .order(audit_records::created_at.desc())
                    .limit(limit.clamp(1, 500))
                    .load(conn)?;
                let mut out = Vec::with_capacity(rows.len());
                for r in rows {
                    out.push(AuditRecord {
                        id: r.0,
                        actor_id: r.1.parse().unwrap_or_default(),
                        actor_label: r.2,
                        transport: serde_from_tag(&r.3)?,
                        action: r.4,
                        target_type: r.5,
                        target_id: r.6,
                        outcome: r.7,
                        correlation_id: r.8.parse().unwrap_or_default(),
                        detail: serde_json::from_str(&r.9)?,
                        created_at: parse_dt(&r.10),
                    });
                }
                Ok(out)
            })
            .await
    }
}

type CommandExecRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
);

#[allow(clippy::type_complexity)]
fn command_exec_columns() -> (
    command_executions::id,
    command_executions::command_name,
    command_executions::resource_id,
    command_executions::actor_id,
    command_executions::actor_label,
    command_executions::transport,
    command_executions::correlation_id,
    command_executions::idempotency_key,
    command_executions::status,
    command_executions::input_redacted_json,
    command_executions::output_json,
    command_executions::error_message,
    command_executions::created_at,
    command_executions::completed_at,
) {
    (
        command_executions::id,
        command_executions::command_name,
        command_executions::resource_id,
        command_executions::actor_id,
        command_executions::actor_label,
        command_executions::transport,
        command_executions::correlation_id,
        command_executions::idempotency_key,
        command_executions::status,
        command_executions::input_redacted_json,
        command_executions::output_json,
        command_executions::error_message,
        command_executions::created_at,
        command_executions::completed_at,
    )
}

fn row_to_command_exec(r: CommandExecRow) -> StorageResult<CommandExecution> {
    let id: CommandExecutionId =
        r.0.parse()
            .map_err(|_| StorageError::NotFound(r.0.clone()))?;
    let status: CommandStatus = serde_from_tag(&r.8)?;
    Ok(CommandExecution {
        id,
        command_name: r.1,
        resource_id: r.2.as_deref().and_then(|s| s.parse().ok()),
        actor_id: r.3.parse().unwrap_or_default(),
        actor_label: r.4,
        transport: serde_from_tag(&r.5)?,
        correlation_id: r.6.parse().unwrap_or_default(),
        idempotency_key: r.7,
        status,
        input_redacted: serde_json::from_str(&r.9)?,
        output: r.10.as_deref().map(serde_json::from_str).transpose()?,
        error_message: r.11,
        created_at: parse_dt(&r.12),
        completed_at: r.13.as_deref().map(parse_dt),
    })
}
