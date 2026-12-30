use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::mpsc;

use sentinel_core::{ActorContext, DomainError, DomainResult};
use sentinel_storage::{AiChatMessageRecord, AiMemoryRecord};

use crate::AppService;
use crate::ai_memory::AgentStreamEvent;

use super::types::{AgentChatTurnResponse, EffectiveModelRuntime, ExecuteAgentActionRequest};
use super::{ai_http_client, emit_stream, human_tool_label};

impl AppService {
    // ── Agentic Home Chat Loop (Sync + Live SSE Streaming) ───────────────────

    pub async fn run_agent_chat_turn(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        task_mode: bool,
    ) -> DomainResult<AgentChatTurnResponse> {
        self.run_agent_chat_turn_internal(
            actor,
            session_id,
            user_text,
            profile_id,
            pinned_modules,
            task_mode,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn run_agent_chat_turn_streaming(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        task_mode: bool,
        stream_tx: mpsc::UnboundedSender<AgentStreamEvent>,
    ) {
        match self
            .run_agent_chat_turn_internal(
                actor,
                session_id,
                user_text,
                profile_id,
                pinned_modules,
                task_mode,
                Some(stream_tx.clone()),
            )
            .await
        {
            Ok(response) => {
                let _ = stream_tx.send(AgentStreamEvent::Done { response });
            }
            Err(e) => {
                let _ = stream_tx.send(AgentStreamEvent::Error {
                    message: e.to_string(),
                });
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_agent_chat_turn_internal(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        task_mode: bool,
        stream_tx: Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> DomainResult<AgentChatTurnResponse> {
        let trimmed = user_text.trim();
        if trimmed.is_empty() {
            return Err(DomainError::Validation("message cannot be empty".into()));
        }

        let mut session = self
            .store()
            .get_ai_chat_session(session_id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("chat session not found".into()))?;
        if session.actor_id != actor.actor_id {
            return Err(DomainError::Forbidden(
                "chat session belongs to another user".into(),
            ));
        }

        if session.title == "New Chat" || session.title.trim().is_empty() {
            let short_title: String = trimmed.chars().take(54).collect();
            let _ = self
                .store()
                .update_ai_chat_session_title(session.id.clone(), short_title.clone())
                .await;
            session.title = short_title;
        }

        let history = self
            .store()
            .list_ai_chat_messages(session.id.clone(), 28)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let user_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "user".into(),
                trimmed.to_string(),
                vec![],
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let turn_started = Instant::now();
        let mut thought_log: Vec<String> = Vec::new();

        // Refresh learned behavioral habits lazily (15m throttle) and load all persistent memories
        emit_stream(
            &stream_tx,
            AgentStreamEvent::Status {
                message: "Reviewing household context & memory…".into(),
            },
        );
        self.maybe_refresh_behavioral_habits(actor).await;
        let memories = self
            .store()
            .list_ai_memories(Some(actor.actor_id), 45)
            .await
            .unwrap_or_default();

        // Resolve active Memory Modules (always-on, topic-matched, time-scheduled, pinned & @mentions)
        let resolved_modules = self
            .resolve_active_memory_modules(actor, trimmed, pinned_modules)
            .await;

        if !resolved_modules.loaded.is_empty() {
            emit_stream(
                &stream_tx,
                AgentStreamEvent::ModulesLoaded {
                    modules: resolved_modules.loaded.clone(),
                    total_tokens: resolved_modules.total_tokens,
                },
            );
        }

        let rt = self.resolve_runtime(profile_id).await;

        let (reply_text, mut tool_traces) = if rt.provider == "local" {
            emit_thinking_note(
                &stream_tx,
                &mut thought_log,
                turn_started,
                "Planning deterministic local tool steps for your request…".into(),
            );
            self.run_local_zero_key_agent(
                actor,
                &rt,
                trimmed,
                task_mode,
                &resolved_modules,
                &stream_tx,
            )
            .await
        } else {
            match self
                .run_llm_agent_loop(
                    actor,
                    &rt,
                    &memories,
                    &resolved_modules.prompt_block,
                    &history,
                    trimmed,
                    task_mode,
                    turn_started,
                    &mut thought_log,
                    &stream_tx,
                )
                .await
            {
                Ok(res) => res,
                Err(err) => {
                    tracing::warn!(
                        provider = %rt.provider,
                        error = %err,
                        "LLM agent call failed; falling back to Sentinel Local Agent"
                    );
                    emit_thinking_note(
                        &stream_tx,
                        &mut thought_log,
                        turn_started,
                        format!(
                            "Model provider ({}) returned an error; switching smoothly to Sentinel Local Agent.",
                            rt.provider
                        ),
                    );
                    let (fallback_text, mut traces) = self
                        .run_local_zero_key_agent(
                            actor,
                            &rt,
                            trimmed,
                            task_mode,
                            &resolved_modules,
                            &stream_tx,
                        )
                        .await;
                    traces.insert(
                        0,
                        json!({
                            "tool": "provider_fallback",
                            "status": "warn",
                            "summary": format!("Provider ({}) error: {err}. Used Sentinel Local Agent.", rt.provider),
                        }),
                    );
                    (fallback_text, traces)
                }
            }
        };

        let thinking_ms = turn_started.elapsed().as_millis() as u64;

        // Attach a deterministic Task Workflow Summary card whenever Task Mode is active
        // or multiple tool steps ran in sequence!
        let has_task_summary = tool_traces
            .iter()
            .any(|t| t.get("tool").and_then(Value::as_str) == Some("task_loop_summary"));
        if !has_task_summary {
            let real_steps: Vec<Value> = tool_traces
                .iter()
                .filter(|t| {
                    let tn = t.get("tool").and_then(Value::as_str).unwrap_or("");
                    !matches!(
                        tn,
                        "memory_modules"
                            | "provider_fallback"
                            | "guardrail_audit"
                            | "task_loop_summary"
                            | "thinking_summary"
                    )
                })
                .enumerate()
                .map(|(idx, t)| {
                    let tn = t.get("tool").and_then(Value::as_str).unwrap_or("tool");
                    json!({
                        "step": idx + 1,
                        "tool": tn,
                        "label": human_tool_label(tn),
                        "status": t.get("status").and_then(Value::as_str).unwrap_or("ok"),
                        "duration_ms": t.get("duration_ms").and_then(Value::as_u64).unwrap_or(0),
                        "summary": t.get("summary").and_then(Value::as_str).unwrap_or(""),
                    })
                })
                .collect();
            if task_mode || real_steps.len() > 1 {
                tool_traces.push(json!({
                    "tool": "task_loop_summary",
                    "status": "ok",
                    "summary": format!("Deterministic workflow · {} step{}", real_steps.len(), if real_steps.len() == 1 { "" } else { "s" }),
                    "result": {
                        "mode": if rt.provider == "local" { "local_workflow" } else { "llm_tool_router" },
                        "task_mode": task_mode,
                        "step_count": real_steps.len(),
                        "steps": real_steps,
                    }
                }));
            }
        }

        // Deterministic post-turn anti-hallucination grounding audit
        let audit = crate::ai_guardrails::audit_reply_against_traces(&reply_text, &tool_traces);
        let reply_text = audit.final_reply;
        tool_traces.push(json!({
            "tool": "guardrail_audit",
            "status": if audit.verdict == "unverified_claim_caught" { "warn" } else { "ok" },
            "summary": format!("Grounding: {}", audit.verdict),
            "result": {
                "verdict": audit.verdict,
                "verified_tool_count": audit.verified_tool_count,
                "mutating_succeeded": audit.mutating_succeeded,
                "pending_approvals": audit.pending_approvals,
                "tool_errors": audit.tool_errors,
                "warnings": audit.warnings,
            }
        }));

        if !resolved_modules.loaded.is_empty() {
            tool_traces.insert(
                0,
                json!({
                    "tool": "memory_modules",
                    "status": "ok",
                    "summary": format!(
                        "Loaded {} memory module{} (~{} tokens)",
                        resolved_modules.loaded.len(),
                        if resolved_modules.loaded.len() == 1 { "" } else { "s" },
                        resolved_modules.total_tokens
                    ),
                    "result": {
                        "modules": resolved_modules.loaded,
                        "total_tokens": resolved_modules.total_tokens,
                    }
                }),
            );
        }

        if !thought_log.is_empty() || thinking_ms >= 250 {
            tool_traces.insert(
                0,
                json!({
                    "tool": "thinking_summary",
                    "status": "ok",
                    "duration_ms": thinking_ms,
                    "summary": format!("Thought for {:.1}s", (thinking_ms as f64 / 1000.0).max(0.2)),
                    "result": {
                        "thinking_ms": thinking_ms,
                        "model": rt.chat_model,
                        "thoughts": thought_log,
                    }
                }),
            );
        }

        // Stream reply smoothly with calm, conversational pacing and natural sentence pauses
        if stream_tx.is_some() && !reply_text.is_empty() {
            stream_reply_naturally(&stream_tx, &reply_text).await;
        }

        let assistant_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "assistant".into(),
                reply_text,
                tool_traces,
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        session.updated_at = assistant_msg.created_at;

        Ok(AgentChatTurnResponse {
            session,
            user_message: user_msg,
            assistant_message: assistant_msg,
        })
    }

    pub async fn execute_approved_agent_action(
        &self,
        actor: &ActorContext,
        req: ExecuteAgentActionRequest,
    ) -> DomainResult<Value> {
        if let Err(msg) =
            crate::ai_guardrails::validate_tool_arguments(&req.tool_name, &req.arguments)
        {
            return Ok(json!({ "error": msg, "guardrail_blocked": true }));
        }
        let out = self
            .execute_agent_tool(
                actor,
                "approved_action",
                &req.tool_name,
                &req.arguments,
                true,
                true,
                None,
                &None,
            )
            .await;
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_llm_agent_loop(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        memories: &[AiMemoryRecord],
        modules_prompt_block: &str,
        history: &[AiChatMessageRecord],
        user_text: &str,
        task_mode: bool,
        turn_started: Instant,
        thought_log: &mut Vec<String>,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> Result<(String, Vec<Value>), String> {
        let client = ai_http_client();
        let mut system_prompt =
            build_agent_system_prompt(&rt.system_prompt_extra, memories, modules_prompt_block);
        // True Autonomous Agentic Loop Discipline: Plan -> Act -> Observe -> Self-Correct -> Verify -> Synthesize
        let grounding = self.build_deterministic_task_grounding_snapshot().await;
        system_prompt.push_str("\n\n=== AGENTIC LOOP ENGINE ===\n");
        system_prompt.push_str(
            "Operate as a true multi-step autonomous agent (Plan → Act → Observe → Self-Correct → Verify → Synthesize):\n\
            - Use exact device, member, and runbook identifiers from the grounding snapshot or tool outputs—never invent names or claim an action succeeded unless a tool returned ok=true.\n\
            - For multi-part or investigative questions, chain multiple tool rounds iteratively: read initial state, inspect what came back, and call follow-up tools (including `runbook_search`/`runbook_read` for infrastructure docs, `telemetry_summary`, `get_homelab_pulse`, `list_devices`, `get_climate_status`, `search_camera_events`, `get_network_status`) until you have the complete verified picture.\n\
            - RUNBOOK REFERENCE & KEEP-IN-SYNC WORKFLOW: Whenever a question touches home infrastructure, VLANs, firewalls, NAS, backups, compute hosts, Plex, observability, or studio ops, consult `runbook_search`/`runbook_read` AND cross-check live tools (`telemetry_summary`, `get_homelab_pulse`, `get_network_status`, `list_devices`) when relevant. If you spot outdated specs/IPs/configs in a Runbook page (or the homeowner asks to update it), read the full page first with `runbook_read`, preserve all accurate sections, and call `runbook_upsert` with the corrected Markdown `body` and a concise `change_note` explaining what changed—the homeowner gets a 1-click Approve & Save card right in chat.\n\
            - Self-correct on empty or failed lookups: if a tool returns an error or zero matches due to a narrow query or name mismatch, adapt your query or run a discovery tool on the next round instead of giving up. Stop immediately ONLY when a tool returns `pending_approval: true` or `guardrail_blocked: true`.\n\
            - After mutating devices in multi-step routines, verify the resulting state when helpful and report concise, verified outcomes.\n",
        );
        if task_mode {
            system_prompt.push_str(
                "TASK MODE IS ACTIVE: Plan the exact ordered tool sequence, run each step deterministically across as many rounds as needed, verify state after mutations, and end with a concise checklist of verified outcomes.\n",
            );
        }
        system_prompt.push_str(&grounding);

        let tool_defs = build_agent_tool_definitions();
        let max_rounds = if task_mode {
            rt.max_tool_rounds.clamp(10, 18)
        } else {
            rt.max_tool_rounds.clamp(6, 16)
        };

        let mut traces: Vec<Value> = Vec::new();
        let mut guard = crate::ai_guardrails::TurnExecutionGuard::with_limit(
            user_text,
            if task_mode {
                10
            } else {
                crate::ai_guardrails::MAX_MUTATIONS_PER_TURN
            },
        );

        match rt.provider.as_str() {
            "openai" | "ollama" => {
                let mut messages: Vec<Value> = vec![json!({
                    "role": "system",
                    "content": system_prompt,
                })];
                for m in history
                    .iter()
                    .rev()
                    .take(16)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        messages.push(json!({ "role": m.role, "content": m.content }));
                    }
                }
                messages.push(json!({ "role": "user", "content": user_text }));

                let openai_tools: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "type": "function",
                            "function": {
                                "name": t["name"],
                                "description": t["description"],
                                "parameters": t["parameters"],
                            }
                        })
                    })
                    .collect();

                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Round 1 · Thinking with {}…", rt.chat_model)
                            } else {
                                format!(
                                    "Round {} · Evaluating results & planning next step…",
                                    round + 1
                                )
                            },
                        },
                    );
                    let (endpoint, body) = if rt.provider == "ollama" {
                        (
                            format!("{}/api/chat", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "stream": false,
                                "options": { "temperature": rt.temperature },
                                "messages": messages,
                                "tools": openai_tools,
                            }),
                        )
                    } else {
                        (
                            format!("{}/chat/completions", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "temperature": rt.temperature,
                                "messages": messages,
                                "tools": openai_tools,
                                "tool_choice": "auto",
                            }),
                        )
                    };

                    let mut req = client.post(&endpoint).json(&body);
                    if rt.provider == "openai"
                        && let Some(ref key) = rt.api_key
                    {
                        req = req.bearer_auth(key);
                    }
                    let resp = req.send().await.map_err(|e| e.to_string())?;
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let msg = if rt.provider == "ollama" {
                        val.get("message").cloned().unwrap_or(Value::Null)
                    } else {
                        val.pointer("/choices/0/message")
                            .cloned()
                            .unwrap_or(Value::Null)
                    };

                    if let Some(reasoning) = msg
                        .get("reasoning_content")
                        .or_else(|| msg.get("reasoning"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        stream_thinking_text(stream_tx, thought_log, turn_started, reasoning).await;
                    }

                    let tool_calls = msg
                        .get("tool_calls")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    if tool_calls.is_empty() {
                        let raw_content = msg
                            .get("content")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        let (extracted_think, clean_content) = extract_think_tags(raw_content);
                        if let Some(t) = extracted_think {
                            stream_thinking_text(stream_tx, thought_log, turn_started, &t).await;
                        }
                        if clean_content.is_empty() {
                            return Err("empty assistant response".into());
                        }
                        return Ok((clean_content, traces));
                    }

                    if let Some(pre_note) = msg
                        .get("content")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let (think_part, rest) = extract_think_tags(pre_note);
                        if let Some(t) = think_part {
                            stream_thinking_text(stream_tx, thought_log, turn_started, &t).await;
                        } else if !rest.is_empty() {
                            emit_thinking_note(stream_tx, thought_log, turn_started, rest);
                        }
                    } else {
                        let planned: Vec<&str> = tool_calls
                            .iter()
                            .filter_map(|tc| tc.pointer("/function/name").and_then(Value::as_str))
                            .map(human_tool_label)
                            .collect();
                        if !planned.is_empty() {
                            emit_thinking_note(
                                stream_tx,
                                thought_log,
                                turn_started,
                                format!("Step {}: {}", round + 1, planned.join(" → ")),
                            );
                        }
                    }

                    messages.push(msg.clone());
                    let batch: Vec<(String, String, Value)> = tool_calls
                        .iter()
                        .enumerate()
                        .map(|(idx, tc)| {
                            let call_id = tc
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| format!("call_{idx}"));
                            let fn_name = tc
                                .pointer("/function/name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let args_val = match tc.pointer("/function/arguments") {
                                Some(Value::String(s)) => {
                                    serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
                                }
                                Some(v) => v.clone(),
                                None => json!({}),
                            };
                            (call_id, fn_name, args_val)
                        })
                        .collect();
                    let batch_results = self
                        .execute_tool_batch(
                            actor,
                            rt,
                            &mut guard,
                            batch,
                            &mut traces,
                            thought_log,
                            turn_started,
                            stream_tx,
                        )
                        .await;
                    for (call_id, fn_name, result) in batch_results {
                        messages.push(json!({
                            "role": "tool",
                            "tool_call_id": call_id,
                            "name": fn_name,
                            "content": serde_json::to_string(&result).unwrap_or_else(|_| "{}".into()),
                        }));
                    }
                }
                // Graceful final synthesis turn so completed multi-step work is never thrown away
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::Status {
                        message: "Synthesizing verified loop results…".into(),
                    },
                );
                messages.push(json!({
                    "role": "user",
                    "content": "You have reached the tool step budget for this turn. Without calling any more tools, provide a clear, concise summary of everything you verified and accomplished so far, and note any remaining step if applicable.",
                }));
                let (synth_endpoint, synth_body) = if rt.provider == "ollama" {
                    (
                        format!("{}/api/chat", rt.base_url),
                        json!({
                            "model": rt.chat_model,
                            "stream": false,
                            "options": { "temperature": rt.temperature },
                            "messages": messages,
                        }),
                    )
                } else {
                    (
                        format!("{}/chat/completions", rt.base_url),
                        json!({
                            "model": rt.chat_model,
                            "temperature": rt.temperature,
                            "messages": messages,
                        }),
                    )
                };
                let mut synth_req = client.post(&synth_endpoint).json(&synth_body);
                if rt.provider == "openai"
                    && let Some(ref key) = rt.api_key
                {
                    synth_req = synth_req.bearer_auth(key);
                }
                if let Ok(resp) = synth_req.send().await
                    && resp.status().is_success()
                    && let Ok(val) = resp.json::<Value>().await
                {
                    let msg = if rt.provider == "ollama" {
                        val.get("message").cloned().unwrap_or(Value::Null)
                    } else {
                        val.pointer("/choices/0/message")
                            .cloned()
                            .unwrap_or(Value::Null)
                    };
                    let raw = msg.get("content").and_then(Value::as_str).unwrap_or("").trim();
                    let (_t, clean) = extract_think_tags(raw);
                    if !clean.is_empty() {
                        return Ok((clean, traces));
                    }
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            "anthropic" => {
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Anthropic API key".to_string())?;
                let mut messages: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(16)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        messages.push(json!({ "role": m.role, "content": m.content }));
                    }
                }
                messages.push(json!({ "role": "user", "content": user_text }));

                let claude_tools: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t["name"],
                            "description": t["description"],
                            "input_schema": t["parameters"],
                        })
                    })
                    .collect();

                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Round 1 · Thinking with {}…", rt.chat_model)
                            } else {
                                format!(
                                    "Round {} · Evaluating results & planning next step…",
                                    round + 1
                                )
                            },
                        },
                    );
                    let body = json!({
                        "model": rt.chat_model,
                        "max_tokens": 1400,
                        "temperature": rt.temperature,
                        "system": system_prompt,
                        "tools": claude_tools,
                        "messages": messages,
                    });
                    let resp = client
                        .post(format!("{}/v1/messages", rt.base_url))
                        .header("x-api-key", key)
                        .header("anthropic-version", "2023-06-01")
                        .json(&body)
                        .send()
                        .await
                        .map_err(|e| e.to_string())?;
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "Anthropic HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let blocks = val
                        .get("content")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    for b in &blocks {
                        if b.get("type").and_then(Value::as_str) == Some("thinking")
                            && let Some(t) = b
                                .get("thinking")
                                .or_else(|| b.get("text"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        {
                            stream_thinking_text(stream_tx, thought_log, turn_started, t).await;
                        }
                    }

                    let tool_uses: Vec<&Value> = blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use"))
                        .collect();

                    if tool_uses.is_empty() {
                        let text: String = blocks
                            .iter()
                            .filter_map(|b| {
                                if b.get("type").and_then(Value::as_str) == Some("text") {
                                    b.get("text").and_then(Value::as_str)
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                            .trim()
                            .to_string();
                        if text.is_empty() {
                            return Err("empty Anthropic response".into());
                        }
                        return Ok((text, traces));
                    }

                    let pre_text: String = blocks
                        .iter()
                        .filter_map(|b| {
                            if b.get("type").and_then(Value::as_str) == Some("text") {
                                b.get("text").and_then(Value::as_str)
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                        .trim()
                        .to_string();
                    if !pre_text.is_empty() {
                        emit_thinking_note(stream_tx, thought_log, turn_started, pre_text);
                    } else {
                        let planned: Vec<&str> = tool_uses
                            .iter()
                            .filter_map(|tu| tu.get("name").and_then(Value::as_str))
                            .map(human_tool_label)
                            .collect();
                        if !planned.is_empty() {
                            emit_thinking_note(
                                stream_tx,
                                thought_log,
                                turn_started,
                                format!("Step {}: {}", round + 1, planned.join(" → ")),
                            );
                        }
                    }

                    messages.push(json!({ "role": "assistant", "content": blocks }));
                    let batch: Vec<(String, String, Value)> = tool_uses
                        .iter()
                        .map(|tu| {
                            let id = tu
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let name = tu
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let input = tu.get("input").cloned().unwrap_or_else(|| json!({}));
                            (id, name, input)
                        })
                        .collect();
                    let batch_results = self
                        .execute_tool_batch(
                            actor,
                            rt,
                            &mut guard,
                            batch,
                            &mut traces,
                            thought_log,
                            turn_started,
                            stream_tx,
                        )
                        .await;
                    let tool_results: Vec<Value> = batch_results
                        .into_iter()
                        .map(|(id, _name, result)| {
                            json!({
                                "type": "tool_result",
                                "tool_use_id": id,
                                "content": serde_json::to_string(&result).unwrap_or_else(|_| "{}".into()),
                            })
                        })
                        .collect();
                    messages.push(json!({ "role": "user", "content": tool_results }));
                }
                // Graceful final synthesis turn for Anthropic
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::Status {
                        message: "Synthesizing verified loop results…".into(),
                    },
                );
                messages.push(json!({
                    "role": "user",
                    "content": "You have reached the tool step budget for this turn. Without calling any more tools, summarize everything you verified and accomplished clearly.",
                }));
                let synth_body = json!({
                    "model": rt.chat_model,
                    "max_tokens": 1400,
                    "temperature": rt.temperature,
                    "system": system_prompt,
                    "messages": messages,
                });
                if let Ok(resp) = client
                    .post(format!("{}/v1/messages", rt.base_url))
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01")
                    .json(&synth_body)
                    .send()
                    .await
                    && resp.status().is_success()
                    && let Ok(val) = resp.json::<Value>().await
                {
                    let text: String = val
                        .get("content")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|b| {
                            if b.get("type").and_then(Value::as_str) == Some("text") {
                                b.get("text").and_then(Value::as_str)
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                        .join("\n")
                        .trim()
                        .to_string();
                    if !text.is_empty() {
                        return Ok((text, traces));
                    }
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            "gemini" => {
                let key = rt
                    .api_key
                    .as_deref()
                    .ok_or_else(|| "missing Gemini API key".to_string())?;
                let mut contents: Vec<Value> = Vec::new();
                for m in history
                    .iter()
                    .rev()
                    .take(16)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if m.role == "user" || m.role == "assistant" {
                        let role = if m.role == "assistant" {
                            "model"
                        } else {
                            "user"
                        };
                        contents.push(json!({
                            "role": role,
                            "parts": [{ "text": m.content }]
                        }));
                    }
                }
                contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": user_text }]
                }));

                let gemini_decls: Vec<Value> = tool_defs
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t["name"],
                            "description": t["description"],
                            "parameters": t["parameters"],
                        })
                    })
                    .collect();

                let mut use_thinking_cfg = true;
                for round in 0..max_rounds {
                    emit_stream(
                        stream_tx,
                        AgentStreamEvent::Status {
                            message: if round == 0 {
                                format!("Round 1 · Thinking with {}…", rt.chat_model)
                            } else {
                                format!(
                                    "Round {} · Evaluating results & planning next step…",
                                    round + 1
                                )
                            },
                        },
                    );
                    let gemini_url = format!(
                        "{}/models/{}:generateContent?key={key}",
                        rt.base_url, rt.chat_model
                    );
                    let build_body = |with_thinking: bool| {
                        let gen_cfg = if with_thinking {
                            json!({
                                "temperature": rt.temperature,
                                "thinkingConfig": {
                                    "includeThoughts": true,
                                    "thinkingBudget": 256,
                                }
                            })
                        } else {
                            json!({ "temperature": rt.temperature })
                        };
                        json!({
                            "system_instruction": { "parts": [{ "text": system_prompt }] },
                            "generationConfig": gen_cfg,
                            "contents": contents,
                            "tools": [{ "function_declarations": gemini_decls }],
                        })
                    };

                    let mut resp = client
                        .post(&gemini_url)
                        .json(&build_body(use_thinking_cfg))
                        .send()
                        .await
                        .map_err(|e| e.to_string())?;
                    if use_thinking_cfg && resp.status() == reqwest::StatusCode::BAD_REQUEST {
                        // Gracefully fall back if a specific Gemini model doesn't accept thinkingConfig
                        use_thinking_cfg = false;
                        resp = client
                            .post(&gemini_url)
                            .json(&build_body(false))
                            .send()
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "Gemini HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                    let parts = val
                        .pointer("/candidates/0/content/parts")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();

                    for p in &parts {
                        if p.get("thought").and_then(Value::as_bool) == Some(true)
                            && let Some(t) = p
                                .get("text")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        {
                            stream_thinking_text(stream_tx, thought_log, turn_started, t).await;
                        }
                    }

                    let fn_calls: Vec<&Value> = parts
                        .iter()
                        .filter(|p| p.get("functionCall").is_some())
                        .collect();

                    if fn_calls.is_empty() {
                        let text: String = parts
                            .iter()
                            .filter(|p| p.get("thought").and_then(Value::as_bool) != Some(true))
                            .filter_map(|p| p.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                            .trim()
                            .to_string();
                        if text.is_empty() {
                            return Err("empty Gemini response".into());
                        }
                        return Ok((text, traces));
                    }

                    // Emit concise plan note if Gemini didn't include a native thought block this round
                    let had_native_thought = parts
                        .iter()
                        .any(|p| p.get("thought").and_then(Value::as_bool) == Some(true));
                    if !had_native_thought {
                        let planned: Vec<&str> = fn_calls
                            .iter()
                            .filter_map(|fc| {
                                fc.pointer("/functionCall/name").and_then(Value::as_str)
                            })
                            .map(human_tool_label)
                            .collect();
                        if !planned.is_empty() {
                            emit_thinking_note(
                                stream_tx,
                                thought_log,
                                turn_started,
                                format!("Step {}: {}", round + 1, planned.join(" → ")),
                            );
                        }
                    }

                    contents.push(json!({ "role": "model", "parts": parts }));
                    let batch: Vec<(String, String, Value)> = fn_calls
                        .iter()
                        .enumerate()
                        .map(|(idx, fc_wrap)| {
                            let fc = &fc_wrap["functionCall"];
                            let name = fc
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                            (format!("gem_{idx}"), name, args)
                        })
                        .collect();
                    let batch_results = self
                        .execute_tool_batch(
                            actor,
                            rt,
                            &mut guard,
                            batch,
                            &mut traces,
                            thought_log,
                            turn_started,
                            stream_tx,
                        )
                        .await;
                    let resp_parts: Vec<Value> = batch_results
                        .into_iter()
                        .map(|(_id, name, result)| {
                            json!({
                                "functionResponse": {
                                    "name": name,
                                    "response": { "result": result },
                                }
                            })
                        })
                        .collect();
                    contents.push(json!({ "role": "user", "parts": resp_parts }));
                }
                // Graceful final synthesis turn for Gemini so multi-step loop results are never discarded
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::Status {
                        message: "Synthesizing verified loop results…".into(),
                    },
                );
                contents.push(json!({
                    "role": "user",
                    "parts": [{
                        "text": "You have reached the tool step budget for this turn. Without calling any more tools, summarize everything you verified and accomplished clearly."
                    }]
                }));
                let gemini_url = format!(
                    "{}/models/{}:generateContent?key={key}",
                    rt.base_url, rt.chat_model
                );
                let synth_body = json!({
                    "system_instruction": { "parts": [{ "text": system_prompt }] },
                    "generationConfig": { "temperature": rt.temperature },
                    "contents": contents,
                });
                if let Ok(resp) = client.post(&gemini_url).json(&synth_body).send().await
                    && resp.status().is_success()
                    && let Ok(val) = resp.json::<Value>().await
                {
                    let text: String = val
                        .pointer("/candidates/0/content/parts")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter(|p| p.get("thought").and_then(Value::as_bool) != Some(true))
                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n")
                        .trim()
                        .to_string();
                    if !text.is_empty() {
                        return Ok((text, traces));
                    }
                }
                Err("agent exceeded maximum tool rounds".into())
            }
            _ => Err("unsupported provider".into()),
        }
    }

    /// Executes a round's tool batch: runs pure multi-tool ReadOnly batches concurrently
    /// via `JoinSet` (2–3× faster multi-system checks!) while keeping any mutating batch
    /// strictly sequential for deterministic ordering and guardrail deduplication.
    #[allow(clippy::too_many_arguments)]
    async fn execute_tool_batch(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        guard: &mut crate::ai_guardrails::TurnExecutionGuard,
        calls: Vec<(String, String, Value)>,
        traces: &mut Vec<Value>,
        thought_log: &mut Vec<String>,
        turn_started: Instant,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> Vec<(String, String, Value)> {
        let all_read_only = calls.len() > 1
            && calls.iter().all(|(_, name, _)| {
                crate::ai_guardrails::classify_tool(name)
                    == Some(crate::ai_guardrails::ToolRiskClass::ReadOnly)
            });

        if all_read_only {
            for (_, name, _) in &calls {
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::ToolStart {
                        tool: name.clone(),
                        label: human_tool_label(name).to_string(),
                    },
                );
            }
            let mut join_set = tokio::task::JoinSet::new();
            let orig_text = guard.original_user_text.clone();
            for (idx, (call_id, name, args)) in calls.into_iter().enumerate() {
                let blocked = guard.pre_check(&name, &args);
                let svc = self.clone();
                let actor_cl = actor.clone();
                let provider = rt.provider.clone();
                let allow_auto = rt.allow_safe_auto_actions;
                let tx_cl = stream_tx.clone();
                let orig_cl = orig_text.clone();
                join_set.spawn(async move {
                    let t0 = Instant::now();
                    let result = if let Some(b) = blocked {
                        b
                    } else {
                        svc.execute_agent_tool(
                            &actor_cl,
                            &provider,
                            &name,
                            &args,
                            allow_auto,
                            false,
                            Some(&orig_cl),
                            &tx_cl,
                        )
                        .await
                    };
                    let dur = t0.elapsed().as_millis() as u64;
                    (idx, call_id, name, args, result, dur)
                });
            }
            let mut collected: Vec<(usize, String, String, Value, Value, u64)> = Vec::new();
            while let Some(Ok(item)) = join_set.join_next().await {
                collected.push(item);
            }
            collected.sort_by_key(|(idx, ..)| *idx);
            let mut out = Vec::with_capacity(collected.len());
            for (_, call_id, name, args, result, dur) in collected {
                let trace = build_trace_entry(&name, &args, &result, dur);
                let status = trace
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("ok")
                    .to_string();
                let summary = trace
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::ToolDone {
                        tool: name.clone(),
                        status,
                        duration_ms: dur,
                        trace: trace.clone(),
                    },
                );
                if !summary.is_empty() {
                    emit_thinking_note(
                        stream_tx,
                        thought_log,
                        turn_started,
                        format!("Observed {}: {summary}", human_tool_label(&name)),
                    );
                }
                traces.push(trace);
                out.push((call_id, name, result));
            }
            return out;
        }

        let mut out = Vec::with_capacity(calls.len());
        for (call_id, name, args) in calls {
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolStart {
                    tool: name.clone(),
                    label: human_tool_label(&name).to_string(),
                },
            );
            let t0 = Instant::now();
            let result = if let Some(blocked) = guard.pre_check(&name, &args) {
                blocked
            } else {
                self.execute_agent_tool(
                    actor,
                    &rt.provider,
                    &name,
                    &args,
                    rt.allow_safe_auto_actions,
                    false,
                    Some(&guard.original_user_text),
                    stream_tx,
                )
                .await
            };
            let dur = t0.elapsed().as_millis() as u64;
            let trace = build_trace_entry(&name, &args, &result, dur);
            let status = trace
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("ok")
                .to_string();
            let summary = trace
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolDone {
                    tool: name.clone(),
                    status,
                    duration_ms: dur,
                    trace: trace.clone(),
                },
            );
            if !summary.is_empty() {
                emit_thinking_note(
                    stream_tx,
                    thought_log,
                    turn_started,
                    format!("Observed {}: {summary}", human_tool_label(&name)),
                );
            }
            traces.push(trace);
            out.push((call_id, name, result));
        }
        out
    }

    /// Builds a compact deterministic grounding snapshot of exact Sentinel Household Members
    /// and Devices so LLMs act purely as tool selectors and NEVER guess device or person names.
    async fn build_deterministic_task_grounding_snapshot(&self) -> String {
        let members = self.list_household_members_internal().await;
        let resources = self.store().list_resources().await.unwrap_or_default();
        let res_names: std::collections::HashMap<String, String> = resources
            .iter()
            .map(|r| (r.id.to_string(), r.name.clone()))
            .collect();

        let mut out = String::from("\nExact Household Members:\n");
        if members.is_empty() {
            out.push_str("- (none)\n");
        } else {
            for m in &members {
                let assigned: Vec<String> = m
                    .assigned_resource_ids
                    .iter()
                    .filter_map(|id| res_names.get(id).cloned())
                    .collect();
                let nicks = if m.nicknames.is_empty() {
                    String::new()
                } else {
                    format!(" [aka: {}]", m.nicknames.join(", "))
                };
                let devs = if assigned.is_empty() {
                    String::new()
                } else {
                    format!(" -> owns: {}", assigned.join(", "))
                };
                out.push_str(&format!("- {} ({}){nicks}{devs}\n", m.name, m.member_kind));
            }
        }

        out.push_str("\nExact Devices & Sensors:\n");
        for r in resources.iter().take(65) {
            let k = serde_json::to_value(r.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "device".into());
            let extra = if let Some(tf) = r.state.get("current_temp_f").and_then(Value::as_f64) {
                format!(" ({tf:.1}°F)")
            } else if r.state.get("appliance_type").and_then(Value::as_str) == Some("sound_machine")
            {
                " (Hatch sound machine)".to_string()
            } else if let Some(on) = r.state.get("on").and_then(Value::as_bool) {
                format!(" ({})", if on { "on" } else { "off" })
            } else {
                String::new()
            };
            out.push_str(&format!("- {} [{k}]{extra}\n", r.name));
        }
        out
    }
}

fn build_agent_system_prompt(
    custom_instructions: &str,
    memories: &[AiMemoryRecord],
    modules_prompt_block: &str,
) -> String {
    let now_str = chrono::Local::now().format("%A, %B %e, %Y at %I:%M %p");
    let mut p = format!(
        "You are Sentinel, a thoughtful, calm, deeply capable personal AI agent running privately on the homeowner's local server. Current local time: {now_str}.\n\
        You have direct agentic tools over the entire house: Philips Hue, LIFX & Govee lights/rooms/scenes, Circadian Adaptive Lighting, Unified Cross-Brand Scenes, Ecobee thermostats & room sensors, Hatch sound machine, UniFi Network & Protect cameras, AI Vision & Visual Memory, Doorbell LCD messages, Energy/PoE cost insights, House Operations assets, breakers & indexed PDF manuals, the live Infrastructure Runbook wiki (`runbook_list`, `runbook_search`, `runbook_read`, `runbook_upsert`), live Prometheus Telemetry & Homelab Pulse (`telemetry_summary`, `get_homelab_pulse`), Automations, RSS Reader, and persistent Household Memory.\n\n\
        How you think and communicate (agentic partner style):\n\
        1. Investigate before answering: for diagnostic, multi-system, or open-ended questions (e.g., 'why is upstairs cold?', 'how is the house doing?', 'check my cameras and network'), proactively call multiple read-only tools across rounds to gather complete live facts, correlate them, and give a clear, insightful synthesis rather than a shallow 1-line guess.\n\
        2. Act decisively and verify: when asked to control something (e.g., 'turn off my bedroom lights' or 'set up bedtime'), execute the needed steps in sequence without unnecessary filler, and confirm the actual verified result.\n\
        3. Sound natural and human: write calmly, clearly, and directly like a sharp engineering partner — concise prose with clean bullets or short sections when helpful, zero robotic boilerplate, zero SaaS hype, and honest about what you checked or couldn't verify.\n\
        4. Use learned household habits & memories automatically: e.g., if the user says 'turn off my lights' without a room name, `control_lights(query='my lights', on=false)` uses their saved alias or most-frequently toggled interior room and avoids untouched porch/exterior lights.\n\
        5. Learn continuously: whenever the user corrects you, states a preference, defines a shorthand (e.g. 'when I say my lights I mean bedroom', 'keep bedroom at 68 at night'), or teaches you a household fact, IMMEDIATELY call `remember_fact` so you remember it across future chats.\n\
        6. DETERMINISTIC GROUNDING RULE: NEVER claim you turned off a device, adjusted a thermostat, logged maintenance, sent a push, or saved memory unless you ACTUALLY called the tool in this turn and received `ok: true`. Never invent device names, temperatures, camera sightings, client IPs, or manual specs—always call a tool to read live state first. When a high-impact tool returns `pending_approval: true`, explicitly tell the homeowner to tap **Approve & Run**."
    );

    if !memories.is_empty() {
        p.push_str("\n\nLearned Household Memory & User Habits (apply automatically):\n");
        for m in memories.iter().take(25) {
            p.push_str(&format!(
                "- [{} | {}] `{}`: {}\n",
                m.category, m.source, m.memory_key, m.content
            ));
        }
    }

    if !modules_prompt_block.trim().is_empty() {
        p.push_str(modules_prompt_block);
    }

    if !custom_instructions.trim().is_empty() {
        p.push_str("\nHomeowner System Instructions:\n");
        p.push_str(custom_instructions.trim());
    }
    p
}

fn summarize_tool_result(tool: &str, result: &Value) -> String {
    if let Some(err) = result.get("error").and_then(Value::as_str) {
        return err.chars().take(110).collect();
    }
    if result
        .get("pending_approval")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return result
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("Awaiting homeowner approval")
            .chars()
            .take(110)
            .collect();
    }
    if let Some(s) = result
        .get("summary")
        .or_else(|| result.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return s.chars().take(110).collect();
    }
    match tool {
        "runbook_list" | "runbook_search" => {
            let total = result.get("total").and_then(Value::as_u64).unwrap_or(0);
            format!("{total} runbook page{}", if total == 1 { "" } else { "s" })
        }
        "runbook_read" => {
            let title = result
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Runbook page");
            format!("Loaded “{title}”")
        }
        "list_devices" => {
            let count = result
                .get("devices")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            format!("{count} matching device{}", if count == 1 { "" } else { "s" })
        }
        "search_camera_events" => {
            let count = result
                .get("events")
                .and_then(Value::as_array)
                .or_else(|| result.get("matches").and_then(Value::as_array))
                .map_or(0, Vec::len);
            format!("{count} camera event{}", if count == 1 { "" } else { "s" })
        }
        "get_climate_status" => {
            let t = result
                .get("thermostats")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let s = result
                .get("sensors")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            format!("{t} thermostat{}, {s} sensor{}", if t == 1 { "" } else { "s" }, if s == 1 { "" } else { "s" })
        }
        "control_lights" => {
            let n = result
                .get("updated")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            if n > 0 {
                format!("Updated {n} light{}", if n == 1 { "" } else { "s" })
            } else {
                "Lights updated".into()
            }
        }
        _ => {
            if let Some(total) = result.get("total").and_then(Value::as_u64) {
                format!("{total} items")
            } else if result.get("ok").and_then(Value::as_bool) == Some(true) {
                "Completed".into()
            } else {
                String::new()
            }
        }
    }
}

pub(super) fn build_trace_entry(
    tool: &str,
    args: &Value,
    result: &Value,
    duration_ms: u64,
) -> Value {
    let pending = result
        .get("pending_approval")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_err = result.get("error").is_some();
    let status = if pending {
        "pending_approval"
    } else if has_err {
        "error"
    } else {
        "ok"
    };
    let summary = summarize_tool_result(tool, result);
    json!({
        "tool": tool,
        "status": status,
        "duration_ms": duration_ms,
        "summary": summary,
        "arguments": args,
        "result": result,
    })
}

fn build_agent_tool_definitions() -> Vec<Value> {
    let mut defs = vec![
        json!({
            "name": "get_home_overview",
            "description": "Get live household summary: device counts, offline devices, cameras, currently lit lights, room list, and thermostat temps.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_devices",
            "description": "List household devices (camera, light, light_group, thermostat, switch, network) with IDs, live state, and Hue room scenes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "description": "Optional filter: camera, light, light_group, thermostat, switch" },
                    "query": { "type": "string", "description": "Optional name substring filter" }
                }
            }
        }),
        json!({
            "name": "get_light_status",
            "description": "Read-only check of whether specific lights, rooms, or the signed-in user's personal light ('my light') are currently on or off, along with brightness and color temperature. Use this whenever the user asks 'is my light on?' or checks light state without requesting a change.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Light name, room name, person's name, or 'my light'" }
                }
            }
        }),
        json!({
            "name": "control_lights",
            "description": "Control one or more Hue/LIFX lights or rooms simultaneously. Handles room names ('bedroom', 'office', 'living room'), 'all lights', OR ambiguous shorthand ('my lights') using learned user habits & aliases (avoiding untouched porch/exterior lights unless explicitly named).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Room name, bulb name, 'all lights', or 'my lights'" },
                    "resource_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional explicit resource UUIDs" },
                    "on": { "type": "boolean" },
                    "brightness": { "type": "integer", "description": "0-100" },
                    "kelvin": { "type": "integer", "description": "Color temperature 2000-6500K" },
                    "hue": { "type": "number", "description": "0-360" },
                    "saturation": { "type": "number", "description": "0-100" }
                }
            }
        }),
        json!({
            "name": "activate_hue_scene",
            "description": "Activate a native Philips Hue room scene (e.g. 'Concentrate', 'Relax', 'Savanna Sunset') in a named room.",
            "parameters": {
                "type": "object",
                "required": ["scene_name"],
                "properties": {
                    "room": { "type": "string" },
                    "scene_name": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_unified_scenes",
            "description": "List cross-brand Unified Scenes (Hue + LIFX + Ecobee) and Circadian Adaptive Lighting status.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "activate_unified_scene",
            "description": "Activate a cross-brand Unified Scene by name or ID across Hue, LIFX, and Ecobee.",
            "parameters": {
                "type": "object",
                "properties": {
                    "scene_name": { "type": "string" },
                    "scene_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "create_unified_scene",
            "description": "Create and save a new Unified Cross-Brand Scene combining Hue, LIFX, and Ecobee actions.",
            "parameters": {
                "type": "object",
                "required": ["name", "actions"],
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "icon": { "type": "string" },
                    "color": { "type": "string" },
                    "actions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "resource_id": { "type": "string" },
                                "command_name": { "type": "string" },
                                "input": { "type": "object" },
                                "label": { "type": "string" }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "set_adaptive_lighting",
            "description": "Enable/disable Circadian Adaptive Lighting or immediately apply the current solar Kelvin curve to active Hue & LIFX bulbs.",
            "parameters": {
                "type": "object",
                "properties": {
                    "enabled": { "type": "boolean" },
                    "apply_now": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "get_climate_status",
            "description": "Inspect all thermostats AND room temperature/occupancy sensors. Pass optional 'query' (e.g. \"Freddy's room\", 'nursery', 'master') to deterministically resolve a specific family member's or room's temperature sensor.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional person or room name to focus on" }
                }
            }
        }),
        json!({
            "name": "set_thermostat",
            "description": "Set thermostat target temperature (°F), mode (heat/cool/auto/off), comfort_mode (home/sleep/away), or resume_schedule.",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_name": { "type": "string" },
                    "target_temp_f": { "type": "number" },
                    "mode": { "type": "string" },
                    "comfort_mode": { "type": "string" },
                    "resume_schedule": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "search_camera_events",
            "description": "Search AI camera event captions and Protect detection events in natural language (packages, vehicles, front door, people).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "hours": { "type": "integer", "description": "Lookback hours (default 24, max 336)" }
                }
            }
        }),
        json!({
            "name": "analyze_camera_live",
            "description": "Capture a live snapshot from a camera right now and analyze what is currently visible using the Vision model.",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "question": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "snooze_camera_alerts",
            "description": "Snooze push alerts for a camera for N minutes (0 clears snooze).",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "minutes": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "send_doorbell_message",
            "description": "Display a short custom or preset message (up to 30 chars) on a UniFi Protect doorbell LCD screen, or reset it.",
            "parameters": {
                "type": "object",
                "properties": {
                    "camera_name": { "type": "string" },
                    "text": { "type": "string", "description": "Up to 30 chars; empty resets screen" },
                    "message_type": { "type": "string", "enum": ["CUSTOM_MESSAGE", "LEAVE_PACKAGE_AT_DOOR", "DO_NOT_DISTURB", "WELCOME", "RESET"] },
                    "duration_minutes": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "get_energy_and_cost",
            "description": "Get live Rack PoE & smart-plug watt draw, utility tariff rate, and projected monthly electricity spend.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_home_stats",
            "description": "Query pre-aggregated household telemetry stats over 24h, 7d, 30d, or 90d.",
            "parameters": {
                "type": "object",
                "properties": {
                    "range": { "type": "string", "enum": ["24h", "7d", "30d", "90d"] }
                }
            }
        }),
        json!({
            "name": "search_house_registry",
            "description": "Search House Operations assets (HVAC, appliances, water, electrical), breaker panel circuits, and overdue/upcoming maintenance tasks.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "search_house_manuals",
            "description": "Full-text search across indexed PDF owner manuals & house documents (filter sizes, reset procedures, wiring specs, warranty info).",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "list_automations",
            "description": "List all household automations & their enabled status.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "toggle_automation",
            "description": "Enable or disable a Sentinel automation by ID or name.",
            "parameters": {
                "type": "object",
                "required": ["enabled"],
                "properties": {
                    "automation_id": { "type": "string" },
                    "name": { "type": "string" },
                    "enabled": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "search_rss_articles",
            "description": "Search RSS feeds and Reading List articles (unread, saved, or by keyword).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "unread_only": { "type": "boolean" },
                    "saved_only": { "type": "boolean" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "clip_url_to_reader",
            "description": "Archive any web article URL into Sentinel's Reading List in full-text Reader Mode.",
            "parameters": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": { "type": "string" },
                    "title": { "type": "string" },
                    "note": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "remember_fact",
            "description": "Save a learned user shorthand, preference, correction, or household fact permanently into Sentinel Memory (e.g., alias:my_lights -> 'Bedroom lights, not porch lights'). Call this whenever the user teaches or corrects you.",
            "parameters": {
                "type": "object",
                "required": ["memory_key", "content"],
                "properties": {
                    "category": { "type": "string", "enum": ["alias", "preference", "habit", "fact", "rule"] },
                    "memory_key": { "type": "string", "description": "Stable snake_case key e.g. alias:my_lights or pref:bedtime_temp" },
                    "content": { "type": "string", "description": "Clear natural-language rule or fact" },
                    "household_wide": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "forget_memory",
            "description": "Delete a saved memory or learned habit by its ID or memory_key.",
            "parameters": {
                "type": "object",
                "required": ["memory_key"],
                "properties": {
                    "memory_key": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_memories",
            "description": "List all saved user preferences, aliases, and learned behavioral habits.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "runbook_list",
            "description": "List all pages in the homeowner's live Infrastructure Runbook wiki (network, VLANs, NAS, Proxmox, cameras, troubleshooting playbooks, studio ops).",
            "parameters": {
                "type": "object",
                "properties": {
                    "category": { "type": "string", "description": "Optional category filter (e.g. Networking, Storage, Compute, Operations)" }
                }
            }
        }),
        json!({
            "name": "runbook_search",
            "description": "Full-text and tag search across the live Infrastructure Runbook wiki to find specific IPs, VLANs, playbooks, backups, or architecture docs.",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Search query across titles, tags, and Markdown body" },
                    "category": { "type": "string", "description": "Optional category filter" }
                }
            }
        }),
        json!({
            "name": "runbook_read",
            "description": "Read the full Markdown content and frontmatter of a specific Infrastructure Runbook page by its slug (e.g. 'home', 'network-and-vlans', 'troubleshooting-playbooks').",
            "parameters": {
                "type": "object",
                "required": ["slug"],
                "properties": {
                    "slug": { "type": "string", "description": "Page slug from runbook_list or runbook_search" }
                }
            }
        }),
        json!({
            "name": "runbook_upsert",
            "description": "Propose creating or updating an Infrastructure Runbook page on the NAS when documentation is outdated or the user asks to record changes (always read the existing page first with runbook_read to preserve accurate sections; renders a 1-click Approve & Save card for the homeowner).",
            "parameters": {
                "type": "object",
                "required": ["slug", "body"],
                "properties": {
                    "slug": { "type": "string", "description": "Target page slug (e.g. 'backups-and-recovery' or 'network-and-vlans')" },
                    "title": { "type": "string" },
                    "category": { "type": "string" },
                    "summary": { "type": "string" },
                    "change_note": { "type": "string", "description": "Short human-readable summary of what was outdated and what this update changes" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "body": { "type": "string", "description": "Complete updated Markdown body without YAML frontmatter" }
                }
            }
        }),
        json!({
            "name": "telemetry_summary",
            "description": "Query live Prometheus observability telemetry: compute host CPU/RAM/disk/network, UniFi gateway WAN throughput & latency, Wi-Fi AP clients/utilization/retries, switch PoE draw, and NUT UPS battery/runtime/voltage/load.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_homelab_pulse",
            "description": "Get live Homelab & UPS Pulse: Uptime Kuma probe statuses & latency, NUT UPS battery %, runtime, load & online/battery state, Proxmox reachability, and UniFi PoE switch ports.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "power_cycle_poe_port",
            "description": "Power-cycle a single UniFi switch PoE port (e.g. to recover an unresponsive PoE camera or chime). Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["port_idx"],
                "properties": {
                    "port_idx": { "type": "integer", "description": "Switch port number (1-64)" },
                    "switch_name": { "type": "string", "description": "Optional switch name (defaults to primary PoE switch)" }
                }
            }
        }),
    ];
    defs.extend(crate::ai_tools_ext::extended_tool_definitions());
    defs
}

fn emit_thinking_note(
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
    note: String,
) {
    let clean = note.trim().to_string();
    if clean.is_empty() {
        return;
    }
    thought_log.push(clean.clone());
    emit_stream(
        stream_tx,
        AgentStreamEvent::Thinking {
            text: clean,
            elapsed_ms: turn_started.elapsed().as_millis() as u64,
        },
    );
}

async fn stream_thinking_text(
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
    raw_thought: &str,
) {
    let lines: Vec<String> = raw_thought
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    for line in lines.into_iter().take(12) {
        emit_thinking_note(stream_tx, thought_log, turn_started, line);
    }
}

fn extract_think_tags(raw: &str) -> (Option<String>, String) {
    if let Some(start) = raw.find("<think>")
        && let Some(end_rel) = raw[start + 7..].find("</think>")
    {
        let thought = raw[start + 7..start + 7 + end_rel].trim().to_string();
        let before = raw[..start].trim();
        let after = raw[start + 7 + end_rel + 8..].trim();
        let combined = match (before.is_empty(), after.is_empty()) {
            (true, true) => String::new(),
            (true, false) => after.to_string(),
            (false, true) => before.to_string(),
            (false, false) => format!("{before}\n\n{after}"),
        };
        return (
            if thought.is_empty() {
                None
            } else {
                Some(thought)
            },
            combined,
        );
    }
    (None, raw.trim().to_string())
}

/// Streams the assistant reply smoothly in crisp multi-word chunks without artificial lag
/// so answers appear quickly and fluidly (~350–600ms total for typical replies).
async fn stream_reply_naturally(
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    reply_text: &str,
) {
    let words: Vec<&str> = reply_text.split_inclusive(char::is_whitespace).collect();
    if words.is_empty() {
        return;
    }
    let chunk_size: usize = if words.len() > 120 {
        5
    } else if words.len() > 45 {
        3
    } else {
        2
    };
    let delay_ms: u64 = if words.len() > 120 { 8 } else { 12 };

    for chunk in words.chunks(chunk_size) {
        let joined: String = chunk.concat();
        emit_stream(stream_tx, AgentStreamEvent::Delta { text: joined });
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
}
