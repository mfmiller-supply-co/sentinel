//! First-class bidirectional authenticated WebSocket protocol (`/api/v1/ws`).
//! Features:
//! - Selective subscriptions by resource, capability, integration, event type, and space
//! - Bounded per-client outbound queues with explicit backpressure & drop accounting
//! - Monotonic sequence tracking, replay on reconnect, and gap-triggered reconciliation
//! - Canonical command execution & cancellation with live progress events
//! - Heartbeats and periodic runtime health updates

use std::collections::HashMap;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

use sentinel_application::{AppService, RuntimeSignal};
use sentinel_core::{
    ActorContext, DomainError, RelationshipKind, Resource, ResourceId, SubscriptionFilter,
    WsClientMessage, WsServerMessage,
};

const CLIENT_QUEUE_CAPACITY: usize = 128;

enum OutboundFrame {
    Json(Box<WsServerMessage>),
    Ping,
}

pub async fn handle_ws_session(socket: WebSocket, app: AppService, actor: ActorContext) {
    app.runtime().ws_connected();
    let (mut ws_sink, mut ws_stream) = socket.split();
    let (out_tx, mut out_rx) = mpsc::channel::<OutboundFrame>(CLIENT_QUEUE_CAPACITY);

    let rt_writer = app.runtime().clone();
    let mut writer_task = tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            match frame {
                OutboundFrame::Json(msg) => {
                    rt_writer.queue_dequeued();
                    let Ok(text) = serde_json::to_string(&msg) else {
                        continue;
                    };
                    if ws_sink.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                OutboundFrame::Ping => {
                    if ws_sink
                        .send(Message::Ping(Vec::new().into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    // Send Hello handshake immediately
    enqueue_nonblocking(
        &out_tx,
        app.runtime(),
        WsServerMessage::Hello {
            protocol_version: 1,
            server_version: env!("CARGO_PKG_VERSION").to_string(),
            current_sequence: app.runtime().current_sequence(),
            actor_label: actor.label.clone(),
            timestamp: Utc::now(),
        },
    );

    let mut subscriptions: HashMap<String, SubscriptionFilter> = HashMap::new();
    let mut sig_rx = app.runtime().subscribe_signals();
    let mut health_tick = tokio::time::interval(Duration::from_secs(5));
    health_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    health_tick.tick().await;
    let mut ping_tick = tokio::time::interval(Duration::from_secs(20));
    ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ping_tick.tick().await;

    // Cache resource metadata & space membership for selective filtering
    let mut resource_cache = build_resource_index(&app).await;

    loop {
        tokio::select! {
            _ = &mut writer_task => {
                // Outbound TCP/WS sink closed or errored; tear down session cleanly
                break;
            }
            incoming = ws_stream.next() => {
                let Some(Ok(msg)) = incoming else {
                    break;
                };
                match msg {
                    Message::Text(text) => {
                        match serde_json::from_str::<WsClientMessage>(&text) {
                            Ok(client_msg) => {
                                handle_client_message(
                                    client_msg,
                                    &app,
                                    &actor,
                                    &out_tx,
                                    &mut subscriptions,
                                    &mut resource_cache,
                                )
                                .await;
                            }
                            Err(err) => {
                                enqueue_nonblocking(
                                    &out_tx,
                                    app.runtime(),
                                    WsServerMessage::Error {
                                        request_id: None,
                                        code: "invalid_message".into(),
                                        message: format!("Malformed WebSocket envelope: {err}"),
                                        confirmation_token: None,
                                        reason: None,
                                        timestamp: Utc::now(),
                                    },
                                );
                            }
                        }
                    }
                    Message::Ping(_) | Message::Pong(_) => {}
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            signal = sig_rx.recv() => {
                match signal {
                    Ok(sig) => {
                        if matches!(sig, RuntimeSignal::Event { ref event, .. } if event.event_type == "integration.synced") {
                            resource_cache = build_resource_index(&app).await;
                        }
                        if matches_any_subscription(&sig, &subscriptions, &resource_cache)
                            && actor_authorized_for_signal(&actor, &sig, &resource_cache)
                            && let Some(ws_msg) = signal_to_ws_message(sig)
                        {
                            enqueue_nonblocking(&out_tx, app.runtime(), ws_msg);
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                        for _ in 0..n {
                            app.runtime().record_dropped_message();
                        }
                        // Prompt authoritative snapshot on client lag
                        let live_states = app.runtime().snapshot_live_states(&[]).await;
                        enqueue_nonblocking(
                            &out_tx,
                            app.runtime(),
                            WsServerMessage::Snapshot {
                                request_id: None,
                                current_sequence: app.runtime().current_sequence(),
                                live_states,
                                timestamp: Utc::now(),
                            },
                        );
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = ping_tick.tick() => {
                let _ = out_tx.try_send(OutboundFrame::Ping);
            }
            _ = health_tick.tick() => {
                let wants_health = subscriptions.values().any(|f| f.include_runtime_health);
                if wants_health
                    && let Ok(introspection) = app.runtime_introspection(&actor).await
                {
                    enqueue_nonblocking(
                        &out_tx,
                        app.runtime(),
                        WsServerMessage::RuntimeHealth {
                            sequence: app.runtime().current_sequence(),
                            request_id: None,
                            introspection,
                            timestamp: Utc::now(),
                        },
                    );
                }
            }
        }
    }

    let remaining_subs = subscriptions.len();
    drop(out_tx);
    if !writer_task.is_finished() {
        let _ = writer_task.await;
    }
    app.runtime().ws_disconnected(remaining_subs);
}

async fn handle_client_message(
    msg: WsClientMessage,
    app: &AppService,
    actor: &ActorContext,
    out_tx: &mpsc::Sender<OutboundFrame>,
    subscriptions: &mut HashMap<String, SubscriptionFilter>,
    resource_cache: &mut ResourceFilterIndex,
) {
    match msg {
        WsClientMessage::Ping { ts } => {
            enqueue_nonblocking(
                out_tx,
                app.runtime(),
                WsServerMessage::Pong {
                    ts,
                    server_ts: Utc::now().timestamp_millis(),
                },
            );
        }
        WsClientMessage::Subscribe {
            subscription_id,
            filter,
            last_sequence,
        } => {
            let is_new = !subscriptions.contains_key(&subscription_id);
            subscriptions.insert(subscription_id.clone(), filter.clone());
            if is_new {
                app.runtime().subscription_added();
            }
            *resource_cache = build_resource_index(app).await;

            let (replayed, reconciliation_required) = match last_sequence {
                Some(seq) => app.runtime().replay_since(seq).await,
                None => (Vec::new(), false),
            };

            let mut replayed_count = 0usize;
            for sig in replayed {
                if matches_filter(&sig, &filter, resource_cache)
                    && let Some(ws_msg) = signal_to_ws_message(sig)
                {
                    enqueue_nonblocking(out_tx, app.runtime(), ws_msg);
                    replayed_count += 1;
                }
            }

            enqueue_nonblocking(
                out_tx,
                app.runtime(),
                WsServerMessage::Subscribed {
                    subscription_id,
                    current_sequence: app.runtime().current_sequence(),
                    replayed_count,
                    reconciliation_required,
                },
            );
        }
        WsClientMessage::Unsubscribe { subscription_id } => {
            if subscriptions.remove(&subscription_id).is_some() {
                app.runtime().subscription_removed();
            }
            enqueue_nonblocking(
                out_tx,
                app.runtime(),
                WsServerMessage::Unsubscribed { subscription_id },
            );
        }
        WsClientMessage::RequestSnapshot {
            request_id,
            resource_ids,
        } => {
            let live_states = app.runtime().snapshot_live_states(&resource_ids).await;
            enqueue_nonblocking(
                out_tx,
                app.runtime(),
                WsServerMessage::Snapshot {
                    request_id: Some(request_id),
                    current_sequence: app.runtime().current_sequence(),
                    live_states,
                    timestamp: Utc::now(),
                },
            );
        }
        WsClientMessage::RequestRuntimeIntrospection { request_id } => {
            match app.runtime_introspection(actor).await {
                Ok(introspection) => enqueue_nonblocking(
                    out_tx,
                    app.runtime(),
                    WsServerMessage::RuntimeHealth {
                        sequence: app.runtime().current_sequence(),
                        request_id: Some(request_id),
                        introspection,
                        timestamp: Utc::now(),
                    },
                ),
                Err(err) => enqueue_domain_error(out_tx, app.runtime(), Some(request_id), err),
            }
        }
        WsClientMessage::ExecuteCommand {
            request_id,
            command,
        } => {
            // Spawn command execution so slow provider calls never block the WS receive loop
            let app_c = app.clone();
            let actor_c = actor.clone();
            let tx_c = out_tx.clone();
            tokio::spawn(async move {
                match app_c.execute_command(&actor_c, command).await {
                    Ok(execution) => {
                        enqueue_nonblocking(
                            &tx_c,
                            app_c.runtime(),
                            WsServerMessage::CommandProgress {
                                sequence: app_c.runtime().current_sequence(),
                                request_id: Some(request_id),
                                execution,
                                timestamp: Utc::now(),
                            },
                        );
                    }
                    Err(err) => enqueue_domain_error(&tx_c, app_c.runtime(), Some(request_id), err),
                }
            });
        }
        WsClientMessage::CancelCommand {
            request_id,
            execution_id,
        } => {
            if let Err(err) = app.cancel_command(actor, execution_id).await {
                enqueue_domain_error(out_tx, app.runtime(), Some(request_id), err);
            }
        }
    }
}

fn enqueue_nonblocking(
    tx: &mpsc::Sender<OutboundFrame>,
    runtime: &sentinel_application::RuntimeHub,
    msg: WsServerMessage,
) {
    match tx.try_send(OutboundFrame::Json(Box::new(msg))) {
        Ok(()) => runtime.queue_enqueued(),
        Err(_) => {
            // Bounded backpressure: drop/coalesce rather than stalling the runtime
            runtime.record_dropped_message();
        }
    }
}

fn enqueue_domain_error(
    tx: &mpsc::Sender<OutboundFrame>,
    runtime: &sentinel_application::RuntimeHub,
    request_id: Option<String>,
    err: DomainError,
) {
    let msg = match err {
        DomainError::ConfirmationRequired {
            command,
            confirmation_token,
            reason,
        } => WsServerMessage::Error {
            request_id,
            code: "confirmation_required".into(),
            message: format!("Confirmation required for {command}"),
            confirmation_token: Some(confirmation_token),
            reason: Some(reason),
            timestamp: Utc::now(),
        },
        other => WsServerMessage::Error {
            request_id,
            code: "domain_error".into(),
            message: other.to_string(),
            confirmation_token: None,
            reason: None,
            timestamp: Utc::now(),
        },
    };
    enqueue_nonblocking(tx, runtime, msg);
}

struct ResourceFilterIndex {
    resources: HashMap<ResourceId, Resource>,
    resource_spaces: HashMap<ResourceId, Vec<String>>,
}

async fn build_resource_index(app: &AppService) -> ResourceFilterIndex {
    let resources_vec = app.store().list_resources().await.unwrap_or_default();
    let rels = app.store().list_relationships().await.unwrap_or_default();
    let mut resource_spaces: HashMap<ResourceId, Vec<String>> = HashMap::new();
    for rel in rels {
        if matches!(
            rel.kind,
            RelationshipKind::LocatedIn | RelationshipKind::MemberOf
        ) && let Ok(rid) = rel.source_id.parse::<ResourceId>()
        {
            resource_spaces.entry(rid).or_default().push(rel.target_id);
        }
    }
    let resources = resources_vec.into_iter().map(|r| (r.id, r)).collect();
    ResourceFilterIndex {
        resources,
        resource_spaces,
    }
}

fn actor_authorized_for_signal(
    actor: &ActorContext,
    sig: &RuntimeSignal,
    idx: &ResourceFilterIndex,
) -> bool {
    use sentinel_core::PermissionScope;
    if !actor.has_scope(PermissionScope::Observe) {
        return false;
    }
    match sig {
        RuntimeSignal::StateUpdate { resource_id, .. } => idx
            .resources
            .get(resource_id)
            .is_none_or(|r| r.trust_state.allows_observation()),
        RuntimeSignal::Event { event, .. } => {
            if event.event_type.starts_with("security.")
                && !actor.has_scope(PermissionScope::Security)
            {
                return false;
            }
            if let Some(rid) = event.resource_id
                && let Some(res) = idx.resources.get(&rid)
                && !res.trust_state.allows_observation()
            {
                return false;
            }
            true
        }
        RuntimeSignal::CommandProgress { .. } | RuntimeSignal::IntegrationLifecycle { .. } => true,
    }
}

fn matches_any_subscription(
    sig: &RuntimeSignal,
    subs: &HashMap<String, SubscriptionFilter>,
    idx: &ResourceFilterIndex,
) -> bool {
    subs.values().any(|f| matches_filter(sig, f, idx))
}

fn matches_filter(
    sig: &RuntimeSignal,
    filter: &SubscriptionFilter,
    idx: &ResourceFilterIndex,
) -> bool {
    match sig {
        RuntimeSignal::CommandProgress { .. } => filter.include_command_progress,
        RuntimeSignal::IntegrationLifecycle { integration_id, .. } => {
            filter.integration_ids.is_empty() || filter.integration_ids.contains(integration_id)
        }
        RuntimeSignal::StateUpdate {
            resource_id,
            live_state,
            ..
        } => {
            if !filter.resource_ids.is_empty() && !filter.resource_ids.contains(resource_id) {
                return false;
            }
            if !filter.integration_ids.is_empty()
                && !filter
                    .integration_ids
                    .contains(&live_state.integration_instance_id)
            {
                return false;
            }
            if !filter.capabilities.is_empty() {
                let Some(res) = idx.resources.get(resource_id) else {
                    return false;
                };
                if !filter.capabilities.iter().any(|c| res.has_capability(*c)) {
                    return false;
                }
            }
            if !filter.space_ids.is_empty() {
                let spaces = idx.resource_spaces.get(resource_id);
                let matched = spaces.is_some_and(|list| {
                    filter
                        .space_ids
                        .iter()
                        .any(|sid| list.contains(&sid.to_string()))
                });
                if !matched {
                    return false;
                }
            }
            true
        }
        RuntimeSignal::Event { event, .. } => {
            if !filter.event_types.is_empty()
                && !filter.event_types.iter().any(|t| t == &event.event_type)
            {
                return false;
            }
            if !filter.resource_ids.is_empty() {
                let Some(rid) = event.resource_id else {
                    return false;
                };
                if !filter.resource_ids.contains(&rid) {
                    return false;
                }
            }
            true
        }
    }
}

fn signal_to_ws_message(sig: RuntimeSignal) -> Option<WsServerMessage> {
    Some(match sig {
        RuntimeSignal::StateUpdate {
            sequence,
            resource_id,
            live_state,
            correlation_id,
            timestamp,
        } => WsServerMessage::StateUpdate {
            sequence,
            resource_id,
            live_state,
            correlation_id,
            timestamp,
        },
        RuntimeSignal::Event { sequence, event } => WsServerMessage::Event { sequence, event },
        RuntimeSignal::CommandProgress {
            sequence,
            execution,
            timestamp,
        } => WsServerMessage::CommandProgress {
            sequence,
            request_id: None,
            execution,
            timestamp,
        },
        RuntimeSignal::IntegrationLifecycle {
            sequence,
            integration_id,
            status,
            reconnect_attempts,
            last_error,
            timestamp,
        } => WsServerMessage::IntegrationLifecycle {
            sequence,
            integration_id,
            status,
            reconnect_attempts,
            last_error,
            timestamp,
        },
    })
}
