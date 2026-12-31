use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Utc;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use sentinel_automation::AutomationCommandInvoker;
use sentinel_core::{
    ActorContext, AppleHomeMode, AutomationId, CapabilityKind, CommandDescriptor, CommandExecution,
    CommandExecutionId, CommandRequest, CommandStatus, CorrelationId, DomainError, DomainEvent,
    DomainResult, EventSeverity, IntegrationInstanceId, PermissionScope, Resource, ResourceHealth,
    ResourceId, ResourceKind,
};
use sentinel_homekit::recommended_category;
use sentinel_storage::redact_json;

use super::{AppService, PendingConfirmation, generate_secret_string, map_storage, require_scope};

impl AppService {
    #[must_use]
    pub fn list_command_descriptors(&self) -> Vec<CommandDescriptor> {
        self.commands.values().cloned().collect()
    }

    pub async fn list_command_executions(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<CommandExecution>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_command_executions(limit)
            .await
            .map_err(map_storage)
    }

    pub async fn cancel_command(
        &self,
        actor: &ActorContext,
        execution_id: CommandExecutionId,
    ) -> DomainResult<bool> {
        require_scope(actor, PermissionScope::Control)?;
        Ok(self.runtime.cancel_command(execution_id).await)
    }

    pub async fn execute_command(
        &self,
        actor: &ActorContext,
        request: CommandRequest,
    ) -> DomainResult<CommandExecution> {
        let exec_start = Instant::now();
        let desc = self
            .commands
            .get(&request.command_name)
            .cloned()
            .ok_or_else(|| {
                DomainError::Validation(format!("unknown command '{}'", request.command_name))
            })?;

        require_scope(actor, desc.required_scope)?;
        crate::schema_validate::validate_json_schema(&desc.input_schema, &request.input)
            .map_err(DomainError::Validation)?;

        if let Some(ref key) = request.idempotency_key
            && let Some(prior) = self
                .store
                .find_command_by_idempotency_key(key.clone())
                .await
                .map_err(map_storage)?
        {
            return Ok(prior);
        }

        let target_resource = match request.resource_id {
            Some(rid) => Some(self.store.get_resource(rid).await.map_err(map_storage)?),
            None => None,
        };

        // Pause circadian adaptive lighting on a bulb when a human explicitly overrides color/brightness
        if !actor.label.starts_with("system:")
            && actor.label != "adaptive-lighting"
            && let Some(rid) = request.resource_id
            && matches!(
                request.command_name.as_str(),
                "light.set_color" | "light.set_color_temp" | "light.set_brightness"
            )
        {
            crate::lighting_engine::mark_adaptive_manual_override(rid);
        }

        // Layer-7 Household Access Policy Firewall check (command-level + resource-level)
        let cmd_dec = self
            .evaluate_access_for_actor(
                actor,
                "command",
                Some(request.command_name.clone()),
                None,
                "control",
                true,
            )
            .await?;
        if !cmd_dec.allowed {
            return Err(DomainError::Forbidden(cmd_dec.reason));
        }
        if let Some(ref res) = target_resource {
            let kind_str = serde_json::to_value(res.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string));
            let res_dec = self
                .evaluate_access_for_actor(
                    actor,
                    "resource",
                    Some(res.id.to_string()),
                    kind_str,
                    "control",
                    true,
                )
                .await?;
            if !res_dec.allowed {
                return Err(DomainError::Forbidden(res_dec.reason));
            }
        }
        if let Some(ref res) = target_resource
            && !res.trust_state.allows_control()
        {
            let msg = format!(
                "policy violation: resource '{}' is in trust state {:?} and cannot accept control commands",
                res.name, res.trust_state
            );
            self.events
                .publish(
                    DomainEvent::new(
                        "security.policy_violation",
                        "policy-engine",
                        Some(res.id),
                        json!({
                            "actor": actor.label,
                            "command": request.command_name,
                            "trust_state": res.trust_state,
                            "reason": msg,
                        }),
                    )
                    .with_severity(EventSeverity::Warning)
                    .with_correlation(request.correlation_id),
                )
                .await;
            return Err(DomainError::Forbidden(msg));
        }

        if let Some(req_cap) = desc.required_capability {
            let Some(ref res) = target_resource else {
                return Err(DomainError::Validation(format!(
                    "command '{}' requires a target resource_id",
                    desc.name
                )));
            };
            if !res.has_capability(req_cap) {
                return Err(DomainError::CapabilityMissing(format!(
                    "resource '{}' lacks capability {:?}",
                    res.name, req_cap
                )));
            }
        }

        if desc.requires_confirmation {
            match request.confirmation_token.as_deref() {
                Some(tok) => {
                    let mut map = self.confirmations.lock().await;
                    let valid = map.remove(tok).is_some_and(|pending| {
                        pending.expires_at > Instant::now()
                            && pending.command_name == request.command_name
                            && pending.resource_id == request.resource_id
                            && pending.actor_id == actor.actor_id
                    });
                    if !valid {
                        return Err(DomainError::Forbidden(
                            "invalid or expired confirmation_token".into(),
                        ));
                    }
                }
                None => {
                    let token = generate_secret_string("confirm_");
                    self.confirmations.lock().await.insert(
                        token.clone(),
                        PendingConfirmation {
                            command_name: request.command_name.clone(),
                            resource_id: request.resource_id,
                            actor_id: actor.actor_id,
                            expires_at: Instant::now() + Duration::from_secs(120),
                        },
                    );
                    return Err(DomainError::ConfirmationRequired {
                        command: request.command_name,
                        confirmation_token: token,
                        reason: format!(
                            "Command '{}' is classified as privileged; re-submit with the issued confirmation_token within 120s.",
                            desc.title
                        ),
                    });
                }
            }
        }

        let mut exec = CommandExecution {
            id: CommandExecutionId::new(),
            command_name: request.command_name.clone(),
            resource_id: request.resource_id,
            actor_id: actor.actor_id,
            actor_label: actor.label.clone(),
            transport: actor.transport,
            correlation_id: request.correlation_id,
            idempotency_key: request.idempotency_key.clone(),
            status: CommandStatus::Accepted,
            input_redacted: redact_json(&request.input),
            output: None,
            error_message: None,
            created_at: Utc::now(),
            completed_at: None,
        };
        // Emit in-memory progress immediately and skip pre-hardware SQLite writes so
        // light/device toggles dispatch to the hardware with zero SQLite write contention.
        self.runtime.emit_command_progress(exec.clone()).await;

        let cancel_tok = CancellationToken::new();
        self.runtime
            .register_active_command(exec.id, cancel_tok.clone())
            .await;

        // Mark desired intent on the live state registry before physical execution
        if let Some(ref res) = target_resource {
            self.runtime
                .mark_command_pending(
                    res.id,
                    res.integration_instance_id,
                    exec.id,
                    Some(redact_json(&request.input)),
                    exec.correlation_id,
                )
                .await;
        }

        // Resource-level concurrency lock (Queued -> Executing)
        let _resource_guard = if let Some(ref res) = target_resource {
            exec.status = CommandStatus::Queued;
            self.runtime.emit_command_progress(exec.clone()).await;
            let lock = self.runtime.resource_lock(res.id).await;
            Some(lock.lock_owned().await)
        } else {
            None
        };

        exec.status = CommandStatus::Executing;
        self.runtime.emit_command_progress(exec.clone()).await;

        let deadline = Duration::from_millis(
            request
                .deadline_ms
                .unwrap_or(desc.default_timeout_ms)
                .clamp(500, 60_000),
        );

        let outcome = tokio::select! {
            _ = cancel_tok.cancelled() => None,
            res = tokio::time::timeout(
                deadline,
                self.dispatch_command(actor, &desc, target_resource.as_ref(), &request),
            ) => Some(res),
        };

        self.runtime.unregister_active_command(exec.id).await;
        self.runtime
            .record_command_latency(exec_start.elapsed().as_secs_f64() * 1000.0)
            .await;

        match outcome {
            None => {
                exec.status = CommandStatus::Cancelled;
                exec.error_message = Some("cancelled by caller".into());
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                Ok(exec)
            }
            Some(Ok(Ok((confirmed, updated_state, output)))) => {
                exec.status = if confirmed {
                    CommandStatus::Confirmed
                } else {
                    CommandStatus::AwaitingConfirmation
                };
                exec.output = Some(output.clone());
                exec.completed_at = Some(Utc::now());
                let mut stored_exec = exec.clone();
                stored_exec.output = Some(redact_json(&output));
                if let Some(ref res) = target_resource {
                    let next_state = if confirmed {
                        updated_state.clone()
                    } else {
                        None
                    };
                    self.runtime
                        .clear_command_pending(
                            res.id,
                            exec.id,
                            next_state.clone(),
                            exec.correlation_id,
                        )
                        .await;
                    if let Some(ref st) = next_state {
                        self.homekit
                            .notify_resource_event(res.id, "resource.state_changed", st)
                            .await;
                    }
                }
                self.runtime
                    .emit_command_progress(stored_exec.clone())
                    .await;
                // Release the per-resource lock before persisting telemetry/audit rows so rapid
                // back-to-back light taps never queue behind audit/event SQLite writes.
                drop(_resource_guard);

                if stored_exec.idempotency_key.is_some() {
                    self.store
                        .save_command_execution(&stored_exec)
                        .await
                        .map_err(map_storage)?;
                }

                let bg_app = self.clone();
                let bg_actor = actor.clone();
                let bg_exec = stored_exec;
                let bg_res_name = target_resource.as_ref().map(|r| r.name.clone());
                let bg_output = output;
                tokio::spawn(async move {
                    if bg_exec.idempotency_key.is_none()
                        && let Err(err) = bg_app.store.save_command_execution(&bg_exec).await
                    {
                        tracing::warn!(error = %err, "failed to persist command execution");
                    }
                    bg_app
                        .record_audit(
                            &bg_actor,
                            &bg_exec.command_name,
                            "command",
                            Some(bg_exec.id.to_string()),
                            "succeeded",
                            bg_exec.correlation_id,
                            json!({
                                "resource_id": bg_exec.resource_id,
                                "resource_name": bg_res_name.as_deref(),
                                "input": bg_exec.input_redacted,
                                "status": bg_exec.status,
                            }),
                        )
                        .await;
                    bg_app
                        .events
                        .publish(
                            DomainEvent::new(
                                "command.completed",
                                format!("user:{}", bg_actor.label),
                                bg_exec.resource_id,
                                json!({
                                    "execution_id": bg_exec.id,
                                    "command_name": bg_exec.command_name,
                                    "actor_label": bg_actor.label,
                                    "resource_name": bg_res_name.as_deref(),
                                    "input": bg_exec.input_redacted,
                                    "status": bg_exec.status,
                                    "output": bg_output,
                                }),
                            )
                            .with_correlation(bg_exec.correlation_id),
                        )
                        .await;
                });
                Ok(exec)
            }
            Some(Ok(Err(err))) => {
                exec.status = CommandStatus::Failed;
                exec.error_message = Some(err.to_string());
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                self.runtime
                    .record_error(format!("command:{}", exec.command_name), err.to_string())
                    .await;
                self.record_audit(
                    actor,
                    &exec.command_name,
                    "command",
                    Some(exec.id.to_string()),
                    "failed",
                    exec.correlation_id,
                    json!({"error": err.to_string()}),
                )
                .await;
                Err(err)
            }
            Some(Err(_)) => {
                exec.status = CommandStatus::TimedOut;
                exec.error_message = Some(format!("timed out after {}ms", deadline.as_millis()));
                exec.completed_at = Some(Utc::now());
                let _ = self.store.save_command_execution(&exec).await;
                if let Some(ref res) = target_resource {
                    self.runtime
                        .clear_command_pending(res.id, exec.id, None, exec.correlation_id)
                        .await;
                }
                self.runtime.emit_command_progress(exec.clone()).await;
                Err(DomainError::Timeout(deadline.as_millis() as u64))
            }
        }
    }

    async fn dispatch_command(
        &self,
        actor: &ActorContext,
        desc: &CommandDescriptor,
        target: Option<&Resource>,
        request: &CommandRequest,
    ) -> DomainResult<(bool, Option<Value>, Value)> {
        match desc.name.as_str() {
            "system.notify" => {
                let title = request
                    .input
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Sentinel Automation Alert")
                    .to_string();
                let body = request
                    .input
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or("An automated rule triggered.")
                    .to_string();
                let url = request
                    .input
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("/assistant")
                    .to_string();
                let delivered = self
                    .dispatch_household_push(&crate::pwa_service::PushNotificationPayload {
                        title: title.clone(),
                        body: body.clone(),
                        url,
                        tag: format!("sentinel-auto-{}", Utc::now().timestamp()),
                        badge_increment: 1,
                        image: None,
                        event_type: Some("automation.notify".into()),
                        resource_id: None,
                        actions: Vec::new(),
                    })
                    .await;
                Ok((
                    true,
                    None,
                    json!({ "ok": true, "title": title, "delivered": delivered }),
                ))
            }
            "system.run_triage" => {
                let trigger_event = request
                    .input
                    .get("trigger_event")
                    .and_then(Value::as_str)
                    .unwrap_or("automation.rule");
                let prompt = request
                    .input
                    .get("prompt")
                    .and_then(Value::as_str)
                    .unwrap_or("Automated triage requested by deterministic rule");
                let brief = self
                    .run_autonomous_triage(
                        &format!("rule:{trigger_event}"),
                        trigger_event,
                        "warning",
                        &format!("Rule Triage · {trigger_event}"),
                        prompt,
                    )
                    .await;
                Ok((
                    true,
                    None,
                    json!({
                        "ok": true,
                        "brief_id": brief.as_ref().map(|b| b.id.as_str()),
                        "cooldown_skipped": brief.is_none(),
                    }),
                ))
            }
            "integration.sync" => {
                let id_str = request
                    .input
                    .get("integration_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'integration_id'".into()))?;
                let id: IntegrationInstanceId = id_str
                    .parse()
                    .map_err(|_| DomainError::Validation("invalid integration_id UUID".into()))?;
                let synced = self.sync_integration_instance(id).await?;
                Ok((true, None, json!({"synced_resources": synced.len()})))
            }
            "homekit.publish_resource" => {
                let res = target.ok_or_else(|| {
                    DomainError::Validation("homekit.publish_resource requires resource_id".into())
                })?;
                let published = request
                    .input
                    .get("published")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                if published && res.apple_home_mode == AppleHomeMode::NativeDirect {
                    return Err(DomainError::Validation(
                        "Resource already supports native Apple Home / Matter; Sentinel does not unnecessarily proxy NativeDirect devices.".into(),
                    ));
                }
                let cat = recommended_category(res).unwrap_or(sentinel_homekit::category::SWITCH);
                let rec = self
                    .store
                    .set_homekit_published(res.id, cat, published, json!({}))
                    .await
                    .map_err(map_storage)?;
                self.homekit.refresh_mdns().await;
                if let Ok(all_pub) = self.store.list_homekit_published().await {
                    self.runtime.set_cached_homekit_bridged(
                        all_pub.into_iter().filter(|p| p.published).count(),
                    );
                }
                Ok((
                    true,
                    None,
                    json!({"aid": rec.aid, "published": rec.published}),
                ))
            }
            "automation.trigger" => {
                let id_str = request
                    .input
                    .get("automation_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'automation_id'".into()))?;
                let aid: AutomationId = id_str
                    .parse()
                    .map_err(|_| DomainError::Validation("invalid automation_id".into()))?;
                let all = self.store.list_automations().await.map_err(map_storage)?;
                let def = all
                    .into_iter()
                    .find(|a| a.id == aid)
                    .ok_or_else(|| DomainError::NotFound(format!("automation {aid}")))?;
                let run = self.automations.execute(&def, None, true, self).await;
                self.store
                    .save_automation_run(&run)
                    .await
                    .map_err(map_storage)?;
                Ok((true, None, serde_json::to_value(run).unwrap_or(json!({}))))
            }
            "launcher.upsert_app" => {
                let app_val = request
                    .input
                    .get("app")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let app: sentinel_core::LauncherApp =
                    serde_json::from_value(app_val).map_err(|e| {
                        DomainError::Validation(format!("invalid launcher app payload: {e}"))
                    })?;
                let saved = self.upsert_launcher_app(actor, app).await?;
                Ok((true, None, serde_json::to_value(saved).unwrap_or(json!({}))))
            }
            "launcher.delete_app" => {
                let id = request
                    .input
                    .get("app_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'app_id'".into()))?;
                self.delete_launcher_app(actor, id).await?;
                Ok((true, None, json!({"deleted": id})))
            }
            "workspace.upsert" => {
                let ws_val = request
                    .input
                    .get("workspace")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let expected_revision = request
                    .input
                    .get("expected_revision")
                    .and_then(Value::as_i64);
                let ws: sentinel_core::Workspace = serde_json::from_value(ws_val).map_err(|e| {
                    DomainError::Validation(format!("invalid workspace payload: {e}"))
                })?;
                let saved = self.upsert_workspace(actor, ws, expected_revision).await?;
                Ok((true, None, serde_json::to_value(saved).unwrap_or(json!({}))))
            }
            "feed.subscribe" => {
                let url = request
                    .input
                    .get("url")
                    .and_then(Value::as_str)
                    .ok_or_else(|| DomainError::Validation("missing 'url'".into()))?
                    .to_string();
                let title = request
                    .input
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let category = request
                    .input
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let collection = request
                    .input
                    .get("collection")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let interval = request
                    .input
                    .get("refresh_interval_secs")
                    .and_then(Value::as_i64);
                let sub = self
                    .subscribe_feed(actor, url, title, category, collection, interval)
                    .await?;
                Ok((true, None, serde_json::to_value(sub).unwrap_or(json!({}))))
            }
            "feed.refresh" => {
                if let Some(feed_id) = request.input.get("feed_id").and_then(Value::as_str) {
                    let count = self.refresh_feed(actor, feed_id).await?;
                    Ok((
                        true,
                        None,
                        json!({"feed_id": feed_id, "new_articles": count}),
                    ))
                } else {
                    let results = self.refresh_all_feeds(actor).await?;
                    Ok((true, None, json!({"refreshed": results})))
                }
            }
            "theme.update_appearance" => {
                let val = request
                    .input
                    .get("appearance")
                    .cloned()
                    .unwrap_or_else(|| request.input.clone());
                let saved = self
                    .set_launcher_preference(actor, "appearance", val)
                    .await?;
                Ok((true, None, saved))
            }
            _ => {
                let res = target.ok_or_else(|| {
                    DomainError::Validation(format!("command '{}' requires resource_id", desc.name))
                })?;
                let (inst, cfg) = self
                    .store
                    .get_integration_decrypted_config(res.integration_instance_id)
                    .await
                    .map_err(map_storage)?;
                let provider_key = inst.provider_key.clone();
                let provider = self
                    .registry
                    .get(&provider_key)
                    .ok_or_else(|| DomainError::IntegrationUnavailable(provider_key.clone()))?;

                let mut effective_input = request.input.clone();
                let instance_resources = self
                    .store
                    .list_resources_by_instance(res.integration_instance_id)
                    .await
                    .unwrap_or_default();
                let lan_clients = self.runtime.list_lan_clients();
                provider.prepare_command_input(
                    res,
                    &instance_resources,
                    &lan_clients,
                    &request.command_name,
                    &mut effective_input,
                );

                let result = provider
                    .execute_command(
                        inst.id,
                        &cfg,
                        &res.external_id,
                        &request.command_name,
                        &effective_input,
                    )
                    .await
                    .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

                // Keep room assignment metadata coherent even when `light.set_room` is invoked
                // directly via the Command Bus (UI, CLI, MCP, or AI) instead of `configure_lifx_bulb`.
                if request.command_name == "light.set_room" {
                    let cleared = request
                        .input
                        .get("clear_room")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let next_room = if cleared {
                        ""
                    } else {
                        request
                            .input
                            .get("room_name")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("")
                    };
                    let _ = self
                        .store
                        .set_resource_metadata_key(
                            res.id,
                            "sentinel_room_cleared".into(),
                            if cleared { Some(json!(true)) } else { None },
                        )
                        .await;
                    let _ = self
                        .store
                        .set_resource_metadata_key(
                            res.id,
                            "sentinel_room_name".into(),
                            if cleared || next_room.is_empty() {
                                None
                            } else {
                                Some(json!(next_room))
                            },
                        )
                        .await;
                    let _ = self
                        .store
                        .set_resource_metadata_key(
                            res.id,
                            "room_name".into(),
                            Some(json!(next_room)),
                        )
                        .await;
                    if provider_key == "lifx" {
                        let next_gid =
                            sentinel_integrations::providers::lifx::lifx_room_group_id_hex(
                                next_room,
                            );
                        let _ = self
                            .store
                            .set_resource_metadata_key(
                                res.id,
                                "lifx_room".into(),
                                Some(json!(next_room)),
                            )
                            .await;
                        let _ = self
                            .store
                            .set_resource_metadata_key(
                                res.id,
                                "lifx_group_id".into(),
                                Some(json!(next_gid)),
                            )
                            .await;
                    }
                } else if request.command_name == "light.set_label"
                    && let Some(new_name) = request
                        .input
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                {
                    let _ = self
                        .store
                        .set_resource_name(res.id, new_name.to_string())
                        .await;
                    let _ = self
                        .store
                        .set_resource_metadata_key(
                            res.id,
                            "sentinel_custom_name".into(),
                            Some(json!(new_name)),
                        )
                        .await;
                }

                let mut merged_state = None;
                if let Some(patch) = result.state_patch {
                    let prev_state = res.state.clone();
                    let next_health = if patch.get("reachable").and_then(Value::as_bool)
                        == Some(true)
                        || res.health == ResourceHealth::Unreachable
                    {
                        Some(ResourceHealth::Healthy)
                    } else {
                        None
                    };
                    if let Ok(updated) = self
                        .store
                        .update_resource_state(res.id, patch.clone(), next_health)
                        .await
                    {
                        merged_state = Some(updated.state.clone());
                        self.runtime
                            .record_observed_resource(&updated, Some(request.correlation_id), true)
                            .await;
                        self.sync_light_group_coherence(
                            &updated,
                            &patch,
                            Some(request.correlation_id),
                            true,
                        )
                        .await;
                    }
                    let events = self.events.clone();
                    let res_id = res.id;
                    let corr_id = request.correlation_id;
                    tokio::spawn(async move {
                        events
                            .publish(
                                DomainEvent::new(
                                    "resource.state_changed",
                                    format!("integration:{provider_key}"),
                                    Some(res_id),
                                    json!({"state_patch": patch, "previous_state": prev_state}),
                                )
                                .with_correlation(corr_id),
                            )
                            .await;
                    });
                }
                Ok((result.confirmed, merged_state, result.output))
            }
        }
    }

    /// Keeps Hue `LightGroup` (room/zone) resources and their member `Light` resources
    /// immediately coherent in SQLite and `RuntimeHub` without waiting for delayed
    /// Hue Bridge aggregator SSE events.
    ///
    /// - When `cascade_group_to_members` is true (commanded room toggle/dim), propagates
    ///   power/brightness/color patches to all reachable member lights.
    /// - When an individual light updates (via command OR provider SSE), recomputes any
    ///   owning room's `on` and average lit `brightness` immediately.
    pub async fn sync_light_group_coherence(
        &self,
        updated: &Resource,
        patch: &Value,
        correlation_id: Option<CorrelationId>,
        cascade_group_to_members: bool,
    ) {
        if !matches!(
            updated.kind,
            ResourceKind::LightGroup | ResourceKind::Light | ResourceKind::Floodlight
        ) {
            return;
        }
        if updated.kind == ResourceKind::LightGroup && !cascade_group_to_members {
            return;
        }
        let Ok(all_resources) = self
            .store
            .list_resources_by_instance(updated.integration_instance_id)
            .await
        else {
            return;
        };

        if updated.kind == ResourceKind::LightGroup && cascade_group_to_members {
            let Some(member_ext_ids) = updated
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            else {
                return;
            };
            let member_set: HashSet<&str> =
                member_ext_ids.iter().filter_map(Value::as_str).collect();
            if member_set.is_empty() {
                return;
            }

            let mut member_patch = serde_json::Map::new();
            if let Some(on) = patch.get("on").and_then(Value::as_bool) {
                member_patch.insert("on".into(), json!(on));
            }
            if let Some(b) = patch.get("brightness").and_then(Value::as_i64)
                && b > 0
            {
                member_patch.insert("brightness".into(), json!(b));
            }
            for key in ["color_mode", "mirek", "color_temp_k", "xy"] {
                if let Some(val) = patch.get(key) {
                    member_patch.insert(key.into(), val.clone());
                }
            }
            if member_patch.is_empty() {
                return;
            }
            let member_patch_val = Value::Object(member_patch);

            let batch_updates: Vec<(ResourceId, Value)> = all_resources
                .into_iter()
                .filter(|r| {
                    r.integration_instance_id == updated.integration_instance_id
                        && member_set.contains(r.external_id.as_str())
                        && r.health != ResourceHealth::Unreachable
                })
                .map(|r| (r.id, member_patch_val.clone()))
                .collect();

            if let Ok(updated_members) =
                self.store.update_resource_states_batch(batch_updates).await
            {
                for updated_member in updated_members {
                    self.runtime
                        .record_observed_resource(&updated_member, correlation_id, true)
                        .await;
                    self.homekit
                        .notify_resource_event(
                            updated_member.id,
                            "light.updated",
                            &updated_member.state,
                        )
                        .await;
                }
            }
        } else if matches!(updated.kind, ResourceKind::Light | ResourceKind::Floodlight) {
            for grp in &all_resources {
                if grp.kind != ResourceKind::LightGroup
                    || grp.integration_instance_id != updated.integration_instance_id
                {
                    continue;
                }
                let Some(member_ext_ids) = grp
                    .metadata
                    .get("member_light_external_ids")
                    .and_then(Value::as_array)
                else {
                    continue;
                };
                if !member_ext_ids
                    .iter()
                    .any(|v| v.as_str() == Some(updated.external_id.as_str()))
                {
                    continue;
                }
                let member_set: HashSet<&str> =
                    member_ext_ids.iter().filter_map(Value::as_str).collect();

                let mut any_on = false;
                let mut lit_bri_sum: i64 = 0;
                let mut lit_bri_count: i64 = 0;
                for m in &all_resources {
                    if m.integration_instance_id != grp.integration_instance_id
                        || !member_set.contains(m.external_id.as_str())
                    {
                        continue;
                    }
                    let current = if m.id == updated.id { updated } else { m };
                    if current.health == ResourceHealth::Unreachable {
                        continue;
                    }
                    if current.state.get("on").and_then(Value::as_bool) == Some(true) {
                        any_on = true;
                        let b = current
                            .state
                            .get("brightness")
                            .and_then(Value::as_i64)
                            .unwrap_or(100);
                        lit_bri_sum += b;
                        lit_bri_count += 1;
                    }
                }

                let prev_on = grp
                    .state
                    .get("on")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let prev_bri = grp.state.get("brightness").and_then(Value::as_i64);
                let next_bri = if any_on && lit_bri_count > 0 {
                    Some((lit_bri_sum + lit_bri_count / 2) / lit_bri_count)
                } else {
                    None
                };

                let mut grp_patch = serde_json::Map::new();
                if prev_on != any_on {
                    grp_patch.insert("on".into(), json!(any_on));
                }
                if let Some(nb) = next_bri
                    && prev_bri != Some(nb)
                {
                    grp_patch.insert("brightness".into(), json!(nb));
                }
                if !grp_patch.is_empty()
                    && let Ok(updated_grp) = self
                        .store
                        .update_resource_state(grp.id, Value::Object(grp_patch), None)
                        .await
                {
                    self.runtime
                        .record_observed_resource(&updated_grp, correlation_id, true)
                        .await;
                }
            }
        }
    }
}

#[async_trait]
impl AutomationCommandInvoker for AppService {
    async fn invoke_command(
        &self,
        actor: &ActorContext,
        request: CommandRequest,
    ) -> Result<CommandExecution, DomainError> {
        self.execute_command(actor, request).await
    }

    async fn get_resource(&self, id: ResourceId) -> Result<Resource, DomainError> {
        self.store.get_resource(id).await.map_err(map_storage)
    }

    fn list_command_descriptors(&self) -> Vec<CommandDescriptor> {
        AppService::list_command_descriptors(self)
    }
}

pub(super) fn build_canonical_command_registry() -> BTreeMap<String, CommandDescriptor> {
    let list = vec![
        CommandDescriptor {
            name: "switch.set_state".into(),
            title: "Set Switch State".into(),
            description: "Turn a switchable light, floodlight, or relay on or off.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({"type": "object", "required": ["on"], "properties": {"on": {"type": "boolean"}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_brightness".into(),
            title: "Set Light Brightness".into(),
            description: "Set brightness percentage (0-100) for a dimmable light or floodlight.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Dimmable),
            input_schema: json!({"type": "object", "required": ["brightness"], "properties": {"brightness": {"type": "integer", "minimum": 0, "maximum": 100}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_color".into(),
            title: "Set Light Color".into(),
            description: "Set color (hue 0-360, saturation 0-100, xy CIE coordinates, RGB, or hex) and optional brightness on a color-capable light.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ColorControl),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "hue": {"type": "number", "minimum": 0, "maximum": 360},
                    "saturation": {"type": "number", "minimum": 0, "maximum": 100},
                    "brightness": {"type": "integer", "minimum": 0, "maximum": 100},
                    "x": {"type": "number", "minimum": 0, "maximum": 1},
                    "y": {"type": "number", "minimum": 0, "maximum": 1},
                    "r": {"type": "integer", "minimum": 0, "maximum": 255},
                    "g": {"type": "integer", "minimum": 0, "maximum": 255},
                    "b": {"type": "integer", "minimum": 0, "maximum": 255},
                    "hex": {"type": "string", "minLength": 1},
                    "color_hex": {"type": "string", "minLength": 1}
                },
                "anyOf": [
                    {"required": ["hue"]},
                    {"required": ["x", "y"]},
                    {"required": ["r", "g", "b"]},
                    {"required": ["hex"]},
                    {"required": ["color_hex"]}
                ],
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_color_temp".into(),
            title: "Set Light Color Temperature".into(),
            description: "Adjust color temperature in Kelvin (1500-9000K) or Mirek (153-500) on a tunable white light.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ColorTempControl),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "color_temp_k": {"type": "integer", "minimum": 1500, "maximum": 9000},
                    "kelvin": {"type": "integer", "minimum": 1500, "maximum": 9000},
                    "mirek": {"type": "integer", "minimum": 153, "maximum": 500},
                    "brightness": {"type": "integer", "minimum": 0, "maximum": 100}
                },
                "anyOf": [
                    {"required": ["color_temp_k"]},
                    {"required": ["kelvin"]},
                    {"required": ["mirek"]}
                ],
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "scene.activate".into(),
            title: "Activate Lighting Scene".into(),
            description: "Recall a room or zone scene on a lighting controller such as Philips Hue or LIFX.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::SceneActivatable),
            input_schema: json!({"type": "object", "required": ["scene_id"], "properties": {"scene_id": {"type": "string", "minLength": 1}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.identify".into(),
            title: "Identify Smart Light".into(),
            description: "Blink or pulse a smart light to visually identify its physical fixture.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "duration_sec": {"type": "number", "minimum": 0.5, "maximum": 30},
                    "count": {"type": "integer", "minimum": 1, "maximum": 10}
                },
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_label".into(),
            title: "Rename Smart Light".into(),
            description: "Set the display label directly on a smart light.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "minLength": 1, "maxLength": 64},
                    "label": {"type": "string", "minLength": 1, "maxLength": 64}
                },
                "anyOf": [
                    {"required": ["name"]},
                    {"required": ["label"]}
                ],
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "light.set_room".into(),
            title: "Assign Light to Room".into(),
            description: "Assign a smart light to a Room group or clear its room assignment.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Switchable),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "room_name": {"type": "string"},
                    "clear_room": {"type": "boolean"}
                },
                "anyOf": [
                    {
                        "required": ["room_name"],
                        "properties": { "room_name": {"type": "string", "minLength": 1} }
                    },
                    {
                        "required": ["clear_room"],
                        "properties": { "clear_room": {"const": true} }
                    }
                ],
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "climate.set_mode".into(),
            title: "Set Thermostat HVAC Mode".into(),
            description: "Set thermostat target mode ('off', 'heat', 'cool', or 'auto').".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["off", "heat", "cool", "auto"]}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.set_target_temperature".into(),
            title: "Set Thermostat Target Temperature".into(),
            description: "Set target temperature in Fahrenheit or Celsius (or heat/cool band thresholds and optional mode).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["off", "heat", "cool", "auto"]},
                    "target_temp_f": {"type": "number", "minimum": 45, "maximum": 95},
                    "target_temp_c": {"type": "number", "minimum": 7, "maximum": 35},
                    "heat_setpoint_f": {"type": "number", "minimum": 45, "maximum": 90},
                    "cool_setpoint_f": {"type": "number", "minimum": 50, "maximum": 95}
                },
                "anyOf": [
                    {"required": ["target_temp_f"]},
                    {"required": ["target_temp_c"]},
                    {"required": ["heat_setpoint_f"]},
                    {"required": ["cool_setpoint_f"]}
                ],
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.set_comfort_mode".into(),
            title: "Set Thermostat Comfort Mode".into(),
            description: "Switch a thermostat's comfort mode ('home', 'sleep', or 'away').".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "required": ["comfort_mode"], "properties": {"comfort_mode": {"type": "string", "enum": ["home", "sleep", "away"]}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "climate.resume_schedule".into(),
            title: "Resume Thermostat Schedule".into(),
            description: "Clear any manual hold on a thermostat and resume its active schedule.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ClimateControl),
            input_schema: json!({"type": "object", "properties": {}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "appliance.control".into(),
            title: "Control Smart Appliance".into(),
            description: "Send a control action to a supported smart appliance or sound machine.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::ApplianceControl),
            input_schema: json!({
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "start", "stop", "pause", "power_on", "power_off",
                            "set_percentage", "set_preset_mode", "set_humidity", "set_mode",
                            "set_volume", "set_sound", "play_favorite", "play_routine",
                            "set_color", "turn_light_off", "stop_sound", "turn_off",
                            "set_toddler_lock", "set_clock", "set_routine_enabled", "refresh_routines"
                        ]
                    },
                    "program": {"type": "string"},
                    "percentage": {"type": "number", "minimum": 0, "maximum": 100},
                    "humidity": {"type": "number", "minimum": 0, "maximum": 100},
                    "mode": {"type": "string"},
                    "preset_mode": {"type": "string"},
                    "volume": {"type": "integer", "minimum": 0, "maximum": 100},
                    "sound": {"type": "string"},
                    "sound_id": {"type": "integer"},
                    "routine_id": {"type": "integer"},
                    "favorite_id": {"type": "integer"},
                    "routine_name": {"type": "string"},
                    "favorite_name": {"type": "string"},
                    "step": {"type": "integer", "minimum": 0},
                    "r": {"type": "integer", "minimum": 0, "maximum": 255},
                    "g": {"type": "integer", "minimum": 0, "maximum": 255},
                    "b": {"type": "integer", "minimum": 0, "maximum": 255},
                    "brightness": {"type": "integer", "minimum": 0, "maximum": 100},
                    "enabled": {"type": "boolean"},
                    "locked": {"type": "boolean"},
                    "format": {"type": "string"},
                    "military": {"type": "boolean"}
                },
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "mqtt.publish".into(),
            title: "Publish MQTT Message".into(),
            description: "Publish a payload to an MQTT broker topic.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "required": ["topic", "payload"],
                "properties": {
                    "topic": {"type": "string", "minLength": 1},
                    "payload": {},
                    "retain": {"type": "boolean"},
                    "qos": {"type": "integer", "minimum": 0, "maximum": 2}
                },
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.play".into(),
            title: "Play Media".into(),
            description: "Start or resume playback on a Sonos, Plex, or AirPlay player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.pause".into(),
            title: "Pause Media".into(),
            description: "Pause playback on a Sonos, Plex, or AirPlay player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.stop".into(),
            title: "Stop Media".into(),
            description: "Stop playback on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.next".into(),
            title: "Next Track".into(),
            description: "Skip to the next track on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.previous".into(),
            title: "Previous Track".into(),
            description: "Return to the previous track on a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.set_volume".into(),
            title: "Set Media Volume".into(),
            description: "Adjust media player volume (0-100%).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "media.set_mute".into(),
            title: "Mute Media Player".into(),
            description: "Mute or unmute a media player.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::MediaPlayback),
            input_schema: json!({"type": "object", "required": ["muted"], "properties": {"muted": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "lock.lock".into(),
            title: "Lock Smart Lock".into(),
            description: "Engage the deadbolt on a smart lock.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::LockControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "lock.unlock".into(),
            title: "Unlock Smart Lock".into(),
            description: "Disengage the deadbolt on a smart lock (security-gated).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::LockControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "garage.open".into(),
            title: "Open Garage Door".into(),
            description: "Open a connected garage door (security-gated).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "garage.close".into(),
            title: "Close Garage Door".into(),
            description: "Close a connected garage door.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "garage.stop".into(),
            title: "Stop Garage Door".into(),
            description: "Halt garage door movement immediately.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::CoverControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 6000,
        },
        CommandDescriptor {
            name: "vehicle.climate_start".into(),
            title: "Start EV Pre-Conditioning".into(),
            description: "Warm up or cool down an EV cabin remotely.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "vehicle.climate_stop".into(),
            title: "Stop EV Climate".into(),
            description: "Turn off remote EV cabin climate.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.charge_start".into(),
            title: "Start EV Charging".into(),
            description: "Begin charging a plugged-in EV.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.charge_stop".into(),
            title: "Stop EV Charging".into(),
            description: "Stop active EV charging.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.set_charge_limit".into(),
            title: "Set EV Charge Limit".into(),
            description: "Set EV daily or trip charge limit percentage (50-100%).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object", "required": ["percent"], "properties": {"percent": {"type": "integer", "minimum": 50, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "vehicle.lock".into(),
            title: "Lock Vehicle".into(),
            description: "Lock a connected EV.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::VehicleControl),
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 12000,
        },
        CommandDescriptor {
            name: "camera.set_status_led".into(),
            title: "Set Camera Status LED".into(),
            description: "Enable or disable the physical status LED on a camera.".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["enabled"], "properties": {"enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_hdr".into(),
            title: "Set Camera HDR Mode".into(),
            description: "Configure camera HDR mode ('auto', 'normal', 'off').".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["auto", "normal", "off"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_ir_mode".into(),
            title: "Set Camera Night Vision IR Mode".into(),
            description: "Configure camera infrared night vision mode ('auto', 'on', 'off', 'autoFilterOnly').".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["mode"], "properties": {"mode": {"type": "string", "enum": ["auto", "on", "off", "autoFilterOnly"]}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_privacy".into(),
            title: "Toggle Camera Privacy Mode".into(),
            description: "Enable or disable privacy masking on a security camera (privileged operation requiring confirmation).".into(),
            required_scope: PermissionScope::Security,
            required_capability: Some(CapabilityKind::Streamable),
            input_schema: json!({"type": "object", "required": ["enabled"], "properties": {"enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "camera.set_lcd_message".into(),
            title: "Set Doorbell LCD Message".into(),
            description: "Display a preset or custom message on a doorbell LCD screen with optional auto-reset timer, or reset to default.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Doorbell),
            input_schema: json!({"type": "object", "properties": {"message_type": {"type": "string", "enum": ["CUSTOM_MESSAGE", "LEAVE_PACKAGE_AT_DOOR", "DO_NOT_DISTURB", "WELCOME", "RESET"]}, "text": {"type": "string", "maxLength": 30}, "duration_minutes": {"type": "integer", "minimum": 0}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "camera.speak".into(),
            title: "Speak Through Camera Speaker".into(),
            description: "Play a spoken text-to-speech announcement or recorded voice clip through a camera or doorbell speaker.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::TwoWayAudio),
            input_schema: json!({"type": "object", "properties": {"text": {"type": "string", "maxLength": 500}, "voice": {"type": "string"}, "audio_base64": {"type": "string"}, "audio_mime": {"type": "string"}, "volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 30000,
        },
        CommandDescriptor {
            name: "camera.set_speaker_volume".into(),
            title: "Set Camera Speaker Volume".into(),
            description: "Adjust built-in camera or doorbell speaker volume (0-100).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::TwoWayAudio),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "chime.set_volume".into(),
            title: "Set Smart Chime Volume".into(),
            description: "Adjust chime speaker volume (0-100).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::Chime),
            input_schema: json!({"type": "object", "required": ["volume"], "properties": {"volume": {"type": "integer", "minimum": 0, "maximum": 100}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "device.reboot".into(),
            title: "Reboot Resource".into(),
            description: "Gracefully restart a managed device or compute host (requires confirmation).".into(),
            required_scope: PermissionScope::Admin,
            required_capability: Some(CapabilityKind::Restartable),
            input_schema: json!({"type": "object", "properties": {}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: true,
            idempotent: false,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.get_guest_wifi".into(),
            title: "Fetch Guest Wi-Fi Credentials".into(),
            description: "Live-fetch UniFi Wi-Fi networks and current passphrase for generating a Guest Wi-Fi QR code (never logged or stored).".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "properties": {}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "network.set_wlan_enabled".into(),
            title: "Toggle Wi-Fi Network".into(),
            description: "Enable or disable a UniFi Wi-Fi SSID such as your Guest Wi-Fi network.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["wlan_id", "enabled"], "properties": {"wlan_id": {"type": "string"}, "enabled": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.set_wlan_passphrase".into(),
            title: "Update Wi-Fi Passphrase".into(),
            description: "Rotate or update a UniFi Wi-Fi network passphrase (8-63 characters) so guests can scan a fresh QR code.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["wlan_id", "passphrase"], "properties": {"wlan_id": {"type": "string"}, "passphrase": {"type": "string", "minLength": 8, "maxLength": 63}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.authorize_guest".into(),
            title: "Authorize UniFi Guest Wi-Fi Client".into(),
            description: "Authorizes a guest client MAC address via UniFi Hotspot stamgr so Sentinel can serve as your native External Captive Portal.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["mac"], "properties": {"mac": {"type": "string"}, "ap_mac": {"type": "string"}, "minutes": {"type": "integer", "minimum": 5, "maximum": 43200}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "network.unauthorize_guest".into(),
            title: "Unauthorize UniFi Guest Wi-Fi Client".into(),
            description: "Revokes a guest client's UniFi Hotspot authorization so they must re-authenticate through the Guest Portal.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({"type": "object", "required": ["mac"], "properties": {"mac": {"type": "string"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "integration.sync".into(),
            title: "Reconcile Integration".into(),
            description: "Trigger immediate discovery and state reconciliation for an integration instance.".into(),
            required_scope: PermissionScope::Admin,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["integration_id"], "properties": {"integration_id": {"type": "string", "format": "uuid"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "homekit.publish_resource".into(),
            title: "Publish or Unpublish Resource to Apple Home".into(),
            description: "Selectively publish a non-native resource via Sentinel's HomeKit bridge (blocks redundant proxying of NativeDirect devices).".into(),
            required_scope: PermissionScope::Admin,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["published"], "properties": {"published": {"type": "boolean"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "automation.trigger".into(),
            title: "Trigger Automation Manually".into(),
            description: "Execute an automation definition immediately through the canonical command bus.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["automation_id"], "properties": {"automation_id": {"type": "string", "format": "uuid"}}}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 30000,
        },
        CommandDescriptor {
            name: "launcher.upsert_app".into(),
            title: "Create or Update Launcher Application".into(),
            description: "Create or update an application or bookmark in Sentinel's launcher registry.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "anyOf": [
                    {
                        "type": "object",
                        "required": ["app"],
                        "properties": {
                            "app": {
                                "type": "object",
                                "required": ["name", "url"],
                                "properties": {
                                    "name": {"type": "string", "minLength": 1},
                                    "url": {"type": "string", "minLength": 1}
                                }
                            }
                        }
                    },
                    {
                        "type": "object",
                        "required": ["name", "url"],
                        "properties": {
                            "name": {"type": "string", "minLength": 1},
                            "url": {"type": "string", "minLength": 1}
                        }
                    }
                ]
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "launcher.delete_app".into(),
            title: "Delete Launcher Application".into(),
            description: "Delete an application or bookmark from Sentinel's launcher registry.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object", "required": ["app_id"], "properties": {"app_id": {"type": "string", "minLength": 1}}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "workspace.upsert".into(),
            title: "Create or Update Workspace".into(),
            description: "Create or update a personal workspace layout, widgets, and theme override.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "anyOf": [
                    {
                        "type": "object",
                        "required": ["workspace"],
                        "properties": {
                            "workspace": {
                                "type": "object",
                                "required": ["name"],
                                "properties": {
                                    "name": {"type": "string", "minLength": 1}
                                }
                            },
                            "expected_revision": {"type": ["integer", "null"]}
                        }
                    },
                    {
                        "type": "object",
                        "required": ["name"],
                        "properties": {
                            "name": {"type": "string", "minLength": 1},
                            "expected_revision": {"type": ["integer", "null"]}
                        }
                    }
                ]
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "feed.subscribe".into(),
            title: "Subscribe to RSS/Atom Feed".into(),
            description: "Subscribe to an RSS or Atom feed with automatic feed discovery and SSRF validation.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": {"type": "string", "minLength": 1},
                    "title": {"type": ["string", "null"]},
                    "category": {"type": ["string", "null"]},
                    "collection": {"type": ["string", "null"]},
                    "refresh_interval_secs": {"type": ["integer", "null"], "minimum": 60}
                }
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "feed.refresh".into(),
            title: "Refresh RSS/Atom Feed".into(),
            description: "Immediately refresh one or all RSS/Atom feed subscriptions.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "feed_id": {"type": ["string", "null"]}
                },
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 20000,
        },
        CommandDescriptor {
            name: "theme.update_appearance".into(),
            title: "Update Theme & Appearance".into(),
            description: "Switch active Sentinel theme, fonts, density, or appearance settings.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({"type": "object"}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "network.set_client_vlan_override".into(),
            title: "Assign Client VLAN Override".into(),
            description: "Assign or clear a Virtual Network / VLAN override for a LAN client on the network controller.".into(),
            required_scope: PermissionScope::Admin,
            required_capability: Some(CapabilityKind::NetworkConnectivity),
            input_schema: json!({
                "type": "object",
                "required": ["mac"],
                "properties": {
                    "mac": {"type": "string", "minLength": 1},
                    "network_id": {"type": ["string", "null"]},
                    "network_name": {"type": ["string", "null"]},
                    "clear": {"type": "boolean"},
                    "reconnect": {"type": "boolean"},
                    "name": {"type": ["string", "null"]}
                },
                "additionalProperties": false
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
        CommandDescriptor {
            name: "weather.refresh".into(),
            title: "Refresh Weather Forecast".into(),
            description: "Invalidate cached regional forecast and sync weather telemetry immediately.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::HealthReporting),
            input_schema: json!({"type": "object", "properties": {}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 10000,
        },
        CommandDescriptor {
            name: "weather.clear_station".into(),
            title: "Clear Local Weather Station".into(),
            description: "Clear persisted local Personal Weather Station reading from the Weather provider.".into(),
            required_scope: PermissionScope::Control,
            required_capability: Some(CapabilityKind::HealthReporting),
            input_schema: json!({"type": "object", "properties": {}, "additionalProperties": false}),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 5000,
        },
        CommandDescriptor {
            name: "system.notify".into(),
            title: "Send Household Notification".into(),
            description: "Dispatch a Sentinel push notification from a deterministic automation rule.".into(),
            required_scope: PermissionScope::Control,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "url": { "type": "string" }
                }
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: false,
            default_timeout_ms: 8000,
        },
        CommandDescriptor {
            name: "system.run_triage".into(),
            title: "Trigger Read-Only Triage Brief".into(),
            description: "Trigger a bounded, rate-limited read-only autonomous triage brief from a deterministic rule.".into(),
            required_scope: PermissionScope::Observe,
            required_capability: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "trigger_event": { "type": "string" },
                    "prompt": { "type": "string" }
                }
            }),
            output_schema: json!({"type": "object"}),
            requires_confirmation: false,
            idempotent: true,
            default_timeout_ms: 15000,
        },
    ];
    list.into_iter().map(|d| (d.name.clone(), d)).collect()
}
