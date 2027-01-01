use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{Value, json};
use tokio::sync::mpsc;

use sentinel_core::{ActorContext, AppContextPayload, DomainError, DomainResult, PermissionScope};
use sentinel_storage::{AiChatMessageRecord, AiMemoryRecord};

use crate::AppService;
use crate::ai_memory::{AgentStreamEvent, MemoryBankCitation};

use super::types::{AgentChatTurnResponse, EffectiveModelRuntime, ExecuteAgentActionRequest};
use super::{ai_http_client, emit_stream, human_tool_label};

impl AppService {
    // ── Agentic Home Chat Loop (Sync + Live SSE Streaming) ───────────────────

    #[allow(clippy::too_many_arguments)]
    pub async fn run_agent_chat_turn(
        &self,
        actor: &ActorContext,
        session_id: &str,
        user_text: &str,
        profile_id: Option<&str>,
        pinned_modules: &[String],
        task_mode: bool,
        attachment_ids: &[String],
        app_context: Option<&AppContextPayload>,
    ) -> DomainResult<AgentChatTurnResponse> {
        Box::pin(self.run_agent_chat_turn_internal(
            actor,
            session_id,
            user_text,
            profile_id,
            pinned_modules,
            task_mode,
            attachment_ids,
            app_context,
            None,
        ))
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
        attachment_ids: &[String],
        app_context: Option<&AppContextPayload>,
        stream_tx: mpsc::UnboundedSender<AgentStreamEvent>,
    ) {
        match Box::pin(self.run_agent_chat_turn_internal(
            actor,
            session_id,
            user_text,
            profile_id,
            pinned_modules,
            task_mode,
            attachment_ids,
            app_context,
            Some(stream_tx.clone()),
        ))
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
        attachment_ids: &[String],
        app_context: Option<&AppContextPayload>,
        stream_tx: Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> DomainResult<AgentChatTurnResponse> {
        let attachments = if attachment_ids.is_empty() {
            Vec::new()
        } else {
            self.resolve_chat_attachments(actor, attachment_ids).await
        };
        let raw_trimmed = user_text.trim();
        if raw_trimmed.is_empty() && attachments.is_empty() {
            return Err(DomainError::Validation("message cannot be empty".into()));
        }
        let fallback_caption = if raw_trimmed.is_empty() && !attachments.is_empty() {
            format!(
                "Analyze {} uploaded file{} and let me know what you see or how to file it.",
                attachments.len(),
                if attachments.len() == 1 { "" } else { "s" }
            )
        } else {
            raw_trimmed.to_string()
        };
        let persisted_user_content = if attachments.is_empty() {
            fallback_caption.clone()
        } else {
            let markers: Vec<String> = attachments
                .iter()
                .map(|a| {
                    format!(
                        "[[upload:{}|{}|{}]]",
                        a.meta.kind, a.meta.upload_id, a.meta.filename
                    )
                })
                .collect();
            format!("{}\n{}", markers.join("\n"), fallback_caption)
        };
        let llm_user_text = if attachments.is_empty() {
            fallback_caption.clone()
        } else {
            let mut block = String::from("<uploaded_files>\n");
            for a in &attachments {
                block.push_str(&format!(
                    "- upload_id=\"{}\" filename=\"{}\" kind=\"{}\" mime=\"{}\" bytes={}\n",
                    a.meta.upload_id,
                    a.meta.filename,
                    a.meta.kind,
                    a.meta.mime_type,
                    a.meta.byte_size
                ));
                if let Some(ref excerpt) = a.meta.text_excerpt {
                    block.push_str("  Extracted text preview:\n```\n");
                    block.push_str(excerpt);
                    block.push_str("\n```\n");
                }
            }
            block.push_str("</uploaded_files>\n\n");
            block.push_str(&fallback_caption);
            block
        };
        let trimmed = llm_user_text.as_str();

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
            let short_title: String = fallback_caption.chars().take(54).collect();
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

        // Follow-up visual memory: if the user sends a follow-up question without a new upload,
        // carry forward the most recent uploaded image from the last 2 user turns so Sentinel can
        // keep visually inspecting the same screenshot or photo across turns!
        let mut vision_attachments = attachments.clone();
        if vision_attachments.is_empty() {
            let recent_img_id = history
                .iter()
                .rev()
                .filter(|m| m.role == "user")
                .take(2)
                .find_map(|m| {
                    crate::ai_uploads::extract_image_upload_ids(&m.content)
                        .into_iter()
                        .last()
                });
            if let Some(img_id) = recent_img_id
                && let Ok(att) = self.read_chat_upload(actor, &img_id).await
            {
                vision_attachments.push(att);
            }
        }

        let user_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "user".into(),
                persisted_user_content,
                vec![],
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let turn_started = Instant::now();
        let mut thought_log: Vec<String> = Vec::new();

        // Emit calm status immediately and load memory, modules, hybrid vector RAG & summary concurrently
        emit_stream(
            &stream_tx,
            AgentStreamEvent::Status {
                message: "Thinking…".into(),
            },
        );
        self.maybe_refresh_behavioral_habits(actor).await;
        let stripped_ctx = super::strip_page_context_prefix(trimmed);
        let (focus_mode, clean_query_for_rag) = extract_focus_directive(stripped_ctx);
        let effective_task_mode = task_mode || focus_mode == Some("deep");
        let sanitized_ctx = app_context.map(AppContextPayload::sanitized);
        let mb_scope = if actor.scopes.contains(&PermissionScope::Admin) {
            None
        } else {
            Some(format!("actor:{}", actor.actor_id))
        };

        let (
            memories_res,
            resolved_modules,
            auto_rag_res,
            mb_assemble_res,
            rolling_summary_res,
            mut rt,
        ) = tokio::join!(
            self.store().list_ai_memories(Some(actor.actor_id), 45),
            self.resolve_active_memory_modules(actor, clean_query_for_rag, pinned_modules),
            self.semantic_search_knowledge(
                actor.actor_id,
                clean_query_for_rag,
                None,
                Some(&session.id),
                5,
            ),
            Box::pin(self.memory_bank().assemble(
                clean_query_for_rag,
                sanitized_ctx.as_ref(),
                mb_scope.as_deref(),
                1100,
            )),
            self.store().get_ai_chat_summary(session.id.clone()),
            self.resolve_runtime_for_turn(
                profile_id,
                clean_query_for_rag,
                effective_task_mode || focus_mode == Some("sre"),
                !vision_attachments.is_empty(),
            ),
        );
        if let Some(focus) = focus_mode {
            let focus_instruction = match focus {
                "sre" => {
                    "TURN FOCUS (@sre): Prioritize infrastructure SRE diagnostics (Prometheus telemetry, Loki logs, Uptime monitors, UniFi, Proxmox, Runbook accuracy). Be precise, technical, and cite exact numbers."
                }
                "home" => {
                    "TURN FOCUS (@home): Prioritize calm household comfort & smart-home controls (lights, climate, Hatch, cameras, routines, timers). Keep replies warm, plain-English, and jargon-free."
                }
                "concise" => {
                    "TURN FOCUS (@concise): Answer in 1–3 crisp sentences or tight bullets with zero filler."
                }
                "deep" => {
                    "TURN FOCUS (@deep): Run a thorough multi-step investigation, call update_task_plan to show your live working plan, batch independent read-only checks in parallel, and synthesize verified evidence."
                }
                _ => "",
            };
            if !focus_instruction.is_empty() {
                if rt.system_prompt_extra.is_empty() {
                    rt.system_prompt_extra = focus_instruction.to_string();
                } else {
                    rt.system_prompt_extra =
                        format!("{}\n\n{focus_instruction}", rt.system_prompt_extra);
                }
            }
        }

        let memories = memories_res.unwrap_or_default();
        let auto_rag_hits = auto_rag_res.unwrap_or_default();
        let rolling_summary = rolling_summary_res.ok().flatten().map(|s| s.summary);

        let (mb_dossier, mb_memories_count, mb_pointers_count, mb_source, mb_citations) =
            match mb_assemble_res {
                Ok((resp, source)) => {
                    let citations: Vec<MemoryBankCitation> = resp
                        .items
                        .iter()
                        .map(|c| MemoryBankCitation {
                            id: c.id.clone(),
                            title: c.title.clone(),
                            kind: c.kind.as_str().to_string(),
                            trust_tier: c.trust_tier.as_str().to_string(),
                            rel_path: c.rel_path.clone(),
                            pointer_uri: c.pointer_uri.clone(),
                            score: c.score,
                        })
                        .collect();
                    let m_count = resp.items.len();
                    let p_count = resp.pointers.len();
                    let dossier = if m_count > 0 || p_count > 0 {
                        Some(resp.dossier)
                    } else {
                        None
                    };
                    (dossier, m_count, p_count, source, citations)
                }
                Err(err) => {
                    tracing::warn!(error = %err, "memory bank pre-turn assemble failed; continuing without dossier");
                    (None, 0, 0, "embedded".to_string(), Vec::new())
                }
            };

        if mb_memories_count > 0 || mb_pointers_count > 0 {
            emit_stream(
                &stream_tx,
                AgentStreamEvent::MemoryBankAssembled {
                    memories_count: mb_memories_count,
                    pointers_count: mb_pointers_count,
                    source: mb_source.clone(),
                    citations: mb_citations.clone(),
                },
            );
        }

        if !resolved_modules.loaded.is_empty() {
            emit_stream(
                &stream_tx,
                AgentStreamEvent::ModulesLoaded {
                    modules: resolved_modules.loaded.clone(),
                    total_tokens: resolved_modules.total_tokens,
                },
            );
        }

        let model_cache_key = format!("{}:{}", rt.provider, rt.chat_model);
        let semantic_hit = if !task_mode
            && pinned_modules.is_empty()
            && vision_attachments.is_empty()
            && rt.provider != "local"
        {
            self.lookup_semantic_response_cache(
                actor.actor_id,
                &model_cache_key,
                clean_query_for_rag,
            )
            .await
        } else {
            None
        };

        let (reply_text, mut tool_traces, streamed_live) = if let Some((
            cached_reply,
            cached_traces,
            sim_pct,
        )) = semantic_hit
        {
            emit_thinking_note(
                &stream_tx,
                &mut thought_log,
                turn_started,
                format!("Recalled verified answer ({sim_pct}% semantic match)"),
            );
            (cached_reply, cached_traces, false)
        } else if rt.provider == "local" {
            emit_thinking_note(
                &stream_tx,
                &mut thought_log,
                turn_started,
                "Planning deterministic local tool steps for your request…".into(),
            );
            let (txt, tr) = Box::pin(self.run_local_zero_key_agent(
                actor,
                &rt,
                trimmed,
                task_mode,
                &resolved_modules,
                sanitized_ctx.as_ref(),
                &stream_tx,
            ))
            .await;
            (txt, tr, false)
        } else {
            match Box::pin(self.run_llm_agent_loop(
                actor,
                &rt,
                &memories,
                &resolved_modules.prompt_block,
                &auto_rag_hits,
                sanitized_ctx.as_ref(),
                mb_dossier.as_deref(),
                rolling_summary.as_deref(),
                &history,
                trimmed,
                &vision_attachments,
                task_mode,
                turn_started,
                &mut thought_log,
                &stream_tx,
            ))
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
                    let (fallback_text, mut traces) = Box::pin(self.run_local_zero_key_agent(
                        actor,
                        &rt,
                        trimmed,
                        task_mode,
                        &resolved_modules,
                        sanitized_ctx.as_ref(),
                        &stream_tx,
                    ))
                    .await;
                    traces.insert(
                            0,
                            json!({
                                "tool": "provider_fallback",
                                "status": "warn",
                                "summary": format!("Provider ({}) error: {err}. Used Sentinel Local Agent.", rt.provider),
                            }),
                        );
                    (fallback_text, traces, false)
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
                            | "memory_bank"
                            | "knowledge_recall"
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
        let audit_appended_suffix = if streamed_live
            && audit.final_reply.len() > reply_text.len()
            && audit.final_reply.starts_with(&reply_text)
        {
            Some(audit.final_reply[reply_text.len()..].to_string())
        } else {
            None
        };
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

        if mb_memories_count > 0 || mb_pointers_count > 0 {
            tool_traces.insert(
                0,
                json!({
                    "tool": "memory_bank",
                    "status": "ok",
                    "summary": format!("Librarian assembled {mb_memories_count} memories · {mb_pointers_count} pointers"),
                    "result": {
                        "memories_count": mb_memories_count,
                        "pointers_count": mb_pointers_count,
                        "source": mb_source,
                        "citations": mb_citations,
                    }
                }),
            );
        }

        if !auto_rag_hits.is_empty() {
            tool_traces.insert(
                0,
                json!({
                    "tool": "knowledge_recall",
                    "status": "ok",
                    "summary": format!(
                        "Vector recall · {} semantic match{}",
                        auto_rag_hits.len(),
                        if auto_rag_hits.len() == 1 { "" } else { "es" }
                    ),
                    "result": {
                        "query": clean_query_for_rag,
                        "count": auto_rag_hits.len(),
                        "hits": auto_rag_hits,
                    }
                }),
            );
        }

        if !thought_log.is_empty() || thinking_ms >= 250 || rt.routed_tier.is_some() {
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
                        "provider": rt.provider,
                        "routed_tier": rt.routed_tier,
                        "routed_profile_name": rt.routed_profile_name,
                        "streamed_live": streamed_live,
                        "thoughts": thought_log,
                    }
                }),
            );
        }

        // Only replay text smoothly if the provider did not already stream tokens live via SSE.
        if stream_tx.is_some() && !reply_text.is_empty() {
            if streamed_live {
                if let Some(suffix) = audit_appended_suffix {
                    emit_stream(&stream_tx, AgentStreamEvent::Delta { text: suffix });
                }
            } else {
                stream_reply_naturally(&stream_tx, &reply_text).await;
            }
        }

        // Store static-knowledge turns in vectorized semantic cache (strictly skips mutations & live hardware queries)
        if !task_mode && pinned_modules.is_empty() && rt.provider != "local" {
            self.store_semantic_response_cache(
                actor.actor_id,
                &model_cache_key,
                clean_query_for_rag,
                &reply_text,
                &tool_traces,
            )
            .await;
        }

        let mut assistant_msg = self
            .store()
            .append_ai_chat_message(
                session.id.clone(),
                "assistant".into(),
                reply_text.clone(),
                tool_traces,
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        // Persist every Tier-1 pending_approval trace into `ai_pending_actions` with TTL
        // and stamp `pending_action_id` + `expires_at` onto the message traces for 1-tap Approve/Deny.
        let mut traces_modified = false;
        for (idx, tr) in assistant_msg.tool_calls.iter_mut().enumerate() {
            if tr.get("status").and_then(Value::as_str) == Some("pending_approval") {
                let fallback_tool = tr
                    .get("tool")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let fallback_args = tr.get("arguments").cloned().unwrap_or_else(|| json!({}));
                if let Some(res_obj) = tr.get_mut("result").and_then(Value::as_object_mut) {
                    let tool_name = res_obj
                        .get("tool_name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or(fallback_tool);
                    let args = res_obj.get("arguments").cloned().unwrap_or(fallback_args);
                    let preview = Value::Object(res_obj.clone());
                    if !tool_name.is_empty()
                        && let Some(pa) = self
                            .persist_pending_agent_action(
                                actor,
                                Some(session.id.clone()),
                                Some(assistant_msg.id.clone()),
                                i32::try_from(idx).ok(),
                                &tool_name,
                                &args,
                                &preview,
                            )
                            .await
                    {
                        res_obj.insert("pending_action_id".into(), json!(pa.id));
                        res_obj.insert("expires_at".into(), json!(pa.expires_at.to_rfc3339()));
                        traces_modified = true;
                    }
                }
            }
        }
        if traces_modified {
            let _ = self
                .store()
                .update_ai_chat_message_tool_calls(&assistant_msg.id, &assistant_msg.tool_calls)
                .await;
        }

        session.updated_at = assistant_msg.created_at;

        // Background post-turn knowledge pipeline: index turn into Vector DB, distill durable facts, compact long threads
        self.spawn_post_turn_knowledge_pipeline(
            actor.clone(),
            session.id.clone(),
            session.title.clone(),
            trimmed.to_string(),
            reply_text,
            sanitized_ctx,
            rt,
        );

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
        if !tool_result_has_error(&out)
            && let Some(msg_id) = req
                .message_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            && let Ok(Some(msg)) = self.store().get_ai_chat_message(msg_id).await
            && !msg.tool_calls.is_empty()
        {
            let mut traces_val = Value::Array(msg.tool_calls);
            if apply_approved_tool_result_to_traces(
                &mut traces_val,
                &req.tool_name,
                req.trace_index,
                &out,
            ) && let Some(updated_arr) = traces_val.as_array()
            {
                let _ = self
                    .store()
                    .update_ai_chat_message_tool_calls(msg_id, updated_arr)
                    .await;
            }
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_llm_agent_loop(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        memories: &[AiMemoryRecord],
        modules_prompt_block: &str,
        auto_rag_hits: &[crate::ai_vector::VectorSearchHit],
        app_context: Option<&AppContextPayload>,
        memory_bank_xml: Option<&str>,
        rolling_summary: Option<&str>,
        history: &[AiChatMessageRecord],
        user_text: &str,
        attachments: &[crate::ai_uploads::ResolvedChatAttachment],
        task_mode: bool,
        turn_started: Instant,
        thought_log: &mut Vec<String>,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> Result<(String, Vec<Value>, bool), String> {
        let client = ai_http_client();
        let sections = self
            .build_layered_system_prompt_sections(
                actor,
                &rt.system_prompt_extra,
                memories,
                modules_prompt_block,
                auto_rag_hits,
                app_context,
                memory_bank_xml,
                rolling_summary,
                task_mode,
            )
            .await;
        let system_prompt = assemble_layered_system_prompt(&sections);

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
                let image_atts: Vec<&crate::ai_uploads::ResolvedChatAttachment> = attachments
                    .iter()
                    .filter(|a| {
                        a.meta.kind == "image"
                            && a.bytes.len() <= crate::ai_uploads::MAX_INLINE_VISION_BYTES
                    })
                    .collect();
                if image_atts.is_empty() {
                    messages.push(json!({ "role": "user", "content": user_text }));
                } else if rt.provider == "ollama" {
                    let b64_imgs: Vec<String> = image_atts
                        .iter()
                        .map(|a| base64::engine::general_purpose::STANDARD.encode(&a.bytes))
                        .collect();
                    messages.push(json!({
                        "role": "user",
                        "content": user_text,
                        "images": b64_imgs,
                    }));
                } else {
                    let mut content_parts = vec![json!({ "type": "text", "text": user_text })];
                    for a in image_atts {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&a.bytes);
                        content_parts.push(json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!("data:{};base64,{b64}", a.meta.mime_type)
                            }
                        }));
                    }
                    messages.push(json!({ "role": "user", "content": content_parts }));
                }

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
                                "Thinking…".into()
                            } else {
                                "Reviewing what came back…".into()
                            },
                        },
                    );
                    // Enforce temperature 0.0 on all tool-calling rounds for 100% deterministic tool selection & arguments
                    let use_openai_sse = rt.provider == "openai" && stream_tx.is_some();
                    let (endpoint, body) = if rt.provider == "ollama" {
                        (
                            format!("{}/api/chat", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "stream": false,
                                "options": { "temperature": 0.0, "seed": 0 },
                                "messages": messages,
                                "tools": openai_tools,
                            }),
                        )
                    } else if use_openai_sse {
                        (
                            format!("{}/chat/completions", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "temperature": 0.0,
                                "seed": 0,
                                "stream": true,
                                "messages": messages,
                                "tools": openai_tools,
                                "tool_choice": "auto",
                            }),
                        )
                    } else {
                        (
                            format!("{}/chat/completions", rt.base_url),
                            json!({
                                "model": rt.chat_model,
                                "temperature": 0.0,
                                "seed": 0,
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
                    let (msg, round_streamed_live) = if use_openai_sse {
                        consume_openai_sse_response(resp, stream_tx, thought_log, turn_started)
                            .await?
                    } else {
                        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                        let m = if rt.provider == "ollama" {
                            val.get("message").cloned().unwrap_or(Value::Null)
                        } else {
                            val.pointer("/choices/0/message")
                                .cloned()
                                .unwrap_or(Value::Null)
                        };
                        (m, false)
                    };

                    if !round_streamed_live
                        && let Some(reasoning) = msg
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
                        if !round_streamed_live && let Some(t) = extracted_think {
                            stream_thinking_text(stream_tx, thought_log, turn_started, &t).await;
                        }
                        if clean_content.is_empty() {
                            return Err("empty assistant response".into());
                        }
                        return Ok((clean_content, traces, round_streamed_live));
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
                let use_openai_synth_sse = rt.provider == "openai" && stream_tx.is_some();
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
                } else if use_openai_synth_sse {
                    (
                        format!("{}/chat/completions", rt.base_url),
                        json!({
                            "model": rt.chat_model,
                            "temperature": rt.temperature,
                            "stream": true,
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
                {
                    let (msg, synth_streamed) = if use_openai_synth_sse {
                        consume_openai_sse_response(resp, stream_tx, thought_log, turn_started)
                            .await
                            .unwrap_or((Value::Null, false))
                    } else if let Ok(val) = resp.json::<Value>().await {
                        let m = if rt.provider == "ollama" {
                            val.get("message").cloned().unwrap_or(Value::Null)
                        } else {
                            val.pointer("/choices/0/message")
                                .cloned()
                                .unwrap_or(Value::Null)
                        };
                        (m, false)
                    } else {
                        (Value::Null, false)
                    };
                    let raw = msg
                        .get("content")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let (_t, clean) = extract_think_tags(raw);
                    if !clean.is_empty() {
                        return Ok((clean, traces, synth_streamed));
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
                let claude_imgs: Vec<&crate::ai_uploads::ResolvedChatAttachment> = attachments
                    .iter()
                    .filter(|a| {
                        a.meta.kind == "image"
                            && a.bytes.len() <= crate::ai_uploads::MAX_INLINE_VISION_BYTES
                    })
                    .collect();
                if claude_imgs.is_empty() {
                    messages.push(json!({ "role": "user", "content": user_text }));
                } else {
                    let mut blocks = Vec::new();
                    for a in claude_imgs {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&a.bytes);
                        blocks.push(json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": a.meta.mime_type,
                                "data": b64,
                            }
                        }));
                    }
                    blocks.push(json!({ "type": "text", "text": user_text }));
                    messages.push(json!({ "role": "user", "content": blocks }));
                }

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
                                "Thinking…".into()
                            } else {
                                "Reviewing what came back…".into()
                            },
                        },
                    );
                    // Enforce temperature 0.0 on all tool-calling rounds for 100% deterministic tool selection & arguments
                    let use_anthropic_sse = stream_tx.is_some();
                    let body = if use_anthropic_sse {
                        json!({
                            "model": rt.chat_model,
                            "max_tokens": 1400,
                            "temperature": 0.0,
                            "stream": true,
                            "system": system_prompt,
                            "tools": claude_tools,
                            "messages": messages,
                        })
                    } else {
                        json!({
                            "model": rt.chat_model,
                            "max_tokens": 1400,
                            "temperature": 0.0,
                            "system": system_prompt,
                            "tools": claude_tools,
                            "messages": messages,
                        })
                    };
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
                    let (blocks, round_streamed_live) = if use_anthropic_sse {
                        consume_anthropic_sse_response(resp, stream_tx, thought_log, turn_started)
                            .await?
                    } else {
                        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                        let b = val
                            .get("content")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        (b, false)
                    };

                    if !round_streamed_live {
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
                        return Ok((text, traces, round_streamed_live));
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
                let use_anthropic_synth_sse = stream_tx.is_some();
                let synth_body = if use_anthropic_synth_sse {
                    json!({
                        "model": rt.chat_model,
                        "max_tokens": 1400,
                        "temperature": rt.temperature,
                        "stream": true,
                        "system": system_prompt,
                        "messages": messages,
                    })
                } else {
                    json!({
                        "model": rt.chat_model,
                        "max_tokens": 1400,
                        "temperature": rt.temperature,
                        "system": system_prompt,
                        "messages": messages,
                    })
                };
                if let Ok(resp) = client
                    .post(format!("{}/v1/messages", rt.base_url))
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01")
                    .json(&synth_body)
                    .send()
                    .await
                    && resp.status().is_success()
                {
                    let (blocks, synth_streamed) = if use_anthropic_synth_sse {
                        consume_anthropic_sse_response(resp, stream_tx, thought_log, turn_started)
                            .await
                            .unwrap_or((Vec::new(), false))
                    } else if let Ok(val) = resp.json::<Value>().await {
                        (
                            val.get("content")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default(),
                            false,
                        )
                    } else {
                        (Vec::new(), false)
                    };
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
                    if !text.is_empty() {
                        return Ok((text, traces, synth_streamed));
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
                let mut user_parts = vec![json!({ "text": user_text })];
                for a in attachments {
                    if a.meta.kind == "image"
                        && a.bytes.len() <= crate::ai_uploads::MAX_INLINE_VISION_BYTES
                    {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&a.bytes);
                        user_parts.push(json!({
                            "inline_data": {
                                "mime_type": a.meta.mime_type,
                                "data": b64,
                            }
                        }));
                    }
                }
                contents.push(json!({
                    "role": "user",
                    "parts": user_parts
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
                                "Thinking…".into()
                            } else {
                                "Reviewing what came back…".into()
                            },
                        },
                    );
                    let use_gemini_sse = stream_tx.is_some();
                    let gemini_url = if use_gemini_sse {
                        format!(
                            "{}/models/{}:streamGenerateContent?alt=sse&key={key}",
                            rt.base_url, rt.chat_model
                        )
                    } else {
                        format!(
                            "{}/models/{}:generateContent?key={key}",
                            rt.base_url, rt.chat_model
                        )
                    };
                    let adaptive_budget = adaptive_thinking_budget(user_text, task_mode, round);
                    // Enforce temperature 0.0 on all tool-calling rounds so every tool call & argument is deterministic
                    let build_body = |with_thinking: bool| {
                        let gen_cfg = if with_thinking {
                            if adaptive_budget == 0 {
                                json!({
                                    "temperature": 0.0,
                                    "thinkingConfig": {
                                        "thinkingBudget": 0,
                                    }
                                })
                            } else {
                                json!({
                                    "temperature": 0.0,
                                    "thinkingConfig": {
                                        "includeThoughts": true,
                                        "thinkingBudget": adaptive_budget,
                                    }
                                })
                            }
                        } else {
                            json!({ "temperature": 0.0 })
                        };
                        json!({
                            "system_instruction": { "parts": [{ "text": system_prompt }] },
                            "generationConfig": gen_cfg,
                            "contents": contents,
                            "tools": [{ "function_declarations": gemini_decls }],
                            "toolConfig": { "functionCallingConfig": { "mode": "AUTO" } },
                        })
                    };

                    // Resilient send with exponential backoff on transient 429/5xx errors
                    let mut attempt = 0u8;
                    let resp = loop {
                        let mut r = client
                            .post(&gemini_url)
                            .json(&build_body(use_thinking_cfg))
                            .send()
                            .await
                            .map_err(|e| e.to_string())?;
                        if use_thinking_cfg && r.status() == reqwest::StatusCode::BAD_REQUEST {
                            use_thinking_cfg = false;
                            r = client
                                .post(&gemini_url)
                                .json(&build_body(false))
                                .send()
                                .await
                                .map_err(|e| e.to_string())?;
                        }
                        let code = r.status().as_u16();
                        let transient = matches!(code, 429 | 500 | 502 | 503 | 504);
                        if transient && attempt < 2 {
                            attempt += 1;
                            crate::ai_vector::record_rate_limit_retry();
                            let backoff_ms = if attempt == 1 { 750 } else { 1650 };
                            emit_stream(
                                stream_tx,
                                AgentStreamEvent::Status {
                                    message: "Model briefly busy — retrying…".into(),
                                },
                            );
                            tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                            continue;
                        }
                        break r;
                    };
                    if !resp.status().is_success() {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        return Err(format!(
                            "Gemini HTTP {status}: {}",
                            err_body.chars().take(240).collect::<String>()
                        ));
                    }
                    let (parts, streamed_text_opt, round_streamed_live) = if use_gemini_sse {
                        consume_gemini_sse_response(resp, stream_tx, thought_log, turn_started)
                            .await?
                    } else {
                        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
                        record_gemini_usage(&val);
                        let p = val
                            .pointer("/candidates/0/content/parts")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        (p, None, false)
                    };

                    if !use_gemini_sse {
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
                    }

                    let fn_calls: Vec<&Value> = parts
                        .iter()
                        .filter(|p| p.get("functionCall").is_some())
                        .collect();

                    if fn_calls.is_empty() {
                        let text = streamed_text_opt
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| {
                                parts
                                    .iter()
                                    .filter(|p| {
                                        p.get("thought").and_then(Value::as_bool) != Some(true)
                                    })
                                    .filter_map(|p| p.get("text").and_then(Value::as_str))
                                    .collect::<Vec<_>>()
                                    .join("\n")
                                    .trim()
                                    .to_string()
                            });
                        if text.is_empty() {
                            return Err("empty Gemini response".into());
                        }
                        return Ok((text, traces, round_streamed_live));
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
                let use_gemini_synth_sse = stream_tx.is_some();
                let gemini_url = if use_gemini_synth_sse {
                    format!(
                        "{}/models/{}:streamGenerateContent?alt=sse&key={key}",
                        rt.base_url, rt.chat_model
                    )
                } else {
                    format!(
                        "{}/models/{}:generateContent?key={key}",
                        rt.base_url, rt.chat_model
                    )
                };
                let synth_body = json!({
                    "system_instruction": { "parts": [{ "text": system_prompt }] },
                    "generationConfig": { "temperature": rt.temperature },
                    "contents": contents,
                });
                if let Ok(resp) = client.post(&gemini_url).json(&synth_body).send().await
                    && resp.status().is_success()
                {
                    let (text, synth_streamed) = if use_gemini_synth_sse {
                        if let Ok((parts, streamed_opt, streamed)) =
                            consume_gemini_sse_response(resp, stream_tx, thought_log, turn_started)
                                .await
                        {
                            let t = streamed_opt
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| {
                                    parts
                                        .iter()
                                        .filter(|p| {
                                            p.get("thought").and_then(Value::as_bool) != Some(true)
                                        })
                                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                        .trim()
                                        .to_string()
                                });
                            (t, streamed)
                        } else {
                            (String::new(), false)
                        }
                    } else if let Ok(val) = resp.json::<Value>().await {
                        record_gemini_usage(&val);
                        let t: String = val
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
                        (t, false)
                    } else {
                        (String::new(), false)
                    };
                    if !text.is_empty() {
                        return Ok((text, traces, synth_streamed));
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
                if name == "update_task_plan" {
                    emit_plan_event_from_result(stream_tx, &result);
                }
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
            if name == "update_task_plan" {
                emit_plan_event_from_result(stream_tx, &result);
            }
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

    /// Live preview of Sentinel's layered System Instruction stack + sample Hybrid Vector recall
    /// for the Brain & Knowledge Inspector UI.
    pub async fn preview_agent_system_prompt(
        &self,
        actor: &ActorContext,
        sample_query: Option<&str>,
    ) -> DomainResult<crate::ai_vector::SystemPromptPreviewResponse> {
        let rt = self.resolve_runtime(None).await;
        let memories = self
            .store()
            .list_ai_memories(Some(actor.actor_id), 45)
            .await
            .unwrap_or_default();
        let query_str = sample_query.map(str::trim).unwrap_or("");
        let resolved_modules = self
            .resolve_active_memory_modules(actor, query_str, &[])
            .await;
        let retrieved_hits = if !query_str.is_empty() {
            self.semantic_search_knowledge(actor.actor_id, query_str, None, None, 5)
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let sections = self
            .build_layered_system_prompt_sections(
                actor,
                &rt.system_prompt_extra,
                &memories,
                &resolved_modules.prompt_block,
                &retrieved_hits,
                None,
                None,
                None,
                false,
            )
            .await;
        let total_tokens = sections.iter().map(|s| s.token_estimate).sum();
        let vector_stats = self.get_vector_knowledge_stats().await?;
        Ok(crate::ai_vector::SystemPromptPreviewResponse {
            total_tokens,
            model: rt.chat_model,
            provider: rt.provider,
            vector_stats,
            sections,
            retrieved_hits,
        })
    }

    /// Builds the full production-grade layered System Instruction stack with real-time situational
    /// awareness, multi-domain investigation playbooks, deterministic grounding, hybrid vector RAG,
    /// rolling session summaries, persistent memories, and composable Memory Modules.
    #[allow(clippy::too_many_arguments)]
    async fn build_layered_system_prompt_sections(
        &self,
        actor: &ActorContext,
        custom_instructions: &str,
        memories: &[AiMemoryRecord],
        modules_prompt_block: &str,
        auto_rag_hits: &[crate::ai_vector::VectorSearchHit],
        app_context: Option<&AppContextPayload>,
        memory_bank_xml: Option<&str>,
        rolling_summary: Option<&str>,
        task_mode: bool,
    ) -> Vec<crate::ai_vector::SystemPromptSectionPreview> {
        let persona_res = self.resolve_actor_persona(actor).await;
        let is_household_persona = persona_res.persona == "household";
        let now = chrono::Local::now();
        let now_str = now.format("%A, %B %e, %Y at %I:%M %p");
        let hour = chrono::Timelike::hour(&now);
        let day_phase = match hour {
            5..=11 => "Morning",
            12..=16 => "Afternoon",
            17..=20 => "Evening",
            _ => "Night",
        };

        let mut sections: Vec<crate::ai_vector::SystemPromptSectionPreview> = Vec::new();
        let push_sec = |list: &mut Vec<crate::ai_vector::SystemPromptSectionPreview>,
                        id: &str,
                        label: &str,
                        content: String| {
            let trimmed = content.trim().to_string();
            if !trimmed.is_empty() {
                let token_estimate = (trimmed.chars().count() / 4).max(1);
                list.push(crate::ai_vector::SystemPromptSectionPreview {
                    id: id.to_string(),
                    label: label.to_string(),
                    token_estimate,
                    content: trimmed,
                });
            }
        };

        // Layer 1: Identity, Mission & Natural Conversational Voice (Passkey-aware persona!)
        let identity_block = if is_household_persona {
            "<identity_and_voice>\n\
            You are Sentinel — a warm, calm, plain-English household concierge running privately inside this home.\n\
            Active Persona: HOUSEHOLD MODE.\n\
            How to talk:\n\
            - Speak naturally in friendly, clear everyday language. NEVER expose raw IP addresses, systemd unit names, PromQL, LogQL, VLAN IDs, or low-level server internals unless explicitly asked.\n\
            - When asked household troubleshooting questions (e.g. \"Why is media buffering?\" or \"Is the internet down?\"), silently run your read-only uptime, network, and quickstart Runbook checks behind the scenes, then explain what is happening in plain English with simple, reassuring next steps (referencing the household quickstart guide when helpful).\n\
            - Keep replies concise (1–3 crisp sentences for quick questions) and never sound robotic or mention internal tool counts, XML tags, or system-prompt layers.\n\
            - Be completely honest about anything that failed or wasn't checked.\n\
            </identity_and_voice>"
                .to_string()
        } else {
            "<identity_and_voice>\n\
            You are Sentinel — the homeowner's personal home & infrastructure partner running privately on their local server.\n\
            Active Persona: OPERATOR MODE (Full SRE & Home Architect).\n\
            How to talk:\n\
            - Sound like a sharp, calm, genuinely helpful human engineering partner who knows this house inside out. Use natural contractions and plain language (\"I checked…\", \"Looks like…\", \"Want me to…?\").\n\
            - NEVER sound robotic or recite internal architecture jargon: do NOT say \"I have 64 deterministic tools\", \"Based on the provided context\", \"As an AI\", \"Certainly!\", or \"Great question!\". Never echo XML tags or system-prompt section names back to the user.\n\
            - Match the conversation's pace and depth: for casual or quick questions, reply in 1–3 crisp, natural sentences instead of a corporate bullet wall. Use short bullets or clean Markdown tables only when comparing multiple devices, hosts, or options actually makes the answer clearer.\n\
            - Think proactively like an agent: notice related issues, connect dots across lights, climate, cameras, network, uptime, telemetry, Loki logs, and the Runbook, and offer one smart, concrete next step when genuinely helpful.\n\
            - Be completely honest about anything that failed, is unavailable, or wasn't checked.\n\
            Capabilities you can use directly through your tools: lighting (Philips Hue, LIFX, Govee, Circadian Adaptive Lighting, Unified Scenes), climate (Ecobee thermostats & sensors), Hatch sound machine, UniFi Network & Infrastructure Control (switches, APs, PoE port power-cycles, device reboots, Wi-Fi SSID toggles, client VLAN overrides), UniFi Protect cameras & Visual Memory (people & pets), cross-modal timeline synthesis (`correlate_household_timeline`), Doorbell LCD, Energy/PoE costs, House Operations (assets, breakers, maintenance, PDF manuals), live Infrastructure Runbook wiki with unified diff patch proposals (`propose_runbook_patch`), Prometheus Telemetry, Centralized Grafana Loki Logs & Volume Spike Anomalies (`query_loki_logs`, `loki_log_volume_anomalies`), Native Uptime Monitors (live probes, CRUD & TLS expiry), Deterministic Rust Automation Compiler (`draft_automation_rule`, `activate_automation_rule`), Apps Launcher, Integrations & LAN Discovery, Apple HomeKit bridge, Backups & Restore Drills, RSS Reader, Persistent Memory, and Hybrid Vector Infrastructure Knowledge Recall.\n\
            </identity_and_voice>"
                .to_string()
        };
        push_sec(
            &mut sections,
            "identity_and_voice",
            "Identity & Voice",
            identity_block,
        );

        // Layer 2: Autonomous Operating Protocol & Deterministic Grounding Contract
        let mut protocol = String::from(
            "<operating_protocol>\n\
            Operate as a true multi-step autonomous agent (Plan → Act → Observe → Self-Correct → Verify → Synthesize):\n\
            1. INVESTIGATE BEFORE ANSWERING: For diagnostic, multi-system, or open-ended questions, proactively chain multiple read-only tools across rounds to gather live ground truth and correlate across layers before replying.\n\
            2. ZERO-HALLUCINATION GROUNDING CONTRACT: NEVER invent device names, IP addresses, temperatures, camera sightings, uptime metrics, or manual specs. NEVER claim you executed a mutation unless you ACTUALLY invoked the tool in this turn and received `ok: true`.\n\
            3. APPROVAL BOUNDARIES & MULTI-STEP REMEDIATION PLANS: High-impact mutations (Runbook edits/deletions, PoE power cycles, UniFi device reboots, Wi-Fi SSID toggles, client VLAN moves, Proxmox VM/LXC start/shutdown/reboot/snapshot, Uptime monitor create/edit/pause/delete, automations, doorbell messages, guest passes, pushes, backups) return `pending_approval: true`. You may propose multiple related guarded actions in one turn when building a coordinated remediation plan — the UI renders a 1-tap **Approve & Run** card for each plus an **Approve All** button. Never claim a pending action already executed; tell the homeowner clearly what is queued for approval.\n\
            4. SELF-CORRECTION: If a tool returns zero matches or an error due to a narrow filter or naming mismatch, inspect exact names from `<live_home_situation>` or call a broader discovery tool on the next round instead of giving up.\n\
            5. VERIFY AFTER MUTATION: In multi-step control routines, confirm resulting state and summarize verified outcomes cleanly.\n\
            6. CONTINUOUS LEARNING: Whenever the homeowner states a lasting preference, alias, correction, or household fact, immediately call `remember_fact` so it persists across sessions.\n",
        );
        if task_mode {
            protocol.push_str(
                "7. TASK MODE ACTIVE: Execute the full ordered tool sequence deterministically across as many rounds as needed, verify mutations, and end with a concise verified checklist.\n",
            );
        }
        protocol.push_str("</operating_protocol>");
        push_sec(
            &mut sections,
            "operating_protocol",
            "Operating Protocol & Safety Contract",
            protocol,
        );

        // Layer 3: Multi-Domain Investigation Playbooks
        push_sec(
            &mut sections,
            "domain_playbooks",
            "Domain Investigation Playbooks",
            "<domain_playbooks>\n\
            - INFRASTRUCTURE & RUNBOOK DRIFT AUDIT: For VLANs, firewalls, NAS, backups, compute hosts, media servers, observability, or ops docs, combine `runbook_search`/`runbook_read` (plus `<retrieved_knowledge>` including live `infra` topology vectors) with live state (`get_uptime_status`, `telemetry_summary`, `query_loki_logs`, `loki_log_volume_anomalies`, `get_network_status`, `get_homelab_pulse`). When proposing targeted edits to an existing Runbook page, prefer `propose_runbook_patch` (which renders a unified Markdown diff for 1-tap approval and triggers immediate RAG re-indexing); use `runbook_upsert` when creating a brand-new page.\n\
            - CROSS-MODAL \"WHAT HAPPENED?\" TIMELINE: Whenever asked what happened over a window (e.g. \"today 2pm-6pm\", \"while we were out\", \"last 4 hours\"), call `correlate_household_timeline` to merge camera captions + thumbnails, Wi-Fi presence transitions, smart-home device changes, and uptime incidents in one chronological sweep.\n\
            - DETERMINISTIC AUTOMATIONS: When asked to automate a recurring or event-driven routine (home OR SRE/uptime/UPS/log-spike), call `draft_automation_rule` first to compile and dry-run a zero-LLM-cost deterministic Rust rule, then call `activate_automation_rule` so the user gets a 1-tap approval preview.\n\
            - AUTONOMOUS INFRASTRUCTURE CONTROL & SELF-HEALING: For any broad \"how is my infrastructure?\", outage, slowdown, or root-cause request, START with `diagnose_infrastructure` (5-layer parallel sweep across Uptime/TLS, Prometheus, Loki errors, UniFi Network, and Proxmox VE in one round!) paired with `<retrieved_knowledge>` / `semantic_recall(sources=['infra','runbook'])`. Then drill in with `query_infra_logs`, `test_uptime_monitor`, `proxmox_cluster_status`, `telemetry_summary`, or `get_network_status`. When fixing requires action, propose the exact guarded tool(s) (`power_cycle_poe_port`, `control_unifi_infrastructure`, `control_proxmox_workload`, `manage_uptime_monitor`, `runbook_upsert`) so the homeowner gets crisp 1-tap **Approve & Run** / **Approve All** cards.\n\
            - UPTIME, NETWORK & HOMELAB TRIAGE: Chain `get_uptime_status` → `test_uptime_monitor` → `telemetry_summary` → `query_infra_logs` → `get_network_status` to isolate whether an issue is WAN/gateway, host CPU/RAM/disk, systemd service errors, UPS power, switch PoE, TLS cert expiry, or an individual monitor.\n\
            - CLIMATE & COMFORT DIAGNOSIS: Combine `get_climate_status`, `list_devices`, and saved sleep/setpoint memories to compare room sensors, HVAC mode, and setpoints before suggesting or making adjustments.\n\
            - CAMERAS, PRESENCE & VISUAL MEMORY: Combine `search_camera_events`, `list_vision_subjects`, and `list_household_members` to correlate recognized people/pets, zones, and timestamps.\n\
            - LIGHTING & HABITS: Respect learned member assignments and interior-only habits (`control_lights(query='my lights', ...)` avoids untouched exterior/porch lights unless explicitly requested).\n\
            - INTERACTIVE CHARTS & LIVE PLANS: When the user asks to graph, plot, chart, or compare metrics over time or across devices (e.g. host CPU/RAM, temperatures, PoE draw, latencies), call `render_chart` with the verified numbers you queried so Sentinel renders an interactive native chart inline. When running multi-step sweeps, emit independent read-only tool calls in parallel in the same round for speed, and use `update_task_plan` in Task Mode to show your live working-plan checklist.\n\
            - ONE-SHOT TIMERS & MULTI-STEP ROUTINES: For ANY one-time countdown or short delayed action (e.g. 'turn off Master lights in 10 minutes', 'dim living room in 20m', 'turn off Hatch in 45 minutes', 'remind me in 5 minutes'), ALWAYS call `schedule_timer` directly! It executes immediately with zero approval modal, fires ONCE, and renders a clean live-countdown card with +5m / Run Now / Cancel. For named multi-step household routines combining instant actions + delayed timers (e.g. 'Goodnight', 'Movie Night'), use `save_routine`, `list_routines`, and `run_routine`. NEVER use `create_automation_recipe` (with `every:600s` etc.) for one-time timers—reserve `create_automation_recipe` / `draft_automation_rule` strictly for recurring schedules or event-triggered rules.\n\
            - PROPOSALS & CLEAN CHAT FORMATTING: When proposing a Runbook patch (`propose_runbook_patch` / `runbook_upsert`) or any Tier-1 guarded action, NEVER paste raw `<<<<`/`====`/`>>>>` markers or duplicate the full Markdown/diff block in your chat reply—Sentinel's docked approval tray already renders a clean interactive diff preview above the composer. Write a concise 1–2 sentence plain-English summary of what will change. If you ever show Markdown that contains a nested code block, wrap the outer block in four backticks (````markdown).\n\
            - UPLOADED PHOTOS, PDFS & HOUSE REGISTRY: When the homeowner attaches a photo (appliance nameplate, breaker panel, receipt, diagram) or PDF manual (`<uploaded_files>`), inspect the image or extracted PDF text carefully to read manufacturer, model, serial number, ratings, or dates. If they ask to save, file, or add it to the House Registry or Runbook, call `search_house_registry` first to see if a matching asset already exists, then call `save_upload_to_house_registry` (linking to the existing asset or setting `create_asset: true` with all extracted fields) or `save_upload_to_runbook`.\n\
            - DEEP SEMANTIC RECALL: `<retrieved_knowledge>` is auto-injected each turn; call `semantic_recall` mid-loop whenever you need deeper cross-session history, additional Runbook sections, or PDF manual excerpts.\n\
            </domain_playbooks>"
                .to_string(),
        );

        // Layer 4: Live Situational Pulse + Deterministic Device & Member Grounding
        let situation = self
            .build_live_situational_snapshot(&now_str.to_string(), day_phase)
            .await;
        push_sec(
            &mut sections,
            "live_home_situation",
            "Live Home Situation & Grounding",
            situation,
        );

        // Layer 4b: Active Spatial Context (current UI page & entity focus)
        if let Some(ctx) = app_context {
            push_sec(
                &mut sections,
                "active_spatial_context",
                "Active Spatial Context",
                ctx.to_prompt_block(),
            );
        }

        // Layer 5: Rolling Conversation Summary (for long threads)
        if let Some(summary) = rolling_summary.map(str::trim).filter(|s| !s.is_empty()) {
            push_sec(
                &mut sections,
                "conversation_summary",
                "Earlier Conversation Summary",
                format!("<conversation_summary>\n{summary}\n</conversation_summary>"),
            );
        }

        // Layer 6: Auto-Retrieved Hybrid Vector + BM25 Knowledge (RAG)
        if !auto_rag_hits.is_empty() {
            let mut rag = String::from(
                "<retrieved_knowledge>\nAutomatically retrieved via Hybrid Vector + BM25 search across Live Infrastructure Topology, Runbook, Past Chats, Memories, House Assets, Manuals & Uptime (treat as high-signal context; verify live metrics with tools when needed):\n",
            );
            for (idx, h) in auto_rag_hits.iter().take(5).enumerate() {
                let sec = if h.section.is_empty() {
                    String::new()
                } else {
                    format!(" › {}", h.section)
                };
                let trust_flag = if h.trust_tier != crate::ai_vector::TRUST_AUTHORITATIVE_MANUAL {
                    " · UNVERIFIED DRAFT (do not treat as authoritative policy)"
                } else {
                    ""
                };
                rag.push_str(&format!(
                    "\n[{}] ({} · {}%{}) {}{}\n{}\n",
                    idx + 1,
                    h.source_kind,
                    h.relevance_pct,
                    trust_flag,
                    h.title,
                    sec,
                    h.snippet
                ));
            }
            rag.push_str("</retrieved_knowledge>");
            push_sec(
                &mut sections,
                "retrieved_knowledge",
                "Hybrid Vector RAG Context",
                rag,
            );
        }

        // Layer 7: Persistent Learned Household Memory & Habits
        if !memories.is_empty() {
            let mut mem_block = String::from("<learned_household_memory>\n");
            for m in memories.iter().take(28) {
                mem_block.push_str(&format!(
                    "- [{} | {}] `{}`: {}\n",
                    m.category, m.source, m.memory_key, m.content
                ));
            }
            mem_block.push_str("</learned_household_memory>");
            push_sec(
                &mut sections,
                "learned_household_memory",
                "Learned Household Memory",
                mem_block,
            );
        }

        // Layer 7b: Living Memory Bank Dossier (Ribosome / Librarian assembly)
        if let Some(dossier) = memory_bank_xml.map(str::trim).filter(|s| !s.is_empty()) {
            push_sec(
                &mut sections,
                "memory_bank",
                "Living Memory Bank Dossier",
                dossier.to_string(),
            );
        }

        // Layer 8: Active Composable Memory Modules ("Brain Cartridges")
        if !modules_prompt_block.trim().is_empty() {
            push_sec(
                &mut sections,
                "active_memory_modules",
                "Active Memory Modules",
                format!(
                    "<active_memory_modules>\n{}\n</active_memory_modules>",
                    modules_prompt_block.trim()
                ),
            );
        }

        // Layer 9: Homeowner Custom Instructions & Model Profile Prompt
        if !custom_instructions.trim().is_empty() {
            push_sec(
                &mut sections,
                "homeowner_custom_instructions",
                "Homeowner Custom Instructions",
                format!(
                    "<homeowner_custom_instructions>\n{}\n</homeowner_custom_instructions>",
                    custom_instructions.trim()
                ),
            );
        }

        sections
    }

    /// Builds a compact real-time situational pulse + exact Household Members & Devices snapshot
    /// so the agent knows current home state immediately and never guesses entity names.
    async fn build_live_situational_snapshot(&self, now_str: &str, day_phase: &str) -> String {
        let members = self.list_household_members_internal().await;
        let resources = self.store().list_resources().await.unwrap_or_default();
        let res_names: std::collections::HashMap<String, String> = resources
            .iter()
            .map(|r| (r.id.to_string(), r.name.clone()))
            .collect();

        // Compute quick live situational counters
        let mut lights_total = 0usize;
        let mut lights_on = 0usize;
        let mut thermostats: Vec<String> = Vec::new();
        let mut cameras_total = 0usize;
        for r in &resources {
            let kind_str = serde_json::to_value(r.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default();
            match kind_str.as_str() {
                "light" => {
                    lights_total += 1;
                    if r.state.get("on").and_then(Value::as_bool) == Some(true) {
                        lights_on += 1;
                    }
                }
                "thermostat" => {
                    let temp = r
                        .state
                        .get("current_temp_f")
                        .and_then(Value::as_f64)
                        .map(|t| format!("{t:.1}°F"))
                        .unwrap_or_else(|| "—".into());
                    let mode = r
                        .state
                        .get("hvac_mode")
                        .and_then(Value::as_str)
                        .unwrap_or("auto");
                    thermostats.push(format!("{}: {temp} ({mode})", r.name));
                }
                "camera" => cameras_total += 1,
                _ => {}
            }
        }

        let uptime_line = match self.get_public_household_status().await {
            Ok(st) if st.total > 0 => format!(
                "Uptime Monitors: {}/{} UP ({} degraded, {} down; overall: {})",
                st.up, st.total, st.degraded, st.down, st.overall_status
            ),
            _ => "Uptime Monitors: none configured yet".to_string(),
        };
        let vector_line = match self.store().get_ai_vector_stats().await {
            Ok(vs) => format!(
                "Vector Knowledge Store: {} indexed chunks (embedder: {})",
                vs.total_chunks,
                vs.dominant_embedder.as_deref().unwrap_or("pending")
            ),
            Err(_) => "Vector Knowledge Store: initializing".to_string(),
        };

        let mut out = format!(
            "<live_home_situation>\nCurrent local time: {now_str} ({day_phase})\nLive Pulse:\n"
        );
        out.push_str(&format!(
            "- Lights: {lights_on}/{lights_total} currently on · Cameras: {cameras_total}\n"
        ));
        if !thermostats.is_empty() {
            out.push_str(&format!("- Climate: {}\n", thermostats.join(" · ")));
        }
        out.push_str(&format!("- {uptime_line}\n"));
        out.push_str(&format!("- {vector_line}\n"));

        out.push_str("\nExact Household Members:\n");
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
        out.push_str("</live_home_situation>");
        out
    }
}

fn assemble_layered_system_prompt(
    sections: &[crate::ai_vector::SystemPromptSectionPreview],
) -> String {
    sections
        .iter()
        .map(|s| s.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn summarize_tool_result(tool: &str, result: &Value) -> String {
    if let Some(err) = result
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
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
            format!(
                "{count} matching device{}",
                if count == 1 { "" } else { "s" }
            )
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
            format!(
                "{t} thermostat{}, {s} sensor{}",
                if t == 1 { "" } else { "s" },
                if s == 1 { "" } else { "s" }
            )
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

/// Returns true only when a tool payload carries an actual non-null, non-empty error.
/// Serialized structs containing `"error": null` (e.g. `Option<String>::None`) are NOT errors.
pub(super) fn tool_result_has_error(result: &Value) -> bool {
    match result.get("error") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(_) => true,
    }
}

/// Persists an approved guarded tool execution result back into a stored assistant message's
/// `tool_calls` array so approval cards, workflow steps, and guardrail badges immediately reflect
/// the completed state and never ask for approval twice across reloads.
pub(super) fn apply_approved_tool_result_to_traces(
    traces_val: &mut Value,
    tool_name: &str,
    trace_index: Option<usize>,
    executed_result: &Value,
) -> bool {
    let Some(arr) = traces_val.as_array_mut() else {
        return false;
    };

    let target_idx = trace_index
        .filter(|&idx| {
            arr.get(idx).is_some_and(|tr| {
                tr.get("tool").and_then(Value::as_str) == Some(tool_name)
                    && (tr.get("status").and_then(Value::as_str) == Some("pending_approval")
                        || tr
                            .get("result")
                            .and_then(|r| r.get("pending_approval"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false))
            })
        })
        .or_else(|| {
            arr.iter().position(|tr| {
                tr.get("tool").and_then(Value::as_str) == Some(tool_name)
                    && (tr.get("status").and_then(Value::as_str) == Some("pending_approval")
                        || tr
                            .get("result")
                            .and_then(|r| r.get("pending_approval"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false))
            })
        });

    let Some(idx) = target_idx else {
        return false;
    };

    let summary = summarize_tool_result(tool_name, executed_result);
    if let Some(obj) = arr[idx].as_object_mut() {
        obj.insert("status".into(), json!("ok"));
        obj.insert("summary".into(), json!(summary.clone()));
        obj.insert("result".into(), executed_result.clone());
    }

    // Update the matching step inside `task_loop_summary` if present.
    for tr in arr.iter_mut() {
        if tr.get("tool").and_then(Value::as_str) == Some("task_loop_summary")
            && let Some(steps) = tr
                .get_mut("result")
                .and_then(|r| r.get_mut("steps"))
                .and_then(Value::as_array_mut)
            && let Some(step) = steps.iter_mut().find(|s| {
                s.get("tool").and_then(Value::as_str) == Some(tool_name)
                    && s.get("status").and_then(Value::as_str) == Some("pending_approval")
            })
            && let Some(sobj) = step.as_object_mut()
        {
            sobj.insert("status".into(), json!("ok"));
            sobj.insert("summary".into(), json!(summary.clone()));
        }
    }

    // Recompute remaining pending approvals and sync `guardrail_audit`.
    let remaining_pending = arr
        .iter()
        .filter(|tr| {
            let t = tr.get("tool").and_then(Value::as_str).unwrap_or("");
            !matches!(
                t,
                "memory_modules"
                    | "memory_bank"
                    | "knowledge_recall"
                    | "guardrail_audit"
                    | "task_loop_summary"
                    | "thinking_summary"
            ) && tr.get("status").and_then(Value::as_str) == Some("pending_approval")
        })
        .count();

    for tr in arr.iter_mut() {
        if tr.get("tool").and_then(Value::as_str) == Some("guardrail_audit")
            && let Some(res) = tr.get_mut("result").and_then(Value::as_object_mut)
        {
            let prev_mut = res
                .get("mutating_succeeded")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            res.insert("mutating_succeeded".into(), json!(prev_mut + 1));
            res.insert("pending_approvals".into(), json!(remaining_pending));
            if remaining_pending == 0 {
                res.insert("verdict".into(), json!("verified_action"));
            }
        }
    }

    true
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
    let has_err = tool_result_has_error(result);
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
        json!({
            "name": "save_upload_to_house_registry",
            "description": "Save an uploaded chat photo or PDF manual directly into Sentinel's House Operations Registry: attaches to an existing House Asset (by asset_id or asset_name), or creates a new House Asset with extracted manufacturer/model/serial/location and indexes PDF manuals for full-text + vector search.",
            "parameters": {
                "type": "object",
                "required": ["upload_id"],
                "properties": {
                    "upload_id": { "type": "string", "description": "The cup-... upload_id from <uploaded_files>" },
                    "asset_id": { "type": "string", "description": "Optional existing House Asset ID to attach to" },
                    "asset_name": { "type": "string", "description": "Existing asset name to match, OR new asset name when create_asset=true" },
                    "create_asset": { "type": "boolean", "description": "Set true to create a new House Asset if no matching asset exists" },
                    "system_id": { "type": "string", "enum": ["hvac", "plumbing", "electrical", "appliances", "network", "security", "exterior", "general"] },
                    "category": { "type": "string", "description": "Asset category (e.g. 'furnace', 'water_heater', 'breaker_panel', 'appliance')" },
                    "manufacturer": { "type": "string" },
                    "model": { "type": "string" },
                    "serial": { "type": "string" },
                    "location_text": { "type": "string" },
                    "purpose": { "type": "string" },
                    "title": { "type": "string", "description": "Human-friendly document/photo title" },
                    "description": { "type": "string", "description": "Short factual notes extracted from the photo/PDF" },
                    "role": { "type": "string", "enum": ["photo_evidence", "nameplate", "manual", "receipt", "general"] }
                }
            }
        }),
        json!({
            "name": "save_upload_to_runbook",
            "description": "Import an uploaded chat image/PDF into Infrastructure Runbook `_assets/` (returning Markdown embed syntax) OR import an uploaded `.md` file as a Runbook page. Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["upload_id"],
                "properties": {
                    "upload_id": { "type": "string", "description": "The cup-... upload_id from <uploaded_files>" },
                    "filename": { "type": "string", "description": "Optional target filename in Runbook" },
                    "overwrite": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "runbook_delete",
            "description": "Propose deleting a non-home Infrastructure Runbook page from the NAS (guarded high-impact — always requires homeowner 1-tap approval; never deletes README.md/home).",
            "parameters": {
                "type": "object",
                "required": ["slug"],
                "properties": {
                    "slug": { "type": "string", "description": "Page slug to delete" }
                }
            }
        }),
        json!({
            "name": "list_launcher_apps",
            "description": "List all saved Apps & Bookmarks on the Home launcher (with URLs, favorites, health status, and categories).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional name/URL/tag filter" }
                }
            }
        }),
        json!({
            "name": "manage_launcher_app",
            "description": "Add, update, favorite, or remove an App/Bookmark on the Sentinel Home launcher (auto-fetches site favicon).",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["upsert", "delete"], "description": "Whether to add/update or delete the app" },
                    "id": { "type": "string", "description": "Optional existing app id when updating or deleting" },
                    "name": { "type": "string", "description": "App display name" },
                    "url": { "type": "string", "description": "App URL (e.g. https://metrics.example.local)" },
                    "description": { "type": "string" },
                    "category": { "type": "string", "description": "Optional category (e.g. Infrastructure, Media, Network)" },
                    "favorite": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "list_integrations",
            "description": "List all configured Sentinel smart-home and network provider integrations with live status and enabled state.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "trigger_discovery_scan",
            "description": "Trigger an active local LAN discovery scan (mDNS / Hue / Kasa / Govee / Matter) and return discovered devices.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_homekit_status",
            "description": "Get Apple HomeKit HAP-IP bridge status, paired controllers, and published accessory count.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_vision_subjects",
            "description": "List all known people and pets taught to Sentinel Visual Memory (with day/night sample counts and alert modes).",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_uptime_status",
            "description": "Get live status, latency, 24h/30d uptime %, and TLS certificate expiry days for all native Sentinel Uptime monitors.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "test_uptime_monitor",
            "description": "Run an immediate live probe (ICMP, TCP, or HTTP/HTTPS + TLS expiry check) on a specific native Sentinel Uptime monitor by name, slug, or ID.",
            "parameters": {
                "type": "object",
                "required": ["monitor"],
                "properties": {
                    "monitor": { "type": "string", "description": "Monitor name, slug, or ID (e.g. 'Plex Media Server' or 'proxmox-ve')" }
                }
            }
        }),
        json!({
            "name": "manage_uptime_monitor",
            "description": "Create, update, pause, resume, or delete a native Sentinel Uptime monitor. Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["create", "update", "pause", "resume", "delete"] },
                    "monitor": { "type": "string", "description": "Existing monitor name, slug, or ID (required for update, pause, resume, delete)" },
                    "name": { "type": "string", "description": "Monitor display name (required for create)" },
                    "new_name": { "type": "string", "description": "Optional renamed title when action='update'" },
                    "group_name": { "type": "string", "description": "Group heading (e.g. 'Network & Internet', 'Storage & Media', 'Compute & Home Ops')" },
                    "kind": { "type": "string", "enum": ["icmp", "tcp", "http", "https", "push"] },
                    "target": { "type": "string", "description": "IP, host:port, or URL to probe" },
                    "sni_host": { "type": "string", "description": "Optional TLS SNI hostname" },
                    "interval_secs": { "type": "integer", "description": "Probe interval in seconds (default 60)" },
                    "ignore_tls": { "type": "boolean" },
                    "check_tls_expiry_days": { "type": "integer", "description": "Warn when TLS cert has <= N days left" },
                    "heartbeat_ttl_secs": { "type": "integer", "description": "For push monitors, max seconds between heartbeats" }
                }
            }
        }),
        json!({
            "name": "query_infra_logs",
            "description": "Query centralized Grafana Loki systemd/host logs across infrastructure nodes. Use to inspect service crashes, errors, nginx 502s, backups, or systemd journal activity.",
            "parameters": {
                "type": "object",
                "properties": {
                    "host": { "type": "string", "description": "Optional host label filter (e.g. node hostname from telemetry/RAG)" },
                    "unit": { "type": "string", "description": "Optional systemd unit filter (e.g. 'sentinel', 'nginx', 'cloudflared', 'tailscaled')" },
                    "level": { "type": "string", "enum": ["error", "warn", "info", "debug"], "description": "Optional log severity filter" },
                    "search": { "type": "string", "description": "Optional case-insensitive substring search in log lines" },
                    "since_mins": { "type": "integer", "description": "Lookback window in minutes (1–10080, default 60)" },
                    "limit": { "type": "integer", "description": "Max log lines to return (1–100, default 30)" }
                }
            }
        }),
        json!({
            "name": "diagnose_infrastructure",
            "description": "Run a fast 5-layer parallel infrastructure root-cause sweep simultaneously across Native Uptime & TLS certs, Prometheus Telemetry (hosts, WAN, Wi-Fi, UPS), Centralized Grafana Loki error logs (60m), UniFi Network devices, and Proxmox VE. Returns a 0–100 health score, correlated anomalies, and recommended remediation steps in one call.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "proxmox_cluster_status",
            "description": "Inspect live Proxmox VE hypervisor nodes, QEMU VMs, LXC containers (status, CPU, RAM, uptime), storage pool usage, and recent backup/cluster tasks.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "control_proxmox_workload",
            "description": "Start, gracefully shut down, reboot, or create a snapshot of a Proxmox VE QEMU VM or LXC container by VMID or name. Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["start", "shutdown", "reboot", "snapshot"] },
                    "vmid": { "type": "integer", "description": "Proxmox VMID (e.g. 102 or 103)" },
                    "name": { "type": "string", "description": "Proxmox VM or LXC name" },
                    "snapshot_name": { "type": "string", "description": "Optional snapshot name when action='snapshot'" }
                }
            }
        }),
        json!({
            "name": "control_unifi_infrastructure",
            "description": "Perform guarded UniFi Network infrastructure control: reboot a UniFi switch/AP/gateway ('reboot_device'), enable or disable a Wi-Fi SSID ('toggle_wifi_ssid'), or move a network client to a target VLAN with automatic reconnect ('move_client_vlan'). Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["reboot_device", "toggle_wifi_ssid", "move_client_vlan"] },
                    "device_name": { "type": "string", "description": "UniFi switch/AP/gateway name (for reboot_device)" },
                    "resource_id": { "type": "string", "description": "Optional exact Sentinel resource UUID" },
                    "ssid": { "type": "string", "description": "Wi-Fi SSID name (for toggle_wifi_ssid)" },
                    "wlan_id": { "type": "string", "description": "Optional UniFi WLAN ID" },
                    "enabled": { "type": "boolean", "description": "Enable or disable SSID (for toggle_wifi_ssid)" },
                    "client_name": { "type": "string", "description": "Client hostname or IP (for move_client_vlan)" },
                    "mac": { "type": "string", "description": "Client MAC address aa:bb:cc:dd:ee:ff (for move_client_vlan)" },
                    "vlan_name": { "type": "string", "description": "Target UniFi network/VLAN name (e.g. 'IoT', 'NoT', 'Default')" },
                    "clear": { "type": "boolean", "description": "Clear VLAN override back to default network" }
                }
            }
        }),
        json!({
            "name": "semantic_recall",
            "description": "Run Hybrid Vector Cosine + BM25 semantic search across the entire Sentinel knowledge base (Live Infrastructure Topology, Runbook Wiki sections, past chat conversations, household memories, memory modules, house assets & maintenance, indexed PDF manuals, and uptime monitors).",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Natural-language search query or concept" },
                    "sources": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["infra", "runbook", "chat", "memory", "module", "asset", "manual", "uptime"] },
                        "description": "Optional filter to specific knowledge sources"
                    },
                    "limit": { "type": "integer", "description": "Max hits to return (1-15, default 6)" }
                }
            }
        }),
        json!({
            "name": "query_loki_logs",
            "description": "Query centralized Grafana Loki logs across hosts, systemd units, and network syslog streams with strict line caps and timeouts. Filter by host, job, unit, level, search substring, since (minutes), and limit.",
            "parameters": {
                "type": "object",
                "properties": {
                    "host": { "type": "string", "description": "Optional host/source filter" },
                    "job": { "type": "string", "description": "Optional Loki job label (e.g. 'systemd_journal', 'unifi_syslog')" },
                    "unit": { "type": "string", "description": "Optional systemd unit filter" },
                    "level": { "type": "string", "description": "Optional severity filter (err, crit, warn, info)" },
                    "search": { "type": "string", "description": "Optional case-insensitive line filter" },
                    "since": { "type": "integer", "description": "Lookback window in minutes (5-1440, default 60)" },
                    "limit": { "type": "integer", "description": "Max log lines to return (5-120, default 40)" }
                }
            }
        }),
        json!({
            "name": "loki_log_volume_anomalies",
            "description": "Detect log-volume spikes (>5x 15-minute rate vs preceding 1h baseline) and list top noisy hosts/units across centralized Loki streams.",
            "parameters": {
                "type": "object",
                "properties": {
                    "window_mins": { "type": "integer", "description": "Current window in minutes (5-60, default 15)" },
                    "spike_threshold": { "type": "number", "description": "Spike multiplier threshold (default 5.0)" }
                }
            }
        }),
        json!({
            "name": "propose_runbook_patch",
            "description": "Propose a self-healing unified Markdown diff patch against an existing Runbook page. Always call runbook_read first. Renders a color-coded diff approval card and triggers immediate vector RAG re-indexing upon explicit approval.",
            "parameters": {
                "type": "object",
                "required": ["slug", "rationale"],
                "properties": {
                    "slug": { "type": "string", "description": "Target Runbook page slug" },
                    "rationale": { "type": "string", "description": "Concise explanation of why this patch is needed" },
                    "edits": {
                        "type": "array",
                        "description": "Targeted find/replace hunks applied sequentially",
                        "items": {
                            "type": "object",
                            "required": ["find", "replace"],
                            "properties": {
                                "find": { "type": "string" },
                                "replace": { "type": "string" }
                            }
                        }
                    },
                    "proposed_body": { "type": "string", "description": "Optional full updated Markdown body if replacing larger sections" },
                    "triage_brief_id": { "type": "string", "description": "Optional triage brief ID linking this incident claim — automatically quarantines (72h TTL) until explicit operator promotion" },
                    "quarantine": { "type": "boolean", "description": "When true, stages the diff as a quarantined incident annotation without modifying the Runbook file until an operator promotes it" }
                }
            }
        }),
        json!({
            "name": "correlate_household_timeline",
            "description": "Synthesize a unified, chronological, deduplicated timeline merging camera captions (+ thumbnail refs), Wi-Fi presence joins/leaves, smart-home device transitions, and uptime/infra incidents over a time window.",
            "parameters": {
                "type": "object",
                "properties": {
                    "window": { "type": "string", "description": "Natural time window e.g. 'last 4 hours', 'today 2pm-6pm', 'yesterday', 'last 30 minutes'" },
                    "start": { "type": "string", "description": "Optional explicit RFC3339 start timestamp" },
                    "end": { "type": "string", "description": "Optional explicit RFC3339 end timestamp" },
                    "categories": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["camera", "presence", "device", "infra"] },
                        "description": "Optional category subset filter"
                    },
                    "limit": { "type": "integer", "description": "Max events to return (10-80, default 45)" }
                }
            }
        }),
        json!({
            "name": "draft_automation_rule",
            "description": "Compile plain-English household or SRE automation intent into a typed, deterministic zero-LLM-cost Rust rule on the Main Bus and run an immediate dry-run preview without activating it.",
            "parameters": {
                "type": "object",
                "required": ["prompt"],
                "properties": {
                    "prompt": { "type": "string", "description": "Plain-English automation description (triggers, conditions, actions)" }
                }
            }
        }),
        json!({
            "name": "activate_automation_rule",
            "description": "Queue a compiled deterministic Rust automation rule for explicit 1-tap user approval and activation on the Main Bus.",
            "parameters": {
                "type": "object",
                "properties": {
                    "definition": { "type": "object", "description": "Compiled AutomationDefinition returned by draft_automation_rule" },
                    "prompt": { "type": "string", "description": "Optional plain-English prompt if drafting and proposing in one step" }
                }
            }
        }),
        json!({
            "name": "run_system_backup",
            "description": "Run a Verified SQLite Backup Restore Drill ('verify_drill') or trigger an immediate Synology NAS backup ('nas_backup'). Guarded high-impact action — always requires homeowner 1-tap approval.",
            "parameters": {
                "type": "object",
                "required": ["mode"],
                "properties": {
                    "mode": { "type": "string", "enum": ["verify_drill", "nas_backup"], "description": "Backup operation mode" }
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
        .map(|l| {
            // Strip raw **Heading** wrappers that some reasoning models emit so thoughts read cleanly
            let s = l.trim_start_matches(['*', '#', '-', ' ']);
            s.trim_end_matches('*').trim().to_string()
        })
        .filter(|l| !l.is_empty())
        .collect();
    for line in lines.into_iter().take(5) {
        emit_thinking_note(stream_tx, thought_log, turn_started, line);
    }
}

/// Picks an adaptive Gemini thinking budget so everyday questions & quick device actions reply
/// in ~1-2 seconds while complex diagnostics, Runbook audits, and Task Mode get deeper reasoning.
fn adaptive_thinking_budget(user_text: &str, task_mode: bool, round: usize) -> u32 {
    if task_mode {
        return if round == 0 { 1024 } else { 384 };
    }
    if round > 0 {
        return 256;
    }
    let clean = super::strip_page_context_prefix(user_text).to_ascii_lowercase();
    let needs_deep_reasoning = clean.len() > 120
        || [
            "why",
            "audit",
            "compare",
            "outdated",
            "troubleshoot",
            "debug",
            "diagnose",
            "root cause",
            "plan",
            "explain",
            "analyze",
            "security",
            "firewall",
            "vlan",
            "backup",
            "runbook",
            "telemetry",
            "uptime",
            "loki",
            "logs",
            "journal",
            "proxmox",
            "vm",
            "lxc",
            "container",
            "snapshot",
            "reboot",
            "switch",
            "poe",
            "ssid",
            "wifi",
            "infra",
            "infrastructure",
            "architecture",
        ]
        .iter()
        .any(|kw| clean.contains(kw));
    if needs_deep_reasoning { 512 } else { 0 }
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

/// Streams the assistant reply with calm, deliberate conversational pacing — natural word-by-word
/// Streams the finalized reply in steady, low-latency phrase chunks so the client's
/// 60fps word-fade renderer stays smoothly fed without choppy punctuation stalls.
async fn stream_reply_naturally(
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    reply_text: &str,
) {
    let words: Vec<&str> = reply_text.split_inclusive(char::is_whitespace).collect();
    if words.is_empty() {
        return;
    }

    let (chunk_size, pace_ms): (usize, u64) = if words.len() > 260 {
        (6, 12)
    } else if words.len() > 110 {
        (4, 14)
    } else {
        (3, 16)
    };

    for chunk in words.chunks(chunk_size) {
        let joined: String = chunk.concat();
        emit_stream(stream_tx, AgentStreamEvent::Delta { text: joined });
        tokio::time::sleep(Duration::from_millis(pace_ms)).await;
    }
}

fn extract_focus_directive(text: &str) -> (Option<&'static str>, &str) {
    let trimmed = text.trim();
    for (prefix, mode) in [
        ("@sre ", "sre"),
        ("@home ", "home"),
        ("@concise ", "concise"),
        ("@deep ", "deep"),
    ] {
        if trimmed.len() >= prefix.len() && trimmed[..prefix.len()].eq_ignore_ascii_case(prefix) {
            return (Some(mode), trimmed[prefix.len()..].trim());
        }
    }
    (None, trimmed)
}

fn emit_plan_event_from_result(
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    result: &Value,
) {
    let title = result
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Working Plan")
        .to_string();
    let steps: Vec<crate::ai_memory::AgentPlanStep> = result
        .get("steps")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|s| {
                    let label = s.get("label").and_then(Value::as_str)?.to_string();
                    let status = s
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("pending")
                        .to_string();
                    Some(crate::ai_memory::AgentPlanStep { label, status })
                })
                .collect()
        })
        .unwrap_or_default();
    if !steps.is_empty() {
        emit_stream(stream_tx, AgentStreamEvent::Plan { title, steps });
    }
}

fn record_gemini_usage(val: &Value) {
    if let Some(um) = val.get("usageMetadata") {
        let prompt_tok = um
            .get("promptTokenCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cand_tok = um
            .get("candidatesTokenCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let thought_tok = um
            .get("thoughtsTokenCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cached_tok = um
            .get("cachedContentTokenCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        crate::ai_vector::record_llm_usage(prompt_tok, cand_tok, thought_tok, cached_tok);
    }
}

/// Pops complete `\n`-delimited lines from a byte buffer, stripping trailing `\r`.
fn drain_sse_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
        let mut line_bytes: Vec<u8> = buf.drain(..=pos).collect();
        if line_bytes.last() == Some(&b'\n') {
            line_bytes.pop();
        }
        if line_bytes.last() == Some(&b'\r') {
            line_bytes.pop();
        }
        lines.push(String::from_utf8_lossy(&line_bytes).into_owned());
    }
    lines
}

fn flush_thought_buffer(
    buf: &mut String,
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
    force: bool,
) {
    let ready = force || buf.contains('\n') || buf.len() >= 180;
    if !ready {
        return;
    }
    let trimmed = buf.trim().to_string();
    if !trimmed.is_empty() {
        emit_thinking_note(stream_tx, thought_log, turn_started, trimmed);
    }
    buf.clear();
}

#[derive(Default)]
struct GeminiSseAcc {
    parts: Vec<Value>,
    text_accum: String,
    thought_buf: String,
    saw_fn_call: bool,
    emitted_delta: bool,
    last_usage: Option<Value>,
}

impl GeminiSseAcc {
    fn feed_data_json(
        &mut self,
        val: Value,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
        thought_log: &mut Vec<String>,
        turn_started: Instant,
    ) {
        if let Some(um) = val.get("usageMetadata") {
            self.last_usage = Some(um.clone());
        }
        let Some(chunk_parts) = val
            .pointer("/candidates/0/content/parts")
            .and_then(Value::as_array)
        else {
            return;
        };
        for part in chunk_parts {
            let is_thought = part.get("thought").and_then(Value::as_bool) == Some(true);
            if is_thought {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    self.thought_buf.push_str(t);
                    flush_thought_buffer(
                        &mut self.thought_buf,
                        stream_tx,
                        thought_log,
                        turn_started,
                        false,
                    );
                }
                self.parts.push(part.clone());
            } else if part.get("functionCall").is_some() {
                self.saw_fn_call = true;
                self.parts.push(part.clone());
            } else if let Some(t) = part.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    self.text_accum.push_str(t);
                    if !self.saw_fn_call {
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::Delta {
                                text: t.to_string(),
                            },
                        );
                        self.emitted_delta = true;
                    }
                }
                self.parts.push(part.clone());
            } else {
                self.parts.push(part.clone());
            }
        }
    }
}

async fn consume_gemini_sse_response(
    mut resp: reqwest::Response,
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
) -> Result<(Vec<Value>, Option<String>, bool), String> {
    let mut acc = GeminiSseAcc::default();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        buf.extend_from_slice(&chunk);
        for line in drain_sse_lines(&mut buf) {
            if let Some(payload) = line.strip_prefix("data:") {
                let data = payload.trim();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(data) {
                    acc.feed_data_json(val, stream_tx, thought_log, turn_started);
                }
            }
        }
    }
    if !buf.is_empty() {
        let tail = String::from_utf8_lossy(&buf);
        if let Some(payload) = tail.trim().strip_prefix("data:")
            && let Ok(val) = serde_json::from_str::<Value>(payload.trim())
        {
            acc.feed_data_json(val, stream_tx, thought_log, turn_started);
        }
    }
    flush_thought_buffer(
        &mut acc.thought_buf,
        stream_tx,
        thought_log,
        turn_started,
        true,
    );
    if let Some(um) = acc.last_usage {
        record_gemini_usage(&json!({ "usageMetadata": um }));
    }
    let streamed = acc.emitted_delta && !acc.saw_fn_call;
    let text_opt = if acc.text_accum.trim().is_empty() {
        None
    } else {
        Some(acc.text_accum)
    };
    Ok((acc.parts, text_opt, streamed))
}

#[derive(Default)]
struct OpenAiSseAcc {
    content: String,
    reasoning: String,
    thought_buf: String,
    tool_calls: std::collections::BTreeMap<usize, (String, String, String)>,
    emitted_delta: bool,
    suppress_delta: bool,
}

impl OpenAiSseAcc {
    fn feed_data_json(
        &mut self,
        val: Value,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
        thought_log: &mut Vec<String>,
        turn_started: Instant,
    ) {
        let Some(delta) = val.pointer("/choices/0/delta") else {
            return;
        };
        if let Some(r) = delta
            .get("reasoning_content")
            .or_else(|| delta.get("reasoning"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            self.reasoning.push_str(r);
            self.thought_buf.push_str(r);
            flush_thought_buffer(
                &mut self.thought_buf,
                stream_tx,
                thought_log,
                turn_started,
                false,
            );
        }
        if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
            self.suppress_delta = true;
            for tc in tcs {
                let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                let entry = self.tool_calls.entry(idx).or_default();
                if let Some(id) = tc.get("id").and_then(Value::as_str) {
                    entry.0.push_str(id);
                }
                if let Some(name) = tc.pointer("/function/name").and_then(Value::as_str) {
                    entry.1.push_str(name);
                }
                if let Some(args) = tc.pointer("/function/arguments").and_then(Value::as_str) {
                    entry.2.push_str(args);
                }
            }
        }
        if let Some(c) = delta
            .get("content")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            self.content.push_str(c);
            if self.content.contains("<think>") {
                self.suppress_delta = true;
            }
            if !self.suppress_delta {
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::Delta {
                        text: c.to_string(),
                    },
                );
                self.emitted_delta = true;
            }
        }
    }

    fn finish_message(self) -> (Value, bool) {
        let mut msg = json!({
            "role": "assistant",
            "content": self.content,
        });
        if !self.reasoning.is_empty() {
            msg["reasoning_content"] = json!(self.reasoning);
        }
        if !self.tool_calls.is_empty() {
            let calls: Vec<Value> = self
                .tool_calls
                .into_iter()
                .map(|(idx, (id, name, arguments))| {
                    json!({
                        "id": if id.is_empty() { format!("call_{idx}") } else { id },
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": arguments,
                        }
                    })
                })
                .collect();
            msg["tool_calls"] = Value::Array(calls);
        }
        let streamed = self.emitted_delta && !self.suppress_delta;
        (msg, streamed)
    }
}

async fn consume_openai_sse_response(
    mut resp: reqwest::Response,
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
) -> Result<(Value, bool), String> {
    let mut acc = OpenAiSseAcc::default();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        buf.extend_from_slice(&chunk);
        for line in drain_sse_lines(&mut buf) {
            if let Some(payload) = line.strip_prefix("data:") {
                let data = payload.trim();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(data) {
                    acc.feed_data_json(val, stream_tx, thought_log, turn_started);
                }
            }
        }
    }
    flush_thought_buffer(
        &mut acc.thought_buf,
        stream_tx,
        thought_log,
        turn_started,
        true,
    );
    Ok(acc.finish_message())
}

#[derive(Default)]
struct AnthropicSseAcc {
    blocks: Vec<Value>,
    active_type: Option<String>,
    active_text: String,
    active_thinking: String,
    active_tool_id: String,
    active_tool_name: String,
    active_tool_json: String,
    thought_buf: String,
    saw_tool_use: bool,
    emitted_delta: bool,
}

impl AnthropicSseAcc {
    fn feed_data_json(
        &mut self,
        val: Value,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
        thought_log: &mut Vec<String>,
        turn_started: Instant,
    ) {
        let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
        match ev_type {
            "content_block_start" => {
                if let Some(cb) = val.get("content_block") {
                    let btype = cb.get("type").and_then(Value::as_str).unwrap_or("");
                    self.active_type = Some(btype.to_string());
                    self.active_text.clear();
                    self.active_thinking.clear();
                    self.active_tool_json.clear();
                    if btype == "tool_use" {
                        self.saw_tool_use = true;
                        self.active_tool_id = cb
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string();
                        self.active_tool_name = cb
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                    }
                }
            }
            "content_block_delta" => {
                if let Some(delta) = val.get("delta") {
                    match delta.get("type").and_then(Value::as_str).unwrap_or("") {
                        "text_delta" => {
                            if let Some(t) = delta.get("text").and_then(Value::as_str) {
                                self.active_text.push_str(t);
                                if !self.saw_tool_use && !t.is_empty() {
                                    emit_stream(
                                        stream_tx,
                                        AgentStreamEvent::Delta {
                                            text: t.to_string(),
                                        },
                                    );
                                    self.emitted_delta = true;
                                }
                            }
                        }
                        "thinking_delta" => {
                            if let Some(t) = delta.get("thinking").and_then(Value::as_str) {
                                self.active_thinking.push_str(t);
                                self.thought_buf.push_str(t);
                                flush_thought_buffer(
                                    &mut self.thought_buf,
                                    stream_tx,
                                    thought_log,
                                    turn_started,
                                    false,
                                );
                            }
                        }
                        "input_json_delta" => {
                            if let Some(p) = delta.get("partial_json").and_then(Value::as_str) {
                                self.active_tool_json.push_str(p);
                            }
                        }
                        _ => {}
                    }
                }
            }
            "content_block_stop" => {
                if let Some(btype) = self.active_type.take() {
                    match btype.as_str() {
                        "text" => {
                            self.blocks.push(json!({
                                "type": "text",
                                "text": self.active_text,
                            }));
                        }
                        "thinking" => {
                            self.blocks.push(json!({
                                "type": "thinking",
                                "thinking": self.active_thinking,
                            }));
                        }
                        "tool_use" => {
                            let input = serde_json::from_str::<Value>(&self.active_tool_json)
                                .unwrap_or_else(|_| json!({}));
                            self.blocks.push(json!({
                                "type": "tool_use",
                                "id": self.active_tool_id,
                                "name": self.active_tool_name,
                                "input": input,
                            }));
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
}

async fn consume_anthropic_sse_response(
    mut resp: reqwest::Response,
    stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    thought_log: &mut Vec<String>,
    turn_started: Instant,
) -> Result<(Vec<Value>, bool), String> {
    let mut acc = AnthropicSseAcc::default();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        buf.extend_from_slice(&chunk);
        for line in drain_sse_lines(&mut buf) {
            if let Some(payload) = line.strip_prefix("data:") {
                let data = payload.trim();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(data) {
                    acc.feed_data_json(val, stream_tx, thought_log, turn_started);
                }
            }
        }
    }
    flush_thought_buffer(
        &mut acc.thought_buf,
        stream_tx,
        thought_log,
        turn_started,
        true,
    );
    let streamed = acc.emitted_delta && !acc.saw_tool_use;
    Ok((acc.blocks, streamed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_result_error_detector_ignores_null_and_empty_error_fields() {
        assert!(!tool_result_has_error(
            &json!({ "ok": true, "error": null })
        ));
        assert!(!tool_result_has_error(&json!({ "ok": true, "error": "" })));
        assert!(!tool_result_has_error(
            &json!({ "ok": true, "error": "   " })
        ));
        assert!(!tool_result_has_error(&json!({ "ok": true })));
        assert!(tool_result_has_error(
            &json!({ "error": "NAS unavailable" })
        ));
        assert!(tool_result_has_error(&json!({ "error": true })));

        let ok_trace = build_trace_entry(
            "runbook_list",
            &json!({}),
            &json!({ "ok": true, "pages": [], "error": null }),
            4,
        );
        assert_eq!(ok_trace.get("status").and_then(Value::as_str), Some("ok"));

        let err_trace = build_trace_entry(
            "runbook_list",
            &json!({}),
            &json!({ "error": "permission denied" }),
            4,
        );
        assert_eq!(
            err_trace.get("status").and_then(Value::as_str),
            Some("error")
        );
    }

    #[test]
    fn persists_approved_tool_result_across_trace_workflow_and_guardrail_audit() {
        let mut traces = json!([
            {
                "tool": "runbook_upsert",
                "status": "pending_approval",
                "summary": "Update Runbook page",
                "result": { "pending_approval": true, "tool_name": "runbook_upsert" }
            },
            {
                "tool": "task_loop_summary",
                "status": "ok",
                "result": {
                    "steps": [
                        { "tool": "runbook_upsert", "status": "pending_approval", "summary": "Update Runbook page" }
                    ]
                }
            },
            {
                "tool": "guardrail_audit",
                "status": "ok",
                "result": {
                    "verdict": "approval_required",
                    "pending_approvals": 1,
                    "mutating_succeeded": 0
                }
            }
        ]);

        let changed = apply_approved_tool_result_to_traces(
            &mut traces,
            "runbook_upsert",
            Some(0),
            &json!({
                "ok": true,
                "slug": "troubleshooting-playbooks",
                "title": "Troubleshooting Playbooks",
                "summary": "Saved Runbook page"
            }),
        );
        assert!(changed);
        assert_eq!(traces[0]["status"], "ok");
        assert_eq!(traces[0]["result"]["ok"], true);
        assert_eq!(traces[1]["result"]["steps"][0]["status"], "ok");
        assert_eq!(traces[2]["result"]["verdict"], "verified_action");
        assert_eq!(traces[2]["result"]["pending_approvals"], 0);
        assert_eq!(traces[2]["result"]["mutating_succeeded"], 1);
    }

    #[test]
    fn gemini_openai_anthropic_sse_accumulators_stream_deltas_and_tools_cleanly() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let tx_opt = Some(tx);
        let mut thoughts = Vec::new();
        let now = Instant::now();

        // Gemini SSE
        let mut g = GeminiSseAcc::default();
        g.feed_data_json(
            json!({ "candidates": [{ "content": { "parts": [{ "thought": true, "text": "Checking lights.\n" }] } }] }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        g.feed_data_json(
            json!({ "candidates": [{ "content": { "parts": [{ "text": "Office lights " }] } }] }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        g.feed_data_json(
            json!({ "candidates": [{ "content": { "parts": [{ "text": "are off." }] } }] }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        assert!(g.emitted_delta);
        assert!(!g.saw_fn_call);
        assert_eq!(g.text_accum, "Office lights are off.");
        assert_eq!(thoughts.len(), 1);

        // OpenAI SSE tool call accumulation
        let mut o = OpenAiSseAcc::default();
        o.feed_data_json(
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "call_1", "function": { "name": "schedule_timer", "arguments": "{\"delay" } }] } }] }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        o.feed_data_json(
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "_minutes\":5}" } }] } }] }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        let (msg, streamed) = o.finish_message();
        assert!(!streamed);
        assert_eq!(msg["tool_calls"][0]["function"]["name"], "schedule_timer");
        assert_eq!(
            msg["tool_calls"][0]["function"]["arguments"],
            "{\"delay_minutes\":5}"
        );

        // Anthropic SSE text stream
        let mut a = AnthropicSseAcc::default();
        a.feed_data_json(
            json!({ "type": "content_block_start", "content_block": { "type": "text" } }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        a.feed_data_json(
            json!({ "type": "content_block_delta", "delta": { "type": "text_delta", "text": "All clear." } }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        a.feed_data_json(
            json!({ "type": "content_block_stop" }),
            &tx_opt,
            &mut thoughts,
            now,
        );
        assert!(a.emitted_delta);
        assert_eq!(a.blocks.len(), 1);
        assert_eq!(a.blocks[0]["text"], "All clear.");

        let mut delta_count = 0usize;
        while let Ok(ev) = rx.try_recv() {
            if matches!(ev, AgentStreamEvent::Delta { .. }) {
                delta_count += 1;
            }
        }
        assert_eq!(delta_count, 3);
    }

    #[test]
    fn extracts_focus_directives_cleanly() {
        assert_eq!(
            extract_focus_directive("@sre check loki errors"),
            (Some("sre"), "check loki errors")
        );
        assert_eq!(
            extract_focus_directive("@HOME dim bedroom lights"),
            (Some("home"), "dim bedroom lights")
        );
        assert_eq!(
            extract_focus_directive("@concise status?"),
            (Some("concise"), "status?")
        );
        assert_eq!(
            extract_focus_directive("normal question"),
            (None, "normal question")
        );
    }
}
