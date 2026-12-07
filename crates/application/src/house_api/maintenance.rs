use chrono::Utc;
use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, HouseMaintenanceEntry, HouseMaintenanceTask,
    HouseObservation, HouseSearchResult, HouseVerificationQuestion, PermissionScope,
};

use crate::service::AppService;

use super::helpers::{map_storage, non_empty, require_scope};
use super::types::{
    CompleteMaintenanceTaskInput, CompleteMaintenanceTaskResult, CreateMaintenanceEntryInput,
    RecordObservationInput, ResolveQuestionInput, UpsertMaintenanceTaskInput,
};

impl AppService {
    pub async fn list_house_maintenance_entries(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
    ) -> DomainResult<Vec<HouseMaintenanceEntry>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_maintenance_entries(asset_id, 100)
            .await
            .map_err(map_storage)
    }

    pub async fn create_house_maintenance_entry(
        &self,
        actor: &ActorContext,
        input: CreateMaintenanceEntryInput,
    ) -> DomainResult<HouseMaintenanceEntry> {
        require_scope(actor, PermissionScope::Control)?;
        let _ = self
            .store()
            .get_house_asset(&input.asset_id)
            .await
            .map_err(map_storage)?;
        if input.work_performed.trim().is_empty() {
            return Err(DomainError::Validation(
                "work_performed description is required".into(),
            ));
        }
        let now = Utc::now();
        let entry = HouseMaintenanceEntry {
            id: format!("hmaint-{}", uuid::Uuid::now_v7()),
            asset_id: input.asset_id,
            asset_name: None,
            service_date: input.service_date.and_then(non_empty),
            work_performed: input.work_performed.trim().to_string(),
            provider: input.provider.and_then(non_empty),
            cost_cents: input.cost_cents,
            notes: input.notes.and_then(non_empty),
            attachment_ids: input.attachment_ids,
            created_at: now,
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_maintenance_entry(&entry)
            .await
            .map_err(map_storage)?;
        self.emit_house_event(
            "house.maintenance_recorded",
            json!({"entry_id": saved.id, "asset_id": saved.asset_id}),
        )
        .await;
        Ok(saved)
    }

    pub async fn list_house_maintenance_tasks(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
    ) -> DomainResult<Vec<HouseMaintenanceTask>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_maintenance_tasks(asset_id)
            .await
            .map_err(map_storage)
    }

    pub async fn upsert_house_maintenance_task(
        &self,
        actor: &ActorContext,
        input: UpsertMaintenanceTaskInput,
    ) -> DomainResult<HouseMaintenanceTask> {
        require_scope(actor, PermissionScope::Control)?;
        let _ = self
            .store()
            .get_house_asset(&input.asset_id)
            .await
            .map_err(map_storage)?;
        if input.title.trim().is_empty() {
            return Err(DomainError::Validation("task title is required".into()));
        }
        let existing_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let existing = match existing_id.as_deref() {
            Some(id) => self
                .store()
                .get_house_maintenance_task(id)
                .await
                .map_err(map_storage)?,
            None => None,
        };

        let status = match input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some("active") | None => existing
                .as_ref()
                .map(|t| t.status.clone())
                .filter(|_| input.status.is_none())
                .unwrap_or_else(|| "active".into()),
            Some("paused") => "paused".into(),
            Some("completed") => "completed".into(),
            Some(other) => {
                return Err(DomainError::Validation(format!(
                    "invalid maintenance task status: {other}"
                )));
            }
        };

        let now = Utc::now();
        let parse_due = |raw: &str| -> Option<chrono::DateTime<Utc>> {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                return Some(dt.with_timezone(&Utc));
            }
            if let Ok(date) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                return date
                    .and_hms_opt(12, 0, 0)
                    .map(|ndt| chrono::DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc));
            }
            None
        };

        let next_due_at = match input.next_due_at.as_deref() {
            Some(raw) if raw.trim().is_empty() => None,
            Some(raw) => Some(parse_due(raw).ok_or_else(|| {
                DomainError::Validation(
                    "next_due_at must be YYYY-MM-DD or RFC3339 timestamp".into(),
                )
            })?),
            None => existing.as_ref().and_then(|t| t.next_due_at).or_else(|| {
                input
                    .recurrence_days
                    .filter(|&d| d > 0)
                    .map(|d| now + chrono::Duration::days(i64::from(d)))
            }),
        };

        let task = HouseMaintenanceTask {
            id: existing_id.unwrap_or_else(|| format!("htask-{}", uuid::Uuid::now_v7())),
            asset_id: input.asset_id,
            asset_name: None,
            title: input.title.trim().to_string(),
            description: input.description.and_then(non_empty),
            recurrence_days: input.recurrence_days.filter(|&d| d > 0),
            recurrence_rule: input.recurrence_rule.and_then(non_empty),
            last_completed_at: existing.as_ref().and_then(|t| t.last_completed_at),
            next_due_at,
            status,
            created_at: existing.as_ref().map(|t| t.created_at).unwrap_or(now),
            updated_at: now,
        };
        let saved = self
            .store()
            .upsert_house_maintenance_task(&task)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.task_updated", json!({"task_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn delete_house_maintenance_task(
        &self,
        actor: &ActorContext,
        task_id: &str,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Control)?;
        let deleted = self
            .store()
            .delete_house_maintenance_task(task_id)
            .await
            .map_err(map_storage)?;
        if !deleted {
            return Err(DomainError::NotFound(format!(
                "maintenance task {task_id} not found"
            )));
        }
        self.emit_house_event("house.task_deleted", json!({"task_id": task_id}))
            .await;
        Ok(())
    }

    /// One-tap completion for a recurring (or one-off) maintenance task:
    /// logs a service history entry and automatically advances `next_due_at` by `recurrence_days`.
    pub async fn complete_house_maintenance_task(
        &self,
        actor: &ActorContext,
        task_id: &str,
        input: CompleteMaintenanceTaskInput,
    ) -> DomainResult<CompleteMaintenanceTaskResult> {
        require_scope(actor, PermissionScope::Control)?;
        let mut task = self
            .store()
            .get_house_maintenance_task(task_id)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| {
                DomainError::NotFound(format!("maintenance task {task_id} not found"))
            })?;

        let now = Utc::now();
        let completion_dt = input
            .service_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .and_then(|d| d.and_hms_opt(12, 0, 0))
            .map(|ndt| chrono::DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc))
            .unwrap_or(now);
        let service_date = input
            .service_date
            .and_then(non_empty)
            .unwrap_or_else(|| completion_dt.format("%Y-%m-%d").to_string());

        let entry = HouseMaintenanceEntry {
            id: format!("hmaint-{}", uuid::Uuid::now_v7()),
            asset_id: task.asset_id.clone(),
            asset_name: task.asset_name.clone(),
            service_date: Some(service_date),
            work_performed: task.title.clone(),
            provider: input.provider.and_then(non_empty),
            cost_cents: input.cost_cents,
            notes: input.notes.and_then(non_empty),
            attachment_ids: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        let saved_entry = self
            .store()
            .upsert_house_maintenance_entry(&entry)
            .await
            .map_err(map_storage)?;

        task.last_completed_at = Some(completion_dt);
        task.updated_at = now;
        if let Some(days) = task.recurrence_days.filter(|&d| d > 0) {
            task.next_due_at = Some(completion_dt + chrono::Duration::days(i64::from(days)));
            task.status = "active".into();
        } else {
            task.next_due_at = None;
            task.status = "completed".into();
        }

        let saved_task = self
            .store()
            .upsert_house_maintenance_task(&task)
            .await
            .map_err(map_storage)?;

        self.emit_house_event(
            "house.maintenance_completed",
            json!({
                "task_id": saved_task.id,
                "entry_id": saved_entry.id,
                "asset_id": saved_task.asset_id,
                "title": saved_task.title,
            }),
        )
        .await;

        Ok(CompleteMaintenanceTaskResult {
            task: saved_task,
            entry: saved_entry,
        })
    }

    /// Background check called by the supervisor maintenance tick:
    /// sends a single grouped Web Push reminder during daytime hours (9 AM–8 PM local)
    /// when any active house maintenance task is overdue or due within 3 days, throttled
    /// to at most once every 3 days per task so it never nags.
    pub async fn maybe_dispatch_maintenance_reminders(&self) {
        use chrono::Timelike;
        let local_hour = chrono::Local::now().hour();
        if !(9..20).contains(&local_hour) {
            return;
        }
        let Ok(tasks) = self.store().list_house_maintenance_tasks(None).await else {
            return;
        };
        let now = Utc::now();
        let horizon = now + chrono::Duration::days(3);
        let due_tasks: Vec<HouseMaintenanceTask> = tasks
            .into_iter()
            .filter(|t| t.status == "active")
            .filter(|t| t.next_due_at.is_some_and(|d| d <= horizon))
            .collect();
        if due_tasks.is_empty() {
            return;
        }

        let mut sent_map: serde_json::Map<String, Value> = self
            .store()
            .get_preference("maintenance_reminder_last_sent")
            .await
            .ok()
            .flatten()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();

        let cooldown_cutoff = now - chrono::Duration::days(3);
        let mut to_notify: Vec<&HouseMaintenanceTask> = Vec::new();
        for t in &due_tasks {
            let recently_sent = sent_map
                .get(&t.id)
                .and_then(Value::as_str)
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .is_some_and(|ts| ts.with_timezone(&Utc) > cooldown_cutoff);
            if !recently_sent {
                to_notify.push(t);
            }
        }
        if to_notify.is_empty() {
            return;
        }

        let overdue_count = to_notify
            .iter()
            .filter(|t| t.next_due_at.is_some_and(|d| d < now))
            .count();
        let title = if overdue_count > 0 {
            format!("House Maintenance Overdue ({})", to_notify.len())
        } else if to_notify.len() == 1 {
            "House Maintenance Due Soon".to_string()
        } else {
            format!("House Maintenance Due ({})", to_notify.len())
        };
        let first = to_notify[0];
        let body = if to_notify.len() == 1 {
            format!("{}. Tap to mark done or log service.", first.title)
        } else {
            format!(
                "{} (+{} more). Tap to review upcoming tasks.",
                first.title,
                to_notify.len() - 1
            )
        };

        let payload = crate::pwa_service::PushNotificationPayload {
            title,
            body,
            url: "/house".into(),
            tag: "sentinel-house-maintenance".into(),
            badge_increment: 1,
            image: None,
            event_type: Some("house.maintenance_due".into()),
            resource_id: None,
            actions: vec![crate::pwa_service::PushNotificationAction {
                action: "open_house".into(),
                title: "View Tasks".into(),
                url: Some("/house".into()),
            }],
        };

        let delivered = self.dispatch_household_push(&payload).await;
        if delivered > 0 {
            let stamp = now.to_rfc3339();
            for t in &to_notify {
                sent_map.insert(t.id.clone(), Value::String(stamp.clone()));
            }
            let _ = self
                .store()
                .set_preference(
                    "maintenance_reminder_last_sent".to_string(),
                    Value::Object(sent_map),
                )
                .await;
            tracing::info!(
                tasks = to_notify.len(),
                delivered,
                "Dispatched house maintenance reminder push notification"
            );
        }
    }

    pub async fn list_house_questions(
        &self,
        actor: &ActorContext,
        asset_id: Option<String>,
        system_id: Option<String>,
        status: Option<String>,
    ) -> DomainResult<Vec<HouseVerificationQuestion>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store()
            .list_house_questions(asset_id, system_id, status)
            .await
            .map_err(map_storage)
    }

    pub async fn resolve_house_question(
        &self,
        actor: &ActorContext,
        question_id: &str,
        input: ResolveQuestionInput,
    ) -> DomainResult<HouseVerificationQuestion> {
        require_scope(actor, PermissionScope::Control)?;
        let mut q = self
            .store()
            .get_house_question(question_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        q.status = input.status;
        q.resolution_answer = input.resolution_answer.and_then(non_empty);
        q.resolution_evidence_ref = input.resolution_evidence_ref.and_then(non_empty);
        q.resolved_at = if q.status == "resolved" {
            Some(now)
        } else {
            None
        };
        q.updated_at = now;
        let saved = self
            .store()
            .upsert_house_question(&q)
            .await
            .map_err(map_storage)?;
        self.emit_house_event("house.question_updated", json!({"question_id": saved.id}))
            .await;
        Ok(saved)
    }

    pub async fn record_house_observation(
        &self,
        actor: &ActorContext,
        asset_id: &str,
        input: RecordObservationInput,
    ) -> DomainResult<HouseObservation> {
        require_scope(actor, PermissionScope::Control)?;
        let mut asset = self
            .store()
            .get_house_asset(asset_id)
            .await
            .map_err(map_storage)?;
        let now = Utc::now();
        let obs = HouseObservation {
            id: format!("hobs-{}", uuid::Uuid::now_v7()),
            asset_id: asset.id.clone(),
            metric: input.metric.trim().to_string(),
            value: input.value,
            unit: input.unit.and_then(non_empty),
            source: input.source.trim().to_string(),
            quality: input.quality.unwrap_or_else(|| "good".into()),
            observed_at: now,
            stale: false,
            metadata: input.metadata.unwrap_or_else(|| json!({})),
        };
        let saved = self
            .store()
            .insert_house_observation(&obs)
            .await
            .map_err(map_storage)?;
        if asset.connectivity_status == "not_connected" {
            asset.connectivity_status = "connected".into();
            asset.updated_at = now;
            let _ = self.store().upsert_house_asset(&asset).await;
        }
        Ok(saved)
    }

    pub async fn search_house(
        &self,
        actor: &ActorContext,
        query: &str,
    ) -> DomainResult<HouseSearchResult> {
        require_scope(actor, PermissionScope::Observe)?;
        self.ensure_house_initialized().await?;
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(HouseSearchResult {
                assets: Vec::new(),
                circuits: Vec::new(),
                documents: Vec::new(),
                document_pages: Vec::new(),
                questions: Vec::new(),
            });
        }
        let ql = trimmed.to_ascii_lowercase();
        let assets = self
            .list_house_assets(actor, None, Some(trimmed.to_string()))
            .await?;
        let mut circuits = self
            .store()
            .list_house_circuits(None)
            .await
            .map_err(map_storage)?;
        circuits.retain(|c| {
            c.label_verbatim.to_ascii_lowercase().contains(&ql)
                || c.note
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || c.positions.iter().any(|p| p.to_string() == ql)
        });
        let mut documents = self.list_house_documents(actor).await?;
        documents.retain(|d| {
            d.title.to_ascii_lowercase().contains(&ql)
                || d.document_number
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || d.applicability
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
                || d.covered_models
                    .iter()
                    .any(|m| m.to_ascii_lowercase().contains(&ql))
        });
        let document_pages = self
            .store()
            .search_house_document_pages(trimmed, None, 25)
            .await
            .map_err(map_storage)?;
        let mut questions = self
            .store()
            .list_house_questions(None, None, None)
            .await
            .map_err(map_storage)?;
        questions.retain(|q| {
            q.question.to_ascii_lowercase().contains(&ql)
                || q.resolution_answer
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains(&ql)
        });

        Ok(HouseSearchResult {
            assets,
            circuits,
            documents,
            document_pages,
            questions,
        })
    }
}
