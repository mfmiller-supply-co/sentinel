//! Storage repository for autonomous agent operations:
//! - Tier-1 persisted pending approvals (`ai_pending_actions`) with expiry & audit linkage
//! - Proactive event-driven triage briefs (`ai_triage_briefs`)
//! - Per-actor assistant persona preferences (`ai_actor_preferences`)
//! - Bounded WAL-friendly historical retention pruner across high-volume telemetry/event tables.

use std::collections::HashMap;

use chrono::{DateTime, Duration, Utc};
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::{
    ai_actor_preferences, ai_pending_actions, ai_routines, ai_runbook_patch_revisions,
    ai_scheduled_timers, ai_triage_briefs,
};

fn parse_dt(raw: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

// ── Persisted Tier-1 Pending Actions ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiPendingActionRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub message_id: Option<String>,
    pub trace_index: Option<i32>,
    pub actor_id: String,
    pub tool_name: String,
    pub arguments: Value,
    pub preview: Value,
    /// `"pending"` | `"approved"` | `"denied"` | `"expired"`
    pub status: String,
    pub expires_at: DateTime<Utc>,
    pub decided_by: Option<String>,
    pub decided_at: Option<DateTime<Utc>>,
    pub execution_result: Option<Value>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiPendingAction {
    pub session_id: Option<String>,
    pub message_id: Option<String>,
    pub trace_index: Option<i32>,
    pub actor_id: String,
    pub tool_name: String,
    pub arguments: Value,
    pub preview: Value,
    pub ttl_seconds: i64,
}

#[derive(Debug, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_pending_actions)]
struct AiPendingActionRow {
    id: String,
    session_id: Option<String>,
    message_id: Option<String>,
    trace_index: Option<i32>,
    actor_id: String,
    tool_name: String,
    arguments_json: String,
    preview_json: String,
    status: String,
    expires_at: String,
    decided_by: Option<String>,
    decided_at: Option<String>,
    execution_result_json: Option<String>,
    created_at: String,
}

impl From<AiPendingActionRow> for AiPendingActionRecord {
    fn from(r: AiPendingActionRow) -> Self {
        Self {
            id: r.id,
            session_id: r.session_id,
            message_id: r.message_id,
            trace_index: r.trace_index,
            actor_id: r.actor_id,
            tool_name: r.tool_name,
            arguments: serde_json::from_str(&r.arguments_json).unwrap_or_else(|_| json!({})),
            preview: serde_json::from_str(&r.preview_json).unwrap_or_else(|_| json!({})),
            status: r.status,
            expires_at: parse_dt(&r.expires_at),
            decided_by: r.decided_by,
            decided_at: r.decided_at.as_deref().map(parse_dt),
            execution_result: r
                .execution_result_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok()),
            created_at: parse_dt(&r.created_at),
        }
    }
}

// ── Event-Driven Autonomous Triage Briefs ────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTriageBriefRecord {
    pub id: String,
    pub trigger_key: String,
    pub trigger_kind: String,
    /// `"critical"` | `"warning"` | `"info"`
    pub severity: String,
    pub title: String,
    pub summary: String,
    pub findings: Vec<Value>,
    pub recommended_actions: Vec<Value>,
    /// `"open"` | `"acknowledged"` | `"dismissed"`
    pub status: String,
    pub session_id: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiTriageBrief {
    pub trigger_key: String,
    pub trigger_kind: String,
    pub severity: String,
    pub title: String,
    pub summary: String,
    pub findings: Vec<Value>,
    pub recommended_actions: Vec<Value>,
    pub session_id: Option<String>,
}

#[derive(Debug, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_triage_briefs)]
struct AiTriageBriefRow {
    id: String,
    trigger_key: String,
    trigger_kind: String,
    severity: String,
    title: String,
    summary: String,
    findings_json: String,
    recommended_actions_json: String,
    status: String,
    session_id: Option<String>,
    created_at: String,
}

impl From<AiTriageBriefRow> for AiTriageBriefRecord {
    fn from(r: AiTriageBriefRow) -> Self {
        Self {
            id: r.id,
            trigger_key: r.trigger_key,
            trigger_kind: r.trigger_kind,
            severity: r.severity,
            title: r.title,
            summary: r.summary,
            findings: serde_json::from_str(&r.findings_json).unwrap_or_default(),
            recommended_actions: serde_json::from_str(&r.recommended_actions_json)
                .unwrap_or_default(),
            status: r.status,
            session_id: r.session_id,
            created_at: parse_dt(&r.created_at),
        }
    }
}

// ── Per-Actor Assistant Persona Preferences ──────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiActorPreferenceRecord {
    pub actor_id: String,
    /// `"operator"` | `"household"`
    pub persona: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_actor_preferences)]
struct AiActorPreferenceRow {
    actor_id: String,
    persona: String,
    updated_at: String,
}

impl From<AiActorPreferenceRow> for AiActorPreferenceRecord {
    fn from(r: AiActorPreferenceRow) -> Self {
        Self {
            actor_id: r.actor_id,
            persona: r.persona,
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

// ── Versioned Runbook Patch Revisions & Quarantine Snapshots ─────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiRunbookPatchRevisionRecord {
    pub id: String,
    pub slug: String,
    pub filename: String,
    pub rationale: String,
    pub pre_patch_markdown: String,
    pub post_patch_markdown: String,
    pub unified_diff: String,
    /// `"authoritative_manual"` | `"agent_draft"` | `"incident_note"`
    pub trust_tier: String,
    /// `"applied_unpromoted"` | `"quarantined"` | `"promoted"` | `"rolled_back"` | `"expired"`
    pub status: String,
    pub triage_brief_id: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_by: String,
    pub promoted_by: Option<String>,
    pub promoted_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiRunbookPatchRevision {
    pub slug: String,
    pub filename: String,
    pub rationale: String,
    pub pre_patch_markdown: String,
    pub post_patch_markdown: String,
    pub unified_diff: String,
    pub trust_tier: String,
    pub status: String,
    pub triage_brief_id: Option<String>,
    pub ttl_hours: Option<i64>,
    pub created_by: String,
}

#[derive(Debug, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_runbook_patch_revisions)]
struct AiRunbookPatchRevisionRow {
    id: String,
    slug: String,
    filename: String,
    rationale: String,
    pre_patch_markdown: String,
    post_patch_markdown: String,
    unified_diff: String,
    trust_tier: String,
    status: String,
    triage_brief_id: Option<String>,
    expires_at: Option<String>,
    created_by: String,
    promoted_by: Option<String>,
    promoted_at: Option<String>,
    created_at: String,
}

impl From<AiRunbookPatchRevisionRow> for AiRunbookPatchRevisionRecord {
    fn from(r: AiRunbookPatchRevisionRow) -> Self {
        Self {
            id: r.id,
            slug: r.slug,
            filename: r.filename,
            rationale: r.rationale,
            pre_patch_markdown: r.pre_patch_markdown,
            post_patch_markdown: r.post_patch_markdown,
            unified_diff: r.unified_diff,
            trust_tier: r.trust_tier,
            status: r.status,
            triage_brief_id: r.triage_brief_id,
            expires_at: r.expires_at.as_deref().map(parse_dt),
            created_by: r.created_by,
            promoted_by: r.promoted_by,
            promoted_at: r.promoted_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
        }
    }
}

// ── Historical Retention Prune Report ────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RetentionPruneReport {
    pub telemetry_points_deleted: usize,
    pub domain_events_deleted: usize,
    pub house_observations_deleted: usize,
    pub triage_briefs_deleted: usize,
    pub expired_pending_actions_deleted: usize,
    pub wal_checkpointed: bool,
}

impl Store {
    // ── Pending Actions CRUD ─────────────────────────────────────────────────

    pub async fn create_ai_pending_action(
        &self,
        input: NewAiPendingAction,
    ) -> StorageResult<AiPendingActionRecord> {
        let now = Utc::now();
        let ttl = input.ttl_seconds.clamp(60, 86_400);
        let expires_at = now + Duration::seconds(ttl);
        let id = format!("apa-{}", Uuid::now_v7());
        let row = AiPendingActionRow {
            id: id.clone(),
            session_id: input.session_id.clone(),
            message_id: input.message_id.clone(),
            trace_index: input.trace_index,
            actor_id: input.actor_id.clone(),
            tool_name: input.tool_name.clone(),
            arguments_json: serde_json::to_string(&input.arguments).unwrap_or_else(|_| "{}".into()),
            preview_json: serde_json::to_string(&input.preview).unwrap_or_else(|_| "{}".into()),
            status: "pending".into(),
            expires_at: expires_at.to_rfc3339(),
            decided_by: None,
            decided_at: None,
            execution_result_json: None,
            created_at: now.to_rfc3339(),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_pending_actions::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiPendingActionRecord {
            id,
            session_id: input.session_id,
            message_id: input.message_id,
            trace_index: input.trace_index,
            actor_id: input.actor_id,
            tool_name: input.tool_name,
            arguments: input.arguments,
            preview: input.preview,
            status: "pending".into(),
            expires_at,
            decided_by: None,
            decided_at: None,
            execution_result: None,
            created_at: now,
        })
    }

    pub async fn attach_pending_action_message(
        &self,
        action_id: &str,
        session_id: &str,
        message_id: &str,
        trace_index: i32,
    ) -> StorageResult<bool> {
        let aid = action_id.to_string();
        let sid = session_id.to_string();
        let mid = message_id.to_string();
        self.db
            .run(move |conn| {
                let updated = diesel::update(
                    ai_pending_actions::table.filter(ai_pending_actions::id.eq(&aid)),
                )
                .set((
                    ai_pending_actions::session_id.eq(Some(sid)),
                    ai_pending_actions::message_id.eq(Some(mid)),
                    ai_pending_actions::trace_index.eq(Some(trace_index)),
                ))
                .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    pub async fn get_ai_pending_action(
        &self,
        action_id: &str,
    ) -> StorageResult<Option<AiPendingActionRecord>> {
        let aid = action_id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiPendingActionRow> = ai_pending_actions::table
                    .filter(ai_pending_actions::id.eq(&aid))
                    .select(AiPendingActionRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiPendingActionRecord::from))
            })
            .await
    }

    pub async fn list_ai_pending_actions(
        &self,
        session_id: Option<&str>,
        status_filter: Option<&str>,
        limit: i64,
    ) -> StorageResult<Vec<AiPendingActionRecord>> {
        let sid = session_id.map(str::to_string);
        let status = status_filter.map(str::to_string);
        let cap = limit.clamp(1, 100);
        let now_str = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                // Mark expired pending actions cleanly before listing
                let _ = diesel::update(
                    ai_pending_actions::table
                        .filter(ai_pending_actions::status.eq("pending"))
                        .filter(ai_pending_actions::expires_at.lt(&now_str)),
                )
                .set(ai_pending_actions::status.eq("expired"))
                .execute(conn);

                let mut stmt = ai_pending_actions::table.into_boxed();
                if let Some(ref s) = sid {
                    stmt = stmt.filter(ai_pending_actions::session_id.eq(s));
                }
                if let Some(ref st) = status {
                    stmt = stmt.filter(ai_pending_actions::status.eq(st));
                }
                let rows: Vec<AiPendingActionRow> = stmt
                    .order(ai_pending_actions::created_at.desc())
                    .limit(cap)
                    .select(AiPendingActionRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiPendingActionRecord::from).collect())
            })
            .await
    }

    pub async fn decide_ai_pending_action(
        &self,
        action_id: &str,
        new_status: &str,
        decided_by: &str,
        execution_result: Option<&Value>,
    ) -> StorageResult<bool> {
        let aid = action_id.to_string();
        let st = new_status.to_string();
        let who = decided_by.to_string();
        let now_str = Utc::now().to_rfc3339();
        let exec_json = execution_result.and_then(|v| serde_json::to_string(v).ok());
        self.db
            .run(move |conn| {
                let updated = diesel::update(
                    ai_pending_actions::table.filter(ai_pending_actions::id.eq(&aid)),
                )
                .set((
                    ai_pending_actions::status.eq(st),
                    ai_pending_actions::decided_by.eq(Some(who)),
                    ai_pending_actions::decided_at.eq(Some(now_str)),
                    ai_pending_actions::execution_result_json.eq(exec_json),
                ))
                .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    // ── Autonomous Triage Briefs CRUD ────────────────────────────────────────

    pub async fn create_ai_triage_brief(
        &self,
        input: NewAiTriageBrief,
    ) -> StorageResult<AiTriageBriefRecord> {
        let now = Utc::now();
        let id = format!("atb-{}", Uuid::now_v7());
        let row = AiTriageBriefRow {
            id: id.clone(),
            trigger_key: input.trigger_key.clone(),
            trigger_kind: input.trigger_kind.clone(),
            severity: input.severity.clone(),
            title: input.title.clone(),
            summary: input.summary.clone(),
            findings_json: serde_json::to_string(&input.findings).unwrap_or_else(|_| "[]".into()),
            recommended_actions_json: serde_json::to_string(&input.recommended_actions)
                .unwrap_or_else(|_| "[]".into()),
            status: "open".into(),
            session_id: input.session_id.clone(),
            created_at: now.to_rfc3339(),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_triage_briefs::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiTriageBriefRecord {
            id,
            trigger_key: input.trigger_key,
            trigger_kind: input.trigger_kind,
            severity: input.severity,
            title: input.title,
            summary: input.summary,
            findings: input.findings,
            recommended_actions: input.recommended_actions,
            status: "open".into(),
            session_id: input.session_id,
            created_at: now,
        })
    }

    pub async fn list_ai_triage_briefs(
        &self,
        status_filter: Option<&str>,
        limit: i64,
    ) -> StorageResult<Vec<AiTriageBriefRecord>> {
        let st = status_filter.map(str::to_string);
        let cap = limit.clamp(1, 100);
        self.db
            .run(move |conn| {
                let mut stmt = ai_triage_briefs::table.into_boxed();
                if let Some(ref s) = st {
                    stmt = stmt.filter(ai_triage_briefs::status.eq(s));
                }
                let rows: Vec<AiTriageBriefRow> = stmt
                    .order(ai_triage_briefs::created_at.desc())
                    .limit(cap)
                    .select(AiTriageBriefRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiTriageBriefRecord::from).collect())
            })
            .await
    }

    pub async fn update_ai_triage_brief_status(
        &self,
        brief_id: &str,
        status: &str,
    ) -> StorageResult<bool> {
        let bid = brief_id.to_string();
        let st = status.to_string();
        self.db
            .run(move |conn| {
                let updated =
                    diesel::update(ai_triage_briefs::table.filter(ai_triage_briefs::id.eq(&bid)))
                        .set(ai_triage_briefs::status.eq(st))
                        .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    pub async fn latest_triage_brief_for_trigger(
        &self,
        trigger_key: &str,
    ) -> StorageResult<Option<AiTriageBriefRecord>> {
        let tk = trigger_key.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiTriageBriefRow> = ai_triage_briefs::table
                    .filter(ai_triage_briefs::trigger_key.eq(&tk))
                    .order(ai_triage_briefs::created_at.desc())
                    .select(AiTriageBriefRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiTriageBriefRecord::from))
            })
            .await
    }

    pub async fn count_triage_briefs_since(&self, since: DateTime<Utc>) -> StorageResult<i64> {
        let since_str = since.to_rfc3339();
        self.db
            .run(move |conn| {
                let cnt: i64 = ai_triage_briefs::table
                    .filter(ai_triage_briefs::created_at.ge(&since_str))
                    .count()
                    .get_result(conn)?;
                Ok(cnt)
            })
            .await
    }

    // ── Per-Actor Assistant Persona Preferences ──────────────────────────────

    pub async fn get_ai_actor_preference(
        &self,
        actor_id: &str,
    ) -> StorageResult<Option<AiActorPreferenceRecord>> {
        let aid = actor_id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiActorPreferenceRow> = ai_actor_preferences::table
                    .filter(ai_actor_preferences::actor_id.eq(&aid))
                    .select(AiActorPreferenceRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiActorPreferenceRecord::from))
            })
            .await
    }

    pub async fn upsert_ai_actor_preference(
        &self,
        actor_id: &str,
        persona: &str,
    ) -> StorageResult<AiActorPreferenceRecord> {
        let now = Utc::now();
        let aid = actor_id.to_string();
        let p = if persona.eq_ignore_ascii_case("household") {
            "household".to_string()
        } else {
            "operator".to_string()
        };
        let row = AiActorPreferenceRow {
            actor_id: aid.clone(),
            persona: p.clone(),
            updated_at: now.to_rfc3339(),
        };
        let p_upd = p.clone();
        let now_upd = now.to_rfc3339();
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_actor_preferences::table)
                    .values(&row)
                    .on_conflict(ai_actor_preferences::actor_id)
                    .do_update()
                    .set((
                        ai_actor_preferences::persona.eq(&p_upd),
                        ai_actor_preferences::updated_at.eq(&now_upd),
                    ))
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiActorPreferenceRecord {
            actor_id: aid,
            persona: p,
            updated_at: now,
        })
    }

    // ── Versioned Runbook Patch Revisions & Quarantine CRUD ──────────────────

    pub async fn create_runbook_patch_revision(
        &self,
        input: NewAiRunbookPatchRevision,
    ) -> StorageResult<AiRunbookPatchRevisionRecord> {
        let now = Utc::now();
        let id = format!("rpr-{}", Uuid::now_v7());
        let expires_at = input
            .ttl_hours
            .map(|h| now + Duration::hours(h.clamp(1, 24 * 30)));
        let row = AiRunbookPatchRevisionRow {
            id: id.clone(),
            slug: input.slug.clone(),
            filename: input.filename.clone(),
            rationale: input.rationale.clone(),
            pre_patch_markdown: input.pre_patch_markdown.clone(),
            post_patch_markdown: input.post_patch_markdown.clone(),
            unified_diff: input.unified_diff.clone(),
            trust_tier: input.trust_tier.clone(),
            status: input.status.clone(),
            triage_brief_id: input.triage_brief_id.clone(),
            expires_at: expires_at.map(|dt| dt.to_rfc3339()),
            created_by: input.created_by.clone(),
            promoted_by: None,
            promoted_at: None,
            created_at: now.to_rfc3339(),
        };
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_runbook_patch_revisions::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(())
            })
            .await?;
        Ok(AiRunbookPatchRevisionRecord {
            id,
            slug: input.slug,
            filename: input.filename,
            rationale: input.rationale,
            pre_patch_markdown: input.pre_patch_markdown,
            post_patch_markdown: input.post_patch_markdown,
            unified_diff: input.unified_diff,
            trust_tier: input.trust_tier,
            status: input.status,
            triage_brief_id: input.triage_brief_id,
            expires_at,
            created_by: input.created_by,
            promoted_by: None,
            promoted_at: None,
            created_at: now,
        })
    }

    pub async fn get_runbook_patch_revision(
        &self,
        revision_id: &str,
    ) -> StorageResult<Option<AiRunbookPatchRevisionRecord>> {
        let rid = revision_id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiRunbookPatchRevisionRow> = ai_runbook_patch_revisions::table
                    .filter(ai_runbook_patch_revisions::id.eq(&rid))
                    .select(AiRunbookPatchRevisionRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiRunbookPatchRevisionRecord::from))
            })
            .await
    }

    pub async fn list_runbook_patch_revisions(
        &self,
        slug_filter: Option<&str>,
        status_filter: Option<&str>,
        limit: i64,
    ) -> StorageResult<Vec<AiRunbookPatchRevisionRecord>> {
        let slug = slug_filter.map(str::to_string);
        let status = status_filter.map(str::to_string);
        let cap = limit.clamp(1, 100);
        let now_str = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                // Expire any quarantined incident claims past their TTL
                let _ = diesel::update(
                    ai_runbook_patch_revisions::table
                        .filter(ai_runbook_patch_revisions::status.eq("quarantined"))
                        .filter(ai_runbook_patch_revisions::expires_at.lt(&now_str)),
                )
                .set(ai_runbook_patch_revisions::status.eq("expired"))
                .execute(conn);

                let mut stmt = ai_runbook_patch_revisions::table.into_boxed();
                if let Some(ref sl) = slug {
                    stmt = stmt.filter(ai_runbook_patch_revisions::slug.eq(sl));
                }
                if let Some(ref st) = status {
                    stmt = stmt.filter(ai_runbook_patch_revisions::status.eq(st));
                }
                let rows: Vec<AiRunbookPatchRevisionRow> = stmt
                    .order(ai_runbook_patch_revisions::created_at.desc())
                    .limit(cap)
                    .select(AiRunbookPatchRevisionRow::as_select())
                    .load(conn)?;
                Ok(rows
                    .into_iter()
                    .map(AiRunbookPatchRevisionRecord::from)
                    .collect())
            })
            .await
    }

    /// Returns the latest active unpromoted revision (`applied_unpromoted` or `quarantined`)
    /// keyed by Runbook `slug` so the vector indexer can tag unmerged agent patches accurately.
    pub async fn latest_active_unpromoted_revisions_by_slug(
        &self,
    ) -> StorageResult<HashMap<String, AiRunbookPatchRevisionRecord>> {
        let now_str = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                let _ = diesel::update(
                    ai_runbook_patch_revisions::table
                        .filter(ai_runbook_patch_revisions::status.eq("quarantined"))
                        .filter(ai_runbook_patch_revisions::expires_at.lt(&now_str)),
                )
                .set(ai_runbook_patch_revisions::status.eq("expired"))
                .execute(conn);

                let rows: Vec<AiRunbookPatchRevisionRow> = ai_runbook_patch_revisions::table
                    .filter(
                        ai_runbook_patch_revisions::status
                            .eq_any(["applied_unpromoted", "quarantined"]),
                    )
                    .order(ai_runbook_patch_revisions::created_at.desc())
                    .select(AiRunbookPatchRevisionRow::as_select())
                    .load(conn)?;
                let mut map = HashMap::new();
                for r in rows {
                    map.entry(r.slug.clone())
                        .or_insert_with(|| AiRunbookPatchRevisionRecord::from(r));
                }
                Ok(map)
            })
            .await
    }

    pub async fn update_runbook_patch_revision_status(
        &self,
        revision_id: &str,
        new_status: &str,
        new_trust_tier: &str,
        promoted_by: Option<&str>,
    ) -> StorageResult<bool> {
        let rid = revision_id.to_string();
        let st = new_status.to_string();
        let tier = new_trust_tier.to_string();
        let pby = promoted_by.map(str::to_string);
        let pat = promoted_by.map(|_| Utc::now().to_rfc3339());
        self.db
            .run(move |conn| {
                let updated = diesel::update(
                    ai_runbook_patch_revisions::table
                        .filter(ai_runbook_patch_revisions::id.eq(&rid)),
                )
                .set((
                    ai_runbook_patch_revisions::status.eq(st),
                    ai_runbook_patch_revisions::trust_tier.eq(tier),
                    ai_runbook_patch_revisions::promoted_by.eq(pby),
                    ai_runbook_patch_revisions::promoted_at.eq(pat),
                ))
                .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    // ── Bounded WAL-Friendly Historical Retention Pruner ─────────────────────

    /// Deletes expired rows in bounded batches (`<= 10_000` per table per pass) so SQLite WAL
    /// never suffers long write-lock stalls, then runs `PRAGMA wal_checkpoint(TRUNCATE)` & `PRAGMA optimize`.
    pub async fn prune_historical_tables_batched(
        &self,
        telemetry_days: i64,
        domain_events_days: i64,
        house_obs_days: i64,
        triage_days: i64,
        pending_action_days: i64,
    ) -> StorageResult<RetentionPruneReport> {
        let now = Utc::now();
        let tel_cutoff = (now - Duration::days(telemetry_days.max(1))).to_rfc3339();
        let ev_cutoff = (now - Duration::days(domain_events_days.max(1))).to_rfc3339();
        let obs_cutoff = (now - Duration::days(house_obs_days.max(1))).to_rfc3339();
        let triage_cutoff = (now - Duration::days(triage_days.max(1))).to_rfc3339();
        let pending_cutoff = (now - Duration::days(pending_action_days.max(1))).to_rfc3339();

        self.db
            .run(move |conn| {
                let mut report = RetentionPruneReport::default();

                // Delete in bounded 10k-row chunks (up to 5 chunks per table per maintenance cycle)
                // so active dashboard writes stay sub-millisecond.
                for _ in 0..5 {
                    let deleted = diesel::sql_query(
                        "DELETE FROM telemetry_points WHERE rowid IN (SELECT rowid FROM telemetry_points WHERE ts < ?1 LIMIT 10000)",
                    )
                    .bind::<diesel::sql_types::Text, _>(&tel_cutoff)
                    .execute(conn)
                    .unwrap_or(0);
                    report.telemetry_points_deleted += deleted;
                    if deleted < 10_000 {
                        break;
                    }
                }

                for _ in 0..5 {
                    let deleted = diesel::sql_query(
                        "DELETE FROM domain_events WHERE rowid IN (SELECT rowid FROM domain_events WHERE timestamp < ?1 LIMIT 10000)",
                    )
                    .bind::<diesel::sql_types::Text, _>(&ev_cutoff)
                    .execute(conn)
                    .unwrap_or(0);
                    report.domain_events_deleted += deleted;
                    if deleted < 10_000 {
                        break;
                    }
                }

                for _ in 0..5 {
                    let deleted = diesel::sql_query(
                        "DELETE FROM house_observations WHERE rowid IN (SELECT rowid FROM house_observations WHERE observed_at < ?1 LIMIT 10000)",
                    )
                    .bind::<diesel::sql_types::Text, _>(&obs_cutoff)
                    .execute(conn)
                    .unwrap_or(0);
                    report.house_observations_deleted += deleted;
                    if deleted < 10_000 {
                        break;
                    }
                }

                report.triage_briefs_deleted = diesel::sql_query(
                    "DELETE FROM ai_triage_briefs WHERE created_at < ?1 AND status != 'open'",
                )
                .bind::<diesel::sql_types::Text, _>(&triage_cutoff)
                .execute(conn)
                .unwrap_or(0);

                report.expired_pending_actions_deleted = diesel::sql_query(
                    "DELETE FROM ai_pending_actions WHERE created_at < ?1 AND status != 'pending'",
                )
                .bind::<diesel::sql_types::Text, _>(&pending_cutoff)
                .execute(conn)
                .unwrap_or(0);

                let _ = diesel::sql_query(
                    "DELETE FROM ai_scheduled_timers WHERE created_at < ?1 AND status != 'scheduled'",
                )
                .bind::<diesel::sql_types::Text, _>(&pending_cutoff)
                .execute(conn);

                let cp_ok = diesel::sql_query("PRAGMA wal_checkpoint(TRUNCATE);")
                    .execute(conn)
                    .is_ok();
                let _ = diesel::sql_query("PRAGMA optimize;").execute(conn);
                report.wal_checkpointed = cp_ok;

                Ok(report)
            })
            .await
    }

    // ── One-Shot Scheduled Timers ────────────────────────────────────────────

    pub async fn create_ai_scheduled_timer(
        &self,
        new_timer: NewAiScheduledTimer,
    ) -> StorageResult<AiScheduledTimerRecord> {
        let now = Utc::now();
        let duration_secs = new_timer.duration_secs.clamp(5, 86_400);
        let fire_at = now + Duration::seconds(i64::from(duration_secs));
        let row = AiScheduledTimerRow {
            id: Uuid::new_v4().to_string(),
            actor_id: new_timer.actor_id,
            label: new_timer.label,
            action_tool: new_timer.action_tool,
            action_args_json: serde_json::to_string(&new_timer.action_args)
                .unwrap_or_else(|_| "{}".into()),
            duration_secs,
            fire_at: fire_at.to_rfc3339(),
            status: "scheduled".to_string(),
            result_summary: None,
            fired_at: None,
            created_at: now.to_rfc3339(),
        };
        let out = AiScheduledTimerRecord::from(row.clone());
        self.db
            .run(move |conn| {
                diesel::insert_into(ai_scheduled_timers::table)
                    .values(&row)
                    .execute(conn)?;
                Ok(out)
            })
            .await
    }

    pub async fn get_ai_scheduled_timer(
        &self,
        id: &str,
    ) -> StorageResult<Option<AiScheduledTimerRecord>> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let row: Option<AiScheduledTimerRow> = ai_scheduled_timers::table
                    .filter(ai_scheduled_timers::id.eq(&id))
                    .select(AiScheduledTimerRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiScheduledTimerRecord::from))
            })
            .await
    }

    pub async fn list_ai_scheduled_timers(
        &self,
        include_finished: bool,
        limit: i64,
    ) -> StorageResult<Vec<AiScheduledTimerRecord>> {
        let limit = limit.clamp(1, 50);
        self.db
            .run(move |conn| {
                let mut q = ai_scheduled_timers::table.into_boxed();
                if !include_finished {
                    q = q.filter(ai_scheduled_timers::status.eq("scheduled"));
                }
                let rows: Vec<AiScheduledTimerRow> = q
                    .order((
                        ai_scheduled_timers::status.desc(),
                        ai_scheduled_timers::fire_at.asc(),
                    ))
                    .limit(limit)
                    .select(AiScheduledTimerRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiScheduledTimerRecord::from).collect())
            })
            .await
    }

    pub async fn list_due_ai_scheduled_timers(
        &self,
        now: DateTime<Utc>,
    ) -> StorageResult<Vec<AiScheduledTimerRecord>> {
        let now_s = now.to_rfc3339();
        self.db
            .run(move |conn| {
                let rows: Vec<AiScheduledTimerRow> = ai_scheduled_timers::table
                    .filter(ai_scheduled_timers::status.eq("scheduled"))
                    .filter(ai_scheduled_timers::fire_at.le(&now_s))
                    .order(ai_scheduled_timers::fire_at.asc())
                    .limit(20)
                    .select(AiScheduledTimerRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiScheduledTimerRecord::from).collect())
            })
            .await
    }

    pub async fn claim_ai_scheduled_timer(&self, id: &str) -> StorageResult<bool> {
        let id = id.to_string();
        self.db
            .run(move |conn| {
                let updated = diesel::update(
                    ai_scheduled_timers::table
                        .filter(ai_scheduled_timers::id.eq(&id))
                        .filter(ai_scheduled_timers::status.eq("scheduled")),
                )
                .set(ai_scheduled_timers::status.eq("running"))
                .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    pub async fn finish_ai_scheduled_timer(
        &self,
        id: &str,
        status: &str,
        result_summary: Option<String>,
    ) -> StorageResult<bool> {
        let id = id.to_string();
        let status = status.to_string();
        let fired_at = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                let updated = diesel::update(
                    ai_scheduled_timers::table.filter(ai_scheduled_timers::id.eq(&id)),
                )
                .set((
                    ai_scheduled_timers::status.eq(&status),
                    ai_scheduled_timers::result_summary.eq(&result_summary),
                    ai_scheduled_timers::fired_at.eq(Some(&fired_at)),
                ))
                .execute(conn)?;
                Ok(updated > 0)
            })
            .await
    }

    pub async fn extend_ai_scheduled_timer(
        &self,
        id: &str,
        add_seconds: i32,
    ) -> StorageResult<Option<AiScheduledTimerRecord>> {
        let id = id.to_string();
        let add_seconds = add_seconds.clamp(10, 43_200);
        self.db
            .run(move |conn| {
                let Some(row): Option<AiScheduledTimerRow> = ai_scheduled_timers::table
                    .filter(ai_scheduled_timers::id.eq(&id))
                    .filter(ai_scheduled_timers::status.eq("scheduled"))
                    .select(AiScheduledTimerRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let current_fire = parse_dt(&row.fire_at);
                let base = if current_fire > Utc::now() {
                    current_fire
                } else {
                    Utc::now()
                };
                let next_fire = base + Duration::seconds(i64::from(add_seconds));
                let next_duration = (row.duration_secs + add_seconds).clamp(5, 86_400);
                let next_fire_s = next_fire.to_rfc3339();
                diesel::update(ai_scheduled_timers::table.filter(ai_scheduled_timers::id.eq(&id)))
                    .set((
                        ai_scheduled_timers::fire_at.eq(&next_fire_s),
                        ai_scheduled_timers::duration_secs.eq(next_duration),
                    ))
                    .execute(conn)?;
                let mut rec = AiScheduledTimerRecord::from(row);
                rec.fire_at = next_fire;
                rec.duration_secs = next_duration;
                Ok(Some(rec))
            })
            .await
    }

    // ── Reusable Multi-Step Household Routines ───────────────────────────────

    pub async fn upsert_ai_routine(&self, input: NewAiRoutine) -> StorageResult<AiRoutineRecord> {
        let now = Utc::now();
        let now_s = now.to_rfc3339();
        let slug = input.slug.trim().to_ascii_lowercase();
        let steps_json = serde_json::to_string(&input.steps).unwrap_or_else(|_| "[]".to_string());
        let id = format!("rtn-{}", Uuid::now_v7());
        let row = AiRoutineRow {
            id: id.clone(),
            actor_id: input.actor_id.clone(),
            slug: slug.clone(),
            name: input.name.clone(),
            description: input.description.clone(),
            steps_json: steps_json.clone(),
            last_run_at: None,
            run_count: 0,
            created_at: now_s.clone(),
            updated_at: now_s.clone(),
        };
        self.db
            .run(move |conn| {
                let existing: Option<AiRoutineRow> = ai_routines::table
                    .filter(ai_routines::slug.eq(&row.slug))
                    .select(AiRoutineRow::as_select())
                    .first(conn)
                    .optional()?;
                if let Some(prev) = existing {
                    diesel::update(ai_routines::table.filter(ai_routines::id.eq(&prev.id)))
                        .set((
                            ai_routines::name.eq(&row.name),
                            ai_routines::description.eq(&row.description),
                            ai_routines::steps_json.eq(&row.steps_json),
                            ai_routines::updated_at.eq(&row.updated_at),
                        ))
                        .execute(conn)?;
                    let updated: AiRoutineRow = ai_routines::table
                        .filter(ai_routines::id.eq(&prev.id))
                        .select(AiRoutineRow::as_select())
                        .first(conn)?;
                    Ok(AiRoutineRecord::from(updated))
                } else {
                    diesel::insert_into(ai_routines::table)
                        .values(&row)
                        .execute(conn)?;
                    Ok(AiRoutineRecord::from(row))
                }
            })
            .await
    }

    pub async fn list_ai_routines(&self, limit: i64) -> StorageResult<Vec<AiRoutineRecord>> {
        let cap = limit.clamp(1, 100);
        self.db
            .run(move |conn| {
                let rows: Vec<AiRoutineRow> = ai_routines::table
                    .order(ai_routines::updated_at.desc())
                    .limit(cap)
                    .select(AiRoutineRow::as_select())
                    .load(conn)?;
                Ok(rows.into_iter().map(AiRoutineRecord::from).collect())
            })
            .await
    }

    pub async fn get_ai_routine_by_id_or_slug(
        &self,
        id_or_slug: &str,
    ) -> StorageResult<Option<AiRoutineRecord>> {
        let key = id_or_slug.trim().to_string();
        let lower = key.to_ascii_lowercase();
        self.db
            .run(move |conn| {
                let row: Option<AiRoutineRow> = ai_routines::table
                    .filter(ai_routines::id.eq(&key).or(ai_routines::slug.eq(&lower)))
                    .select(AiRoutineRow::as_select())
                    .first(conn)
                    .optional()?;
                Ok(row.map(AiRoutineRecord::from))
            })
            .await
    }

    pub async fn record_ai_routine_run(&self, id: &str) -> StorageResult<Option<AiRoutineRecord>> {
        let id = id.to_string();
        let now_s = Utc::now().to_rfc3339();
        self.db
            .run(move |conn| {
                let Some(row): Option<AiRoutineRow> = ai_routines::table
                    .filter(ai_routines::id.eq(&id))
                    .select(AiRoutineRow::as_select())
                    .first(conn)
                    .optional()?
                else {
                    return Ok(None);
                };
                let next_count = row.run_count.saturating_add(1);
                diesel::update(ai_routines::table.filter(ai_routines::id.eq(&id)))
                    .set((
                        ai_routines::last_run_at.eq(Some(&now_s)),
                        ai_routines::run_count.eq(next_count),
                        ai_routines::updated_at.eq(&now_s),
                    ))
                    .execute(conn)?;
                let mut rec = AiRoutineRecord::from(row);
                rec.last_run_at = Some(parse_dt(&now_s));
                rec.run_count = next_count;
                rec.updated_at = parse_dt(&now_s);
                Ok(Some(rec))
            })
            .await
    }

    pub async fn delete_ai_routine(&self, id_or_slug: &str) -> StorageResult<bool> {
        let key = id_or_slug.trim().to_string();
        let lower = key.to_ascii_lowercase();
        self.db
            .run(move |conn| {
                let deleted = diesel::delete(
                    ai_routines::table
                        .filter(ai_routines::id.eq(&key).or(ai_routines::slug.eq(&lower))),
                )
                .execute(conn)?;
                Ok(deleted > 0)
            })
            .await
    }
}

// ── Household Routines Types ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiRoutineStep {
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
    #[serde(default)]
    pub delay_seconds: i32,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiRoutineRecord {
    pub id: String,
    pub actor_id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub steps: Vec<AiRoutineStep>,
    pub last_run_at: Option<DateTime<Utc>>,
    pub run_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiRoutine {
    pub actor_id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub steps: Vec<AiRoutineStep>,
}

#[derive(Debug, Clone, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_routines)]
struct AiRoutineRow {
    id: String,
    actor_id: String,
    slug: String,
    name: String,
    description: String,
    steps_json: String,
    last_run_at: Option<String>,
    run_count: i32,
    created_at: String,
    updated_at: String,
}

impl From<AiRoutineRow> for AiRoutineRecord {
    fn from(r: AiRoutineRow) -> Self {
        Self {
            id: r.id,
            actor_id: r.actor_id,
            slug: r.slug,
            name: r.name,
            description: r.description,
            steps: serde_json::from_str(&r.steps_json).unwrap_or_default(),
            last_run_at: r.last_run_at.as_deref().map(parse_dt),
            run_count: r.run_count,
            created_at: parse_dt(&r.created_at),
            updated_at: parse_dt(&r.updated_at),
        }
    }
}

// ── One-Shot Scheduled Timers Types ──────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiScheduledTimerRecord {
    pub id: String,
    pub actor_id: String,
    pub label: String,
    pub action_tool: String,
    pub action_args: Value,
    pub duration_secs: i32,
    pub fire_at: DateTime<Utc>,
    /// `"scheduled"` | `"running"` | `"completed"` | `"cancelled"` | `"failed"` | `"expired"`
    pub status: String,
    pub result_summary: Option<String>,
    pub fired_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiScheduledTimer {
    pub actor_id: String,
    pub label: String,
    pub action_tool: String,
    pub action_args: Value,
    pub duration_secs: i32,
}

#[derive(Debug, Clone, Queryable, Selectable, Insertable)]
#[diesel(table_name = ai_scheduled_timers)]
struct AiScheduledTimerRow {
    id: String,
    actor_id: String,
    label: String,
    action_tool: String,
    action_args_json: String,
    duration_secs: i32,
    fire_at: String,
    status: String,
    result_summary: Option<String>,
    fired_at: Option<String>,
    created_at: String,
}

impl From<AiScheduledTimerRow> for AiScheduledTimerRecord {
    fn from(r: AiScheduledTimerRow) -> Self {
        Self {
            id: r.id,
            actor_id: r.actor_id,
            label: r.label,
            action_tool: r.action_tool,
            action_args: serde_json::from_str(&r.action_args_json).unwrap_or_else(|_| json!({})),
            duration_secs: r.duration_secs,
            fire_at: parse_dt(&r.fire_at),
            status: r.status,
            result_summary: r.result_summary,
            fired_at: r.fired_at.as_deref().map(parse_dt),
            created_at: parse_dt(&r.created_at),
        }
    }
}
