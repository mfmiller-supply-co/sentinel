//! Ribosome / Librarian layer: active-only hybrid retrieval, 1–2 hop graph traversal,
//! smart pointer resolution, near-duplicate collapsing, token-budgeted `<memory_bank>` XML
//! dossier folding, and recall reinforcement.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use diesel::Connection;
use diesel::RunQueryDsl;
use diesel::sql_types::{BigInt, Double, Text};
use tokio::sync::Mutex;

use crate::embed::{MemoryModelClient, cosine_similarity};
use crate::markdown::{parse_note_markdown, resolve_contained_path, write_note_file};
use crate::store::{
    MemoryStore, StoredNodeRow, estimate_tokens, insert_recall_log_sync, load_active_nodes_sync,
    load_all_edges_sync, query_fts_scores_sync,
};
use crate::types::{
    AssembleRequest, AssembleResponse, AssembledCitation, EdgeRelation, MemoryBankError,
    MemoryBankResult, MemoryEdge, MemoryStatus, PointerResolver, SmartPointer, scope_allows,
    truncate_chars,
};

struct ScoredCandidate {
    node: StoredNodeRow,
    score: f64,
    hop: u8,
}

/// Executes Ribosome / Librarian context assembly for a prompt and optional spatial context.
pub async fn assemble_context(
    vault_dir: &Path,
    store: &MemoryStore,
    models: &MemoryModelClient,
    pointer_resolver: &dyn PointerResolver,
    vault_lock: &Arc<Mutex<()>>,
    req: &AssembleRequest,
) -> MemoryBankResult<AssembleResponse> {
    let token_budget = req.token_budget.unwrap_or(1200).clamp(200, 6000);
    let max_hops = req.max_hops.unwrap_or(2).clamp(1, 2);
    let limit = req.limit.unwrap_or(12).clamp(1, 30);

    let combined_query = build_combined_query(req);
    let query_embed = models.embed(&combined_query).await;

    let query_for_fts = combined_query.clone();
    let (active_nodes, all_edges, fts_scores) = store
        .run(move |conn| {
            let nodes = load_active_nodes_sync(conn)?;
            let edges = load_all_edges_sync(conn)?;
            let fts = query_fts_scores_sync(conn, &query_for_fts, 80)?;
            Ok((nodes, edges, fts))
        })
        .await?;

    let now = Utc::now();
    let caller_scope = req.scope.as_deref();

    let visible_nodes: Vec<StoredNodeRow> = active_nodes
        .into_iter()
        .filter(|n| n.status.is_active_for_recall() && scope_allows(&n.scope, caller_scope))
        .collect();

    let node_map: HashMap<String, StoredNodeRow> = visible_nodes
        .iter()
        .map(|n| (n.id.clone(), n.clone()))
        .collect();

    // 1. Score all active & visible candidate nodes.
    let mut scored_map: HashMap<String, ScoredCandidate> = HashMap::new();
    let mut seed_candidates: Vec<(String, f64, bool)> = Vec::new();

    for node in visible_nodes {
        let vec_sim = if node.embedder_id == query_embed.embedder_id
            && node.embedding_dim == query_embed.embedding_dim
            && let (Some(q_vec), Some(n_vec)) = (&query_embed.remote_vec, &node.embedding_vec)
        {
            cosine_similarity(q_vec, n_vec)
        } else {
            cosine_similarity(&query_embed.local_vec, &node.local_embedding_vec)
        };

        let fts_score = fts_scores.get(&node.id).copied().unwrap_or(0.0);
        let spatial_boost = compute_spatial_boost(&node, req);
        let spatial_hit = spatial_boost > 0.0;

        let base_relevance = 0.50 * vec_sim + 0.30 * fts_score + 0.20 * spatial_boost.min(1.0);
        let recency_factor = compute_recency_factor(&node, now);
        let trust_weight = node.trust_tier.weight();
        let salience_factor = if node.pinned || node.status == MemoryStatus::Pinned {
            1.20
        } else {
            (0.5 + 0.5 * node.salience).clamp(0.35, 1.20)
        };

        let final_score = base_relevance * salience_factor * recency_factor * trust_weight;
        if final_score > 0.02 || spatial_hit {
            seed_candidates.push((node.id.clone(), final_score, spatial_hit));
            scored_map.insert(
                node.id.clone(),
                ScoredCandidate {
                    node,
                    score: final_score,
                    hop: 0,
                },
            );
        }
    }

    seed_candidates.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    // 2. Take top K=5 seeds (with score > 0.08 or spatial match) and traverse 1..=max_hops graph edges.
    let seeds: Vec<(String, f64)> = seed_candidates
        .into_iter()
        .filter(|(_, score, spatial)| *score > 0.08 || *spatial)
        .take(5)
        .map(|(id, score, _)| (id, score))
        .collect();

    let adj = build_adjacency(&all_edges);
    let mut frontier: Vec<(String, f64, u8)> = seeds
        .iter()
        .map(|(id, score)| (id.clone(), *score, 0))
        .collect();
    let mut visited_best: HashMap<String, f64> = seeds.iter().cloned().collect();

    for hop in 1..=max_hops {
        let mut next_frontier = Vec::new();
        for (parent_id, parent_score, prev_hop) in &frontier {
            if *prev_hop != hop - 1 {
                continue;
            }
            let Some(neighbors) = adj.get(parent_id) else {
                continue;
            };
            for (nbr_id, edge_weight) in neighbors {
                let Some(nbr_node) = node_map.get(nbr_id) else {
                    continue;
                };
                if !nbr_node.status.is_active_for_recall() {
                    continue;
                }
                let propagated =
                    parent_score * edge_weight.clamp(0.1, 1.5) * 0.55_f64.powi(i32::from(hop));
                if propagated < 0.03 {
                    continue;
                }
                let best_prev = visited_best.get(nbr_id).copied().unwrap_or(0.0);
                if propagated > best_prev {
                    visited_best.insert(nbr_id.clone(), propagated);
                    next_frontier.push((nbr_id.clone(), propagated, hop));
                }
                scored_map
                    .entry(nbr_id.clone())
                    .and_modify(|existing| {
                        if propagated > existing.score {
                            existing.score = propagated;
                            existing.hop = existing.hop.min(hop);
                        }
                    })
                    .or_insert_with(|| ScoredCandidate {
                        node: nbr_node.clone(),
                        score: propagated,
                        hop,
                    });
            }
        }
        frontier = next_frontier;
    }

    // 3. Sort and collapse near-duplicate bodies (Jaccard or local vector cosine >= 0.90).
    let mut ranked: Vec<ScoredCandidate> = scored_map.into_values().collect();
    ranked.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.node.pinned.cmp(&a.node.pinned))
            .then_with(|| a.hop.cmp(&b.hop))
            .then_with(|| a.node.id.cmp(&b.node.id))
    });

    let mut deduped: Vec<ScoredCandidate> = Vec::with_capacity(limit);
    for cand in ranked {
        let is_dup = deduped
            .iter()
            .any(|kept| kept.node.id == cand.node.id || is_near_duplicate(&kept.node, &cand.node));
        if is_dup {
            continue;
        }
        deduped.push(cand);
        if deduped.len() >= limit {
            break;
        }
    }

    // 4. Resolve smart pointers (capped at 4).
    let mut pointers: Vec<SmartPointer> = Vec::new();
    let mut seen_uris: HashSet<String> = HashSet::new();
    for cand in &deduped {
        if pointers.len() >= 4 {
            break;
        }
        if let Some(uri) = cand
            .node
            .pointer_uri
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            && seen_uris.insert(uri.to_string())
        {
            let resolved = pointer_resolver.resolve(uri).await;
            pointers.push(SmartPointer {
                uri: uri.to_string(),
                note_id: cand.node.id.clone(),
                title: resolved
                    .as_ref()
                    .map(|r| r.title.clone())
                    .unwrap_or_else(|| cand.node.title.clone()),
                rel_path: cand.node.rel_path.clone(),
                resolved_summary: resolved
                    .as_ref()
                    .map(|r| r.summary.clone())
                    .or_else(|| Some(truncate_chars(&cand.node.body, 180))),
                resolved_route: resolved
                    .as_ref()
                    .and_then(|r| r.route.clone())
                    .or_else(|| cand.node.routes.first().cloned()),
                metadata: resolved.map(|r| r.metadata).unwrap_or_default(),
            });
        }
    }

    // 5. Fold into token-budgeted <memory_bank> XML dossier.
    let (dossier, included_items, included_pointers, tokens_used) =
        fold_dossier_xml(req, &deduped, &pointers, token_budget);

    // 6. Log recall telemetry and reinforce salience under vault_lock.
    let recall_log_id = uuid::Uuid::new_v4().to_string();
    let now_iso = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let direct_ids: Vec<String> = included_items
        .iter()
        .filter(|i| i.hop == 0)
        .map(|i| i.id.clone())
        .collect();
    let all_recalled_ids: Vec<String> = included_items.iter().map(|i| i.id.clone()).collect();
    let pointer_uris: Vec<String> = included_pointers.iter().map(|p| p.uri.clone()).collect();

    let log_id_clone = recall_log_id.clone();
    let log_query = req.query.clone();
    let log_route = req.app_context.as_ref().map(|c| c.route.clone());
    let log_entity = req
        .app_context
        .as_ref()
        .and_then(|c| c.entity.as_ref().map(|e| e.id.clone()));
    let recalled_for_log = all_recalled_ids.clone();
    let now_for_log = now_iso.clone();

    store
        .run(move |conn| {
            insert_recall_log_sync(
                conn,
                &log_id_clone,
                &log_query,
                log_route.as_deref(),
                log_entity.as_deref(),
                &recalled_for_log,
                &pointer_uris,
                token_budget,
                tokens_used,
                &now_for_log,
            )
        })
        .await?;

    let reinforce_ids = if direct_ids.is_empty() {
        all_recalled_ids
    } else {
        direct_ids
    };
    if !reinforce_ids.is_empty() {
        reinforce_recalled_notes(vault_dir, store, vault_lock, &reinforce_ids, &now_iso).await?;
    }

    Ok(AssembleResponse {
        dossier,
        items: included_items,
        pointers: included_pointers,
        tokens_used,
        token_budget,
        recall_log_id,
    })
}

fn build_combined_query(req: &AssembleRequest) -> String {
    let mut parts = vec![req.query.trim().to_string()];
    if let Some(ctx) = &req.app_context {
        if !ctx.page_label.trim().is_empty() {
            parts.push(ctx.page_label.trim().to_string());
        }
        if !ctx.route.trim().is_empty() {
            parts.push(ctx.route.trim().to_string());
        }
        if let Some(ent) = &ctx.entity {
            parts.push(ent.id.clone());
            parts.push(ent.label.clone());
            if let Some(sub) = &ent.subtitle {
                parts.push(sub.clone());
            }
        }
    }
    for ent in &req.active_entities {
        if !ent.trim().is_empty() {
            parts.push(ent.trim().to_string());
        }
    }
    parts.join(" ")
}

fn compute_spatial_boost(node: &StoredNodeRow, req: &AssembleRequest) -> f64 {
    let mut boost = 0.0f64;
    let mut entity_tokens: Vec<String> = req
        .active_entities
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    if let Some(ctx) = &req.app_context {
        let route_lower = ctx.route.trim().to_ascii_lowercase();
        if !route_lower.is_empty()
            && node.routes.iter().any(|r| {
                let rl = r.trim().to_ascii_lowercase();
                !rl.is_empty()
                    && (rl == route_lower
                        || route_lower.starts_with(&rl)
                        || rl.starts_with(&route_lower))
            })
        {
            boost += 0.35;
        }
        if let Some(ent) = &ctx.entity {
            let id_l = ent.id.trim().to_ascii_lowercase();
            let lbl_l = ent.label.trim().to_ascii_lowercase();
            if !id_l.is_empty() {
                entity_tokens.push(id_l);
            }
            if !lbl_l.is_empty() {
                entity_tokens.push(lbl_l);
            }
        }
    }

    if !entity_tokens.is_empty() {
        let title_l = node.title.to_ascii_lowercase();
        let ptr_l = node
            .pointer_uri
            .as_deref()
            .unwrap_or("")
            .to_ascii_lowercase();
        let entities_l: Vec<String> = node
            .entities
            .iter()
            .map(|e| e.trim().to_ascii_lowercase())
            .collect();

        let matched = entity_tokens.iter().any(|tok| {
            entities_l
                .iter()
                .any(|ne| ne == tok || ne.contains(tok) || tok.contains(ne))
                || title_l.contains(tok)
                || (!ptr_l.is_empty() && ptr_l.contains(tok))
        });
        if matched {
            boost += 0.45;
        }
    }

    boost
}

fn compute_recency_factor(node: &StoredNodeRow, now: DateTime<Utc>) -> f64 {
    if node.pinned || node.status == MemoryStatus::Pinned {
        return 1.0;
    }
    let ts_str = node
        .last_accessed_at
        .as_deref()
        .unwrap_or(node.updated_at.as_str());
    let Ok(parsed) = DateTime::parse_from_rfc3339(ts_str) else {
        return 0.85;
    };
    let days = (now
        .signed_duration_since(parsed.with_timezone(&Utc))
        .num_seconds() as f64)
        .max(0.0)
        / 86_400.0;
    (-days / 45.0).exp().clamp(0.45, 1.0)
}

fn build_adjacency(edges: &[MemoryEdge]) -> HashMap<String, Vec<(String, f64)>> {
    let mut adj: HashMap<String, Vec<(String, f64)>> = HashMap::new();
    for e in edges {
        if e.relation == EdgeRelation::Supersedes {
            continue;
        }
        adj.entry(e.source_id.clone())
            .or_default()
            .push((e.target_id.clone(), e.weight));
        // Traverse undirected connectivity for associative knowledge edges.
        adj.entry(e.target_id.clone())
            .or_default()
            .push((e.source_id.clone(), e.weight * 0.9));
    }
    adj
}

fn is_near_duplicate(a: &StoredNodeRow, b: &StoredNodeRow) -> bool {
    if cosine_similarity(&a.local_embedding_vec, &b.local_embedding_vec) >= 0.90 {
        return true;
    }
    let tokens_a: HashSet<String> = a
        .body
        .split_whitespace()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let tokens_b: HashSet<String> = b
        .body
        .split_whitespace()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    if tokens_a.is_empty() || tokens_b.is_empty() {
        return false;
    }
    let intersection = tokens_a.intersection(&tokens_b).count() as f64;
    let union = tokens_a.union(&tokens_b).count() as f64;
    (intersection / union) >= 0.90
}

fn fold_dossier_xml(
    req: &AssembleRequest,
    ranked: &[ScoredCandidate],
    pointers: &[SmartPointer],
    token_budget: usize,
) -> (String, Vec<AssembledCitation>, Vec<SmartPointer>, usize) {
    let spatial_line = if let Some(ctx) = &req.app_context {
        let entity_attr = ctx
            .entity
            .as_ref()
            .map(|e| format!("{} ({})", e.id, e.label))
            .unwrap_or_else(|| "none".to_string());
        format!(
            "  <spatial_focus route=\"{}\" entity=\"{}\" />\n",
            xml_escape(&ctx.route),
            xml_escape(&entity_attr)
        )
    } else {
        String::new()
    };

    let close_tag = "</memory_bank>";
    // Reserve conservative header + closing tag overhead (~32 tokens).
    let mut running_tokens = estimate_tokens(
        "<memory_bank assembled=\"99\" pointers=\"9\" budget=\"6000\" used=\"6000\">\n</memory_bank>",
    ) + if spatial_line.is_empty() {
        0
    } else {
        estimate_tokens(&spatial_line)
    };

    let mut memory_blocks: Vec<String> = Vec::new();
    let mut included_items: Vec<AssembledCitation> = Vec::new();

    for cand in ranked {
        if running_tokens >= token_budget {
            break;
        }
        let remaining_tokens = token_budget.saturating_sub(running_tokens);
        if remaining_tokens < 24 {
            break;
        }

        let open_tag = format!(
            "  <memory id=\"{}\" kind=\"{}\" status=\"{}\" trust=\"{}\" score=\"{:.2}\" citation=\"{}\">\n",
            xml_escape(&cand.node.id),
            cand.node.kind,
            cand.node.status,
            cand.node.trust_tier,
            cand.score,
            xml_escape(&cand.node.rel_path)
        );
        let close_mem = "\n  </memory>\n";
        let wrapper_tokens = estimate_tokens(&open_tag) + estimate_tokens(close_mem);
        if wrapper_tokens + 6 > remaining_tokens {
            continue;
        }

        let avail_body_tokens = remaining_tokens - wrapper_tokens;
        let max_body_chars = avail_body_tokens * 4;
        let raw_content = format!("{}: {}", cand.node.title, cand.node.body.trim());
        let snippet = truncate_chars(&raw_content, max_body_chars);
        let escaped_body = xml_escape(&snippet);
        let block = format!("{open_tag}    {escaped_body}{close_mem}");
        let block_tokens = estimate_tokens(&block);

        if running_tokens + block_tokens > token_budget {
            continue;
        }

        running_tokens += block_tokens;
        memory_blocks.push(block);
        included_items.push(AssembledCitation {
            id: cand.node.id.clone(),
            title: cand.node.title.clone(),
            kind: cand.node.kind,
            status: cand.node.status,
            trust_tier: cand.node.trust_tier,
            rel_path: cand.node.rel_path.clone(),
            pointer_uri: cand.node.pointer_uri.clone(),
            score: (cand.score * 1000.0).round() / 1000.0,
            snippet,
            hop: cand.hop,
        });
    }

    let mut pointer_blocks: Vec<String> = Vec::new();
    let mut included_pointers: Vec<SmartPointer> = Vec::new();
    for ptr in pointers {
        let remaining_tokens = token_budget.saturating_sub(running_tokens);
        if remaining_tokens < 20 {
            break;
        }
        let summary = ptr
            .resolved_summary
            .as_deref()
            .unwrap_or(ptr.title.as_str());
        let open_tag = format!(
            "  <pointer uri=\"{}\" title=\"{}\" citation=\"{}\">\n",
            xml_escape(&ptr.uri),
            xml_escape(&ptr.title),
            xml_escape(&ptr.rel_path)
        );
        let close_ptr = "\n  </pointer>\n";
        let wrapper_tokens = estimate_tokens(&open_tag) + estimate_tokens(close_ptr);
        if wrapper_tokens + 4 > remaining_tokens {
            continue;
        }
        let avail_chars = (remaining_tokens - wrapper_tokens) * 4;
        let truncated = truncate_chars(summary, avail_chars);
        let block = format!("{open_tag}    {}{close_ptr}", xml_escape(&truncated));
        let block_tokens = estimate_tokens(&block);
        if running_tokens + block_tokens > token_budget {
            continue;
        }
        running_tokens += block_tokens;
        pointer_blocks.push(block);
        included_pointers.push(ptr.clone());
    }

    let mut body = String::new();
    body.push_str(&spatial_line);
    for b in &memory_blocks {
        body.push_str(b);
    }
    for b in &pointer_blocks {
        body.push_str(b);
    }

    let provisional = format!(
        "<memory_bank assembled=\"{}\" pointers=\"{}\" budget=\"{token_budget}\" used=\"0\">\n{body}{close_tag}",
        included_items.len(),
        included_pointers.len()
    );
    let mut tokens_used = estimate_tokens(&provisional).min(token_budget);
    let mut dossier = format!(
        "<memory_bank assembled=\"{}\" pointers=\"{}\" budget=\"{token_budget}\" used=\"{tokens_used}\">\n{body}{close_tag}",
        included_items.len(),
        included_pointers.len()
    );

    // Ensure replacing used="0" with actual digit count never exceeds token_budget.
    while estimate_tokens(&dossier) > token_budget {
        if !pointer_blocks.is_empty() {
            pointer_blocks.pop();
            included_pointers.pop();
        } else if !memory_blocks.is_empty() {
            memory_blocks.pop();
            included_items.pop();
        } else {
            break;
        }
        body.clear();
        body.push_str(&spatial_line);
        for b in &memory_blocks {
            body.push_str(b);
        }
        for b in &pointer_blocks {
            body.push_str(b);
        }
        let next_prov = format!(
            "<memory_bank assembled=\"{}\" pointers=\"{}\" budget=\"{token_budget}\" used=\"0\">\n{body}{close_tag}",
            included_items.len(),
            included_pointers.len()
        );
        tokens_used = estimate_tokens(&next_prov).min(token_budget);
        dossier = format!(
            "<memory_bank assembled=\"{}\" pointers=\"{}\" budget=\"{token_budget}\" used=\"{tokens_used}\">\n{body}{close_tag}",
            included_items.len(),
            included_pointers.len()
        );
    }
    tokens_used = estimate_tokens(&dossier).min(token_budget);

    (dossier, included_items, included_pointers, tokens_used)
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

async fn reinforce_recalled_notes(
    vault_dir: &Path,
    store: &MemoryStore,
    vault_lock: &Arc<Mutex<()>>,
    ids: &[String],
    now_iso: &str,
) -> MemoryBankResult<()> {
    let _guard = vault_lock.lock().await;
    let vault = vault_dir.to_path_buf();
    let ids_owned: Vec<String> = ids.iter().take(8).cloned().collect();
    let now_owned = now_iso.to_string();

    store
        .run(move |conn| {
            conn.transaction::<_, MemoryBankError, _>(|tx| {
                for id in &ids_owned {
                    let Some(row) = crate::store::get_node_sync(tx, id)? else {
                        continue;
                    };
                    let new_access = row.access_count + 1;
                    let new_salience = (row.salience + 0.04).min(1.0);

                    // Update YAML frontmatter atomically if file exists on disk.
                    let abs = resolve_contained_path(&vault, &row.rel_path)?;
                    let mut new_hash = row.content_hash.clone();
                    if abs.exists()
                        && let Ok(raw) = std::fs::read_to_string(&abs)
                        && let Ok(mut note) = parse_note_markdown(&row.rel_path, &raw, None)
                    {
                        note.access_count = new_access;
                        note.salience = new_salience;
                        note.last_accessed_at = Some(now_owned.clone());
                        new_hash = write_note_file(&vault, &note)?;
                    }

                    diesel::sql_query(
                        "UPDATE memory_nodes
                         SET access_count = ?1, salience = ?2, last_accessed_at = ?3, content_hash = ?4
                         WHERE id = ?5",
                    )
                    .bind::<BigInt, _>(new_access)
                    .bind::<Double, _>(new_salience)
                    .bind::<Text, _>(&now_owned)
                    .bind::<Text, _>(&new_hash)
                    .bind::<Text, _>(id)
                    .execute(tx)?;
                }
                Ok(())
            })
        })
        .await
}
