//! Auto-memory distillation, merge/reinforcement deduplication, and contradiction
//! superseding (`superseded` status + `supersedes` edge) for `POST /v1/ingest`.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::Arc;

use chrono::Utc;
use tokio::sync::Mutex;

use crate::embed::{MemoryModelClient, cosine_similarity};
use crate::markdown::{choose_unique_rel_path, content_sha256, sanitize_slug};
use crate::store::{
    MemoryStore, StoredNodeRow, load_active_nodes_sync, load_all_node_scopes_sync, upsert_edge_sync,
};
use crate::sync::{load_full_note, write_note_and_index};
use crate::types::{
    EdgeRelation, IngestCandidate, IngestRequest, IngestResponse, MemoryBankError,
    MemoryBankResult, MemoryNote, MemoryStatus, NoteLink, TrustTier,
};

/// Distills and ingests memories from a conversation turn or explicit candidate list.
pub async fn ingest_memories(
    vault_dir: &Path,
    store: &MemoryStore,
    models: &MemoryModelClient,
    vault_lock: &Arc<Mutex<()>>,
    req: &IngestRequest,
) -> MemoryBankResult<IngestResponse> {
    let default_scope = req
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("household")
        .to_string();

    let mut candidates = if !req.explicit_items.is_empty() {
        req.explicit_items.clone()
    } else {
        models
            .distill(
                &req.user_text,
                req.assistant_text.as_deref(),
                req.app_context.as_ref(),
                &default_scope,
            )
            .await
    };

    if candidates.is_empty() {
        return Ok(IngestResponse {
            created: Vec::new(),
            updated: Vec::new(),
            superseded: Vec::new(),
            edges_added: 0,
        });
    }

    // Enrich candidates with spatial context hints if absent.
    if let Some(ctx) = &req.app_context {
        for cand in &mut candidates {
            if !ctx.route.trim().is_empty() && !cand.routes.iter().any(|r| r == &ctx.route) {
                cand.routes.push(ctx.route.clone());
            }
            if let Some(ent) = &ctx.entity {
                if !ent.id.trim().is_empty() && !cand.entities.iter().any(|e| e == &ent.id) {
                    cand.entities.push(ent.id.clone());
                }
                if !ent.label.trim().is_empty() && !cand.entities.iter().any(|e| e == &ent.label) {
                    cand.entities.push(ent.label.clone());
                }
            }
        }
    }

    let _guard = vault_lock.lock().await;
    let mut created = Vec::new();
    let mut updated = Vec::new();
    let mut superseded = Vec::new();
    let mut edges_added = 0usize;

    for cand in candidates {
        let outcome = ingest_single_candidate(
            vault_dir,
            store,
            models,
            &cand,
            &default_scope,
            &req.user_text,
        )
        .await?;
        match outcome {
            IngestOutcome::Created { id, edges } => {
                created.push(id);
                edges_added += edges;
            }
            IngestOutcome::Updated { id, edges } => {
                updated.push(id);
                edges_added += edges;
            }
            IngestOutcome::Superseded {
                new_id,
                old_id,
                edges,
            } => {
                created.push(new_id);
                superseded.push(old_id);
                edges_added += edges;
            }
        }
    }

    Ok(IngestResponse {
        created,
        updated,
        superseded,
        edges_added,
    })
}

enum IngestOutcome {
    Created {
        id: String,
        edges: usize,
    },
    Updated {
        id: String,
        edges: usize,
    },
    Superseded {
        new_id: String,
        old_id: String,
        edges: usize,
    },
}

async fn choose_rel_path_blocking(
    vault_dir: &Path,
    dir_rel: &str,
    slug: &str,
    note_id: &str,
) -> MemoryBankResult<String> {
    let vault = vault_dir.to_path_buf();
    let dir = dir_rel.to_string();
    let sl = slug.to_string();
    let id = note_id.to_string();
    tokio::task::spawn_blocking(move || choose_unique_rel_path(&vault, &dir, &sl, &id, None))
        .await
        .map_err(|e| MemoryBankError::Join(e.to_string()))?
}

fn allocate_unique_id_and_slug(
    base_id: &str,
    base_slug: &str,
    all_node_scopes: &HashMap<String, String>,
    seed_material: &str,
) -> (String, String) {
    if !all_node_scopes.contains_key(base_id) {
        return (base_id.to_string(), base_slug.to_string());
    }
    loop {
        let suffix = &content_sha256(
            format!("{base_id}:{seed_material}:{}", uuid::Uuid::new_v4()).as_bytes(),
        )[..6];
        let cand_id = format!("{base_id}-{suffix}");
        if !all_node_scopes.contains_key(&cand_id) {
            return (cand_id, format!("{base_slug}-{suffix}"));
        }
    }
}

async fn ingest_single_candidate(
    vault_dir: &Path,
    store: &MemoryStore,
    models: &MemoryModelClient,
    cand: &IngestCandidate,
    default_scope: &str,
    raw_user_text: &str,
) -> MemoryBankResult<IngestOutcome> {
    let now = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let cand_scope = cand
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_scope)
        .to_string();

    let base_slug = sanitize_slug(&cand.title);
    let base_id = cand
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("{}:{base_slug}", cand.kind.id_prefix()));

    let cand_text = format!(
        "{}\n{}\n{}\n{}",
        cand.title,
        cand.tags.join(" "),
        cand.entities.join(" "),
        cand.content
    );
    let cand_embed = models.embed(&cand_text).await;

    let (active_nodes, all_node_scopes) = store
        .run(|conn| {
            Ok((
                load_active_nodes_sync(conn)?,
                load_all_node_scopes_sync(conn)?,
            ))
        })
        .await?;

    // Find best matching active/pinned node strictly within the exact same scope (`existing.scope == cand_scope`).
    let mut best_match: Option<(StoredNodeRow, f64, bool)> = None;
    for existing in active_nodes {
        if existing.scope != cand_scope {
            continue;
        }
        let id_match = existing.id == base_id;
        if !id_match && existing.kind != cand.kind {
            continue;
        }

        let sim = if existing.embedder_id == cand_embed.embedder_id
            && existing.embedding_dim == cand_embed.embedding_dim
            && let (Some(q), Some(n)) = (&cand_embed.remote_vec, &existing.embedding_vec)
        {
            cosine_similarity(q, n)
        } else {
            cosine_similarity(&cand_embed.local_vec, &existing.local_embedding_vec)
        };

        let same_subject = id_match || shares_subject(&existing, cand);
        let contradiction = is_contradiction(&existing, cand, raw_user_text, sim, same_subject);

        if id_match || contradiction || sim >= 0.84 {
            let take = match &best_match {
                None => true,
                Some((_, best_sim, best_id)) => (id_match && !*best_id) || sim > *best_sim,
            };
            if take {
                best_match = Some((existing, sim, id_match));
            }
        }
    }

    if let Some((existing_row, sim, id_match)) = best_match {
        let protected = existing_row.pinned
            || existing_row.authoritative
            || existing_row.status == MemoryStatus::Pinned;
        let same_subject = id_match || shares_subject(&existing_row, cand);
        let mut contradiction =
            is_contradiction(&existing_row, cand, raw_user_text, sim, same_subject);

        // Protected (pinned/authoritative) notes must NEVER have differing text appended or overwritten.
        let new_body_trimmed = cand.content.trim();
        if protected
            && !new_body_trimmed.is_empty()
            && !existing_row
                .body
                .trim()
                .to_ascii_lowercase()
                .contains(&new_body_trimmed.to_ascii_lowercase())
        {
            contradiction = true;
        }

        if contradiction {
            let (new_id, new_slug) = if protected {
                allocate_unique_id_and_slug(
                    &format!("{base_id}-draft"),
                    &format!("{base_slug}-draft"),
                    &all_node_scopes,
                    &cand.content,
                )
            } else {
                allocate_unique_id_and_slug(&base_id, &base_slug, &all_node_scopes, &cand.content)
            };
            let rel_path =
                choose_rel_path_blocking(vault_dir, cand.kind.dir_name(), &new_slug, &new_id)
                    .await?;

            let mut links = cand.links.clone();
            if protected {
                links.push(NoteLink {
                    target: existing_row.id.clone(),
                    rel: EdgeRelation::Mentions,
                    weight: 1.0,
                });
            } else {
                links.push(NoteLink {
                    target: existing_row.id.clone(),
                    rel: EdgeRelation::Supersedes,
                    weight: 1.2,
                });
            }

            let new_note = MemoryNote {
                id: new_id.clone(),
                rel_path,
                title: cand.title.clone(),
                kind: cand.kind,
                status: if !protected && cand.pinned.unwrap_or(false) {
                    MemoryStatus::Pinned
                } else {
                    MemoryStatus::Active
                },
                trust_tier: if protected {
                    TrustTier::AgentDraft
                } else {
                    cand.trust_tier.unwrap_or(TrustTier::Verified)
                },
                salience: cand.salience.unwrap_or(0.78).clamp(0.0, 1.0),
                confidence: cand.confidence.unwrap_or(0.88).clamp(0.0, 1.0),
                access_count: 0,
                pinned: if protected {
                    false
                } else {
                    cand.pinned.unwrap_or(false)
                },
                authoritative: if protected {
                    false
                } else {
                    cand.authoritative.unwrap_or(false)
                },
                scope: cand_scope,
                tags: dedup_strings(&cand.tags),
                entities: dedup_strings(&cand.entities),
                routes: dedup_strings(&cand.routes),
                pointer_uri: cand.pointer_uri.clone(),
                superseded_by: None,
                archive_reason: None,
                archived_at: None,
                last_accessed_at: Some(now.clone()),
                last_decayed_at: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                links,
                body: new_body_trimmed.to_string(),
                extra: Default::default(),
            };

            if protected {
                write_note_and_index(vault_dir, store, models, &new_note).await?;
                return Ok(IngestOutcome::Created {
                    id: new_id,
                    edges: new_note.links.len(),
                });
            }

            // Mark old note superseded (YAML frontmatter + SQLite + remove from FTS5).
            let mut old_note = load_full_note(vault_dir, store, &existing_row.id)
                .await?
                .unwrap_or_else(|| existing_row.to_memory_note(Vec::new()));
            old_note.status = MemoryStatus::Superseded;
            old_note.superseded_by = Some(new_id.clone());
            old_note.updated_at = now.clone();

            write_note_and_index(vault_dir, store, models, &old_note).await?;
            write_note_and_index(vault_dir, store, models, &new_note).await?;

            // Also record explicit contradiction provenance edge.
            let n_id = new_id.clone();
            let o_id = old_note.id.clone();
            let ts = now.clone();
            store
                .run(move |conn| {
                    upsert_edge_sync(
                        conn,
                        &n_id,
                        &o_id,
                        EdgeRelation::Supersedes,
                        1.2,
                        "contradiction",
                        &ts,
                    )
                })
                .await?;

            return Ok(IngestOutcome::Superseded {
                new_id,
                old_id: old_note.id,
                edges: new_note.links.len(),
            });
        }

        // Reinforce / merge into existing note instead of creating a duplicate.
        let mut merged = load_full_note(vault_dir, store, &existing_row.id)
            .await?
            .unwrap_or_else(|| existing_row.to_memory_note(Vec::new()));

        if !protected
            && !new_body_trimmed.is_empty()
            && !merged
                .body
                .to_ascii_lowercase()
                .contains(&new_body_trimmed.to_ascii_lowercase())
        {
            if merged.body.trim().is_empty() {
                merged.body = new_body_trimmed.to_string();
            } else {
                merged.body = format!("{}\n\n{}", merged.body.trim(), new_body_trimmed);
            }
        }
        merged.tags = merge_vec(&merged.tags, &cand.tags);
        merged.entities = merge_vec(&merged.entities, &cand.entities);
        merged.routes = merge_vec(&merged.routes, &cand.routes);
        if merged.pointer_uri.is_none() && cand.pointer_uri.is_some() {
            merged.pointer_uri = cand.pointer_uri.clone();
        }
        let mut added_links = 0usize;
        for link in &cand.links {
            if !merged
                .links
                .iter()
                .any(|l| l.target == link.target && l.rel == link.rel)
            {
                merged.links.push(link.clone());
                added_links += 1;
            }
        }
        if cand.pinned.unwrap_or(false) {
            merged.pinned = true;
            merged.status = MemoryStatus::Pinned;
        }
        merged.confidence = (merged.confidence + 0.05).min(0.99);
        merged.salience = (merged.salience + 0.08).min(1.0);
        merged.updated_at = now;

        write_note_and_index(vault_dir, store, models, &merged).await?;
        return Ok(IngestOutcome::Updated {
            id: merged.id,
            edges: added_links,
        });
    }

    // Create brand-new note, avoiding ID/path collisions across all scopes and archived/superseded rows.
    let (final_id, final_slug) = allocate_unique_id_and_slug(
        &base_id,
        &base_slug,
        &all_node_scopes,
        &format!("{cand_scope}:{}", cand.content),
    );
    let rel_path =
        choose_rel_path_blocking(vault_dir, cand.kind.dir_name(), &final_slug, &final_id).await?;
    let pinned = cand.pinned.unwrap_or(false);
    let new_note = MemoryNote {
        id: final_id.clone(),
        rel_path,
        title: cand.title.clone(),
        kind: cand.kind,
        status: if pinned {
            MemoryStatus::Pinned
        } else {
            MemoryStatus::Active
        },
        trust_tier: cand.trust_tier.unwrap_or(TrustTier::Observed),
        salience: cand.salience.unwrap_or(0.72).clamp(0.0, 1.0),
        confidence: cand.confidence.unwrap_or(0.84).clamp(0.0, 1.0),
        access_count: 0,
        pinned,
        authoritative: cand.authoritative.unwrap_or(false),
        scope: cand_scope,
        tags: dedup_strings(&cand.tags),
        entities: dedup_strings(&cand.entities),
        routes: dedup_strings(&cand.routes),
        pointer_uri: cand.pointer_uri.clone(),
        superseded_by: None,
        archive_reason: None,
        archived_at: None,
        last_accessed_at: Some(now.clone()),
        last_decayed_at: None,
        created_at: now.clone(),
        updated_at: now,
        links: cand.links.clone(),
        body: cand.content.trim().to_string(),
        extra: Default::default(),
    };

    write_note_and_index(vault_dir, store, models, &new_note).await?;
    Ok(IngestOutcome::Created {
        id: final_id,
        edges: new_note.links.len(),
    })
}

fn shares_subject(existing: &StoredNodeRow, cand: &IngestCandidate) -> bool {
    let existing_title = existing.title.to_ascii_lowercase();
    let cand_title = cand.title.to_ascii_lowercase();
    if existing_title == cand_title {
        return true;
    }

    let existing_entities: BTreeSet<String> = existing
        .entities
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let cand_entities: BTreeSet<String> = cand
        .entities
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let shared_entity = existing_entities
        .intersection(&cand_entities)
        .next()
        .is_some();

    let key_predicates = [
        "filter size",
        "thermostat setpoint",
        "setpoint",
        "model",
        "serial",
        "ip",
        "port",
        "password",
        "schedule",
        "voltage",
        "amperage",
    ];
    let ex_all = format!("{existing_title} {}", existing.body.to_ascii_lowercase());
    let ca_all = format!("{cand_title} {}", cand.content.to_ascii_lowercase());

    let shared_predicate = key_predicates
        .iter()
        .any(|p| ex_all.contains(p) && ca_all.contains(p));

    if shared_predicate
        && (shared_entity || title_token_overlap(&existing_title, &cand_title) >= 0.4)
    {
        return true;
    }

    title_token_overlap(&existing_title, &cand_title) >= 0.65 && shared_entity
}

fn is_contradiction(
    existing: &StoredNodeRow,
    cand: &IngestCandidate,
    raw_user_text: &str,
    sim: f64,
    same_subject: bool,
) -> bool {
    if !same_subject && sim < 0.72 {
        return false;
    }

    let old_lower = existing.body.trim().to_ascii_lowercase();
    let new_lower = cand.content.trim().to_ascii_lowercase();
    if old_lower == new_lower {
        return false;
    }

    let raw_lower = raw_user_text.to_ascii_lowercase();
    let correction_cue = new_lower.contains("actually")
        || new_lower.contains("changed to")
        || new_lower.contains("replaced with")
        || new_lower.contains("no longer")
        || new_lower.contains("instead of")
        || raw_lower.contains("actually")
        || raw_lower.contains("changed to")
        || raw_lower.contains("replaced with")
        || raw_lower.contains("no longer");

    let old_nums = extract_concrete_value_tokens(&old_lower);
    let new_nums = extract_concrete_value_tokens(&new_lower);
    let conflicting_numbers = !old_nums.is_empty() && !new_nums.is_empty() && old_nums != new_nums;

    let conflicting_predicate_values = has_conflicting_predicate_values(&old_lower, &new_lower);

    let negation_flip = (has_negation(&old_lower) != has_negation(&new_lower)) && same_subject;

    same_subject
        && (conflicting_numbers || conflicting_predicate_values || correction_cue || negation_flip)
}

fn has_conflicting_predicate_values(old_lower: &str, new_lower: &str) -> bool {
    const SEPARATORS: [&str; 9] = [
        " changed to ",
        " replaced with ",
        " is ",
        " are ",
        " was ",
        " were ",
        " uses ",
        ": ",
        " = ",
    ];

    for sep in SEPARATORS {
        if let (Some((old_lhs, old_rhs)), Some((new_lhs, new_rhs))) =
            (old_lower.split_once(sep), new_lower.split_once(sep))
            && title_token_overlap(old_lhs, new_lhs) >= 0.5
        {
            let old_vals = normalized_value_tokens(old_rhs);
            let new_vals = normalized_value_tokens(new_rhs);
            if !old_vals.is_empty() && !new_vals.is_empty() && old_vals != new_vals {
                return true;
            }
        }
    }
    false
}

fn normalized_value_tokens(rhs: &str) -> BTreeSet<String> {
    rhs.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_' && c != '.')
        .map(|s| s.trim_matches('.'))
        .filter(|s| {
            !s.is_empty()
                && !matches!(
                    *s,
                    "a" | "an" | "the" | "to" | "for" | "with" | "and" | "or"
                )
        })
        .map(ToString::to_string)
        .collect()
}

fn extract_concrete_value_tokens(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != ':')
        .filter(|tok| !tok.is_empty() && tok.chars().any(|c| c.is_ascii_digit()))
        .map(ToString::to_string)
        .collect()
}

fn has_negation(text: &str) -> bool {
    let padded = format!(" {text} ");
    padded.contains(" not ")
        || padded.contains(" never ")
        || padded.contains(" disabled ")
        || padded.contains(" off ")
        || padded.contains(" false ")
}

fn title_token_overlap(a: &str, b: &str) -> f64 {
    let sa: BTreeSet<&str> = a.split_whitespace().filter(|w| w.len() >= 2).collect();
    let sb: BTreeSet<&str> = b.split_whitespace().filter(|w| w.len() >= 2).collect();
    if sa.is_empty() || sb.is_empty() {
        return 0.0;
    }
    let inter = sa.intersection(&sb).count() as f64;
    let union = sa.union(&sb).count() as f64;
    inter / union
}

fn dedup_strings(items: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !out.iter().any(|x: &String| x.eq_ignore_ascii_case(trimmed)) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn merge_vec(existing: &[String], incoming: &[String]) -> Vec<String> {
    let mut out = existing.to_vec();
    for item in incoming {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(trimmed)) {
            out.push(trimmed.to_string());
        }
    }
    out
}
