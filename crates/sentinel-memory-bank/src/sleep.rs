//! Nightly sleep-cycle maintenance (`3:15 AM` scheduler + on-demand execution),
//! idempotent adaptive salience decay, safe atomic archiving (never deletes),
//! recall/co-occurrence strengthening, and archive restore/pin operations.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Local, Timelike, Utc};
use diesel::Connection;
use diesel::RunQueryDsl;
use diesel::sql_types::{Double, Text};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::config::validate_hh_mm;
use crate::markdown::{
    choose_unique_rel_path, move_and_write_note_file, parse_note_markdown,
    render_sleep_cycle_digest, resolve_contained_path, sanitize_slug, write_note_file,
    write_sleep_cycle_digest,
};
use crate::store::{
    MemoryStore, StoredNodeRow, has_maintenance_run_for_date_sync, insert_maintenance_run_sync,
    list_maintenance_runs_sync, load_all_edges_sync, load_all_nodes_sync,
    load_recall_logs_since_sync, sync_fts_for_node_sync, upsert_edge_sync,
};
use crate::sync::{load_full_note, refresh_vault_index_sync};
use crate::types::{
    ArchivedItemSummary, EdgeRelation, MaintenanceRunRecord, MemoryBankError, MemoryBankResult,
    MemoryKind, MemoryNote, MemoryStatus, SleepCycleReport, SleepCycleRequest, TrustTier,
    scope_allows,
};

/// Executes a sleep-cycle pass (strengthening, idempotent decay, safe archiving, digest).
///
/// When `req.dry_run == Some(true)`, performs **zero** SQLite writes, Markdown moves/writes,
/// `maintenance_runs` inserts, or `_index.md` updates.
pub async fn run_sleep_cycle(
    vault_dir: &Path,
    store: &MemoryStore,
    vault_lock: &Arc<Mutex<()>>,
    req: &SleepCycleRequest,
) -> MemoryBankResult<SleepCycleReport> {
    let dry_run = req.dry_run.unwrap_or(false);
    let trigger_source = req
        .trigger_source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual")
        .to_string();

    let _guard = vault_lock.lock().await;
    let vault = vault_dir.to_path_buf();
    let now_utc = Utc::now();
    let now_iso = now_utc.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let local_now = Local::now();
    let run_date = local_now.format("%Y-%m-%d").to_string();
    let archive_month = local_now.format("%Y-%m").to_string();
    let digest_rel_path = format!("maintenance/{run_date}-sleep-cycle.md");
    let run_id = uuid::Uuid::new_v4().to_string();

    store
        .run(move |conn| {
            let mut nodes = load_all_nodes_sync(conn)?;
            let existing_edges = load_all_edges_sync(conn)?;
            let recent_runs = list_maintenance_runs_sync(conn, 1)?;
            let since_iso = recent_runs
                .first()
                .map(|r| r.created_at.clone())
                .unwrap_or_else(|| {
                    (now_utc - chrono::Duration::hours(24))
                        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
                });
            let recall_logs = load_recall_logs_since_sync(conn, &since_iso)?;

            // 1. Recall log review: count hot nodes (>=2 recalls) & top-5 co-occurrence pairs.
            let mut recall_counts: HashMap<String, usize> = HashMap::new();
            let mut pair_counts: HashMap<(String, String), usize> = HashMap::new();
            for log in &recall_logs {
                for id in &log.recalled_ids {
                    *recall_counts.entry(id.clone()).or_insert(0) += 1;
                }
                let top5: Vec<&str> = log
                    .recalled_ids
                    .iter()
                    .take(5)
                    .map(String::as_str)
                    .collect();
                for i in 0..top5.len() {
                    for j in (i + 1)..top5.len() {
                        let (a, b) = if top5[i] <= top5[j] {
                            (top5[i].to_string(), top5[j].to_string())
                        } else {
                            (top5[j].to_string(), top5[i].to_string())
                        };
                        if a != b {
                            *pair_counts.entry((a, b)).or_insert(0) += 1;
                        }
                    }
                }
            }

            let existing_edge_weights: HashMap<(String, String, EdgeRelation), f64> =
                existing_edges
                    .iter()
                    .map(|e| {
                        (
                            (e.source_id.clone(), e.target_id.clone(), e.relation),
                            e.weight,
                        )
                    })
                    .collect();

            let active_ids: std::collections::HashSet<String> = nodes
                .iter()
                .filter(|n| n.status.is_active_for_recall())
                .map(|n| n.id.clone())
                .collect();

            let mut strengthened_count = 0usize;
            let mut decayed_count = 0usize;
            let mut reviewed_count = 0usize;
            let mut archived_items: Vec<ArchivedItemSummary> = Vec::new();
            let mut modified_notes: Vec<(String, MemoryNote, bool)> = Vec::new(); // (old_rel_path, note, moved)

            for node in &mut nodes {
                if node.status == MemoryStatus::Archived {
                    continue;
                }
                reviewed_count += 1;
                let mut changed = false;
                let mut new_salience = node.salience;
                let mut new_decayed_at = node.last_decayed_at.clone();

                // Hot-node strengthening
                if node.status.is_active_for_recall()
                    && recall_counts.get(&node.id).copied().unwrap_or(0) >= 2
                {
                    let bumped = (new_salience + 0.05).min(1.0);
                    if (bumped - new_salience).abs() > 1e-6 {
                        new_salience = bumped;
                        strengthened_count += 1;
                        changed = true;
                    }
                }

                // Idempotent adaptive salience decay
                let is_immune =
                    node.pinned || node.authoritative || node.status == MemoryStatus::Pinned;
                if !is_immune
                    && node.status == MemoryStatus::Active
                    && let Some(decayed) = compute_idempotent_decay(node, now_utc, &run_date)
                {
                    if decayed < new_salience {
                        new_salience = decayed;
                        decayed_count += 1;
                    }
                    new_decayed_at = Some(now_iso.clone());
                    changed = true;
                }

                // Check safe-archiving eligibility
                let archive_reason = check_archive_eligibility(node, new_salience, now_utc);

                if archive_reason.is_some() || changed {
                    let mut note = load_note_from_disk_or_row(&vault, node)?;
                    note.salience = new_salience;
                    note.last_decayed_at = new_decayed_at.clone();
                    note.updated_at = now_iso.clone();

                    if let Some(reason) = archive_reason {
                        let old_rel = note.rel_path.clone();
                        let slug = Path::new(&old_rel)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .map(sanitize_slug)
                            .unwrap_or_else(|| sanitize_slug(&note.title));
                        let archive_dir_rel = format!("archive/{archive_month}");
                        let new_rel = if dry_run {
                            format!("{archive_dir_rel}/{slug}.md")
                        } else {
                            choose_unique_rel_path(
                                &vault,
                                &archive_dir_rel,
                                &slug,
                                &note.id,
                                Some(&old_rel),
                            )?
                        };
                        note.status = MemoryStatus::Archived;
                        note.archive_reason = Some(reason.clone());
                        note.archived_at = Some(now_iso.clone());
                        note.rel_path = new_rel.clone();

                        archived_items.push(ArchivedItemSummary {
                            id: note.id.clone(),
                            title: note.title.clone(),
                            kind: note.kind,
                            salience: new_salience,
                            archive_reason: reason,
                            archived_at: now_iso.clone(),
                            rel_path: new_rel,
                        });
                        modified_notes.push((old_rel, note, true));
                    } else {
                        let old_rel = note.rel_path.clone();
                        modified_notes.push((old_rel, note, false));
                    }
                }
            }

            // Count / apply co_recalled_with edges between active nodes
            let mut valid_pairs: Vec<((String, String), f64)> = Vec::new();
            for ((a, b), count) in pair_counts {
                if active_ids.contains(&a) && active_ids.contains(&b) {
                    let prev_w = existing_edge_weights
                        .get(&(a.clone(), b.clone(), EdgeRelation::CoRecalledWith))
                        .copied()
                        .unwrap_or(0.85);
                    let next_w = (prev_w + 0.15 * (count as f64)).min(5.0);
                    valid_pairs.push(((a, b), next_w));
                }
            }
            let edges_reinforced = valid_pairs.len();

            let summary_markdown = render_sleep_cycle_digest(
                &run_date,
                &trigger_source,
                reviewed_count,
                strengthened_count,
                decayed_count,
                edges_reinforced,
                &archived_items,
            );

            let report = SleepCycleReport {
                run_id: run_id.clone(),
                run_date: run_date.clone(),
                trigger_source: trigger_source.clone(),
                dry_run,
                reviewed_count,
                strengthened_count,
                decayed_count,
                archived_count: archived_items.len(),
                edges_reinforced,
                digest_rel_path: digest_rel_path.clone(),
                summary_markdown: summary_markdown.clone(),
                archived_items: archived_items.clone(),
            };

            if dry_run {
                return Ok(report);
            }

            // Apply all mutations atomically (Markdown files first, then SQLite transaction).
            let mut persisted_hashes: Vec<(MemoryNote, String)> =
                Vec::with_capacity(modified_notes.len());
            for (old_rel, note, moved) in modified_notes {
                let hash = if moved {
                    move_and_write_note_file(&vault, &old_rel, &note)?
                } else {
                    write_note_file(&vault, &note)?
                };
                persisted_hashes.push((note, hash));
            }

            let archived_ids: Vec<String> = archived_items.iter().map(|i| i.id.clone()).collect();
            let run_record = MaintenanceRunRecord {
                id: run_id,
                run_date,
                trigger_source,
                reviewed_count,
                strengthened_count,
                decayed_count,
                archived_count: archived_items.len(),
                edges_reinforced,
                digest_rel_path,
                summary_markdown,
                archived_ids,
                created_at: now_iso.clone(),
            };

            conn.transaction::<_, MemoryBankError, _>(|tx| {
                for (note, hash) in &persisted_hashes {
                    diesel::sql_query(
                        "UPDATE memory_nodes
                         SET rel_path = ?1,
                             status = ?2,
                             salience = ?3,
                             archive_reason = ?4,
                             archived_at = ?5,
                             last_decayed_at = ?6,
                             content_hash = ?7,
                             updated_at = ?8
                         WHERE id = ?9",
                    )
                    .bind::<Text, _>(&note.rel_path)
                    .bind::<Text, _>(note.status.as_str())
                    .bind::<Double, _>(note.salience)
                    .bind::<diesel::sql_types::Nullable<Text>, _>(&note.archive_reason)
                    .bind::<diesel::sql_types::Nullable<Text>, _>(&note.archived_at)
                    .bind::<diesel::sql_types::Nullable<Text>, _>(&note.last_decayed_at)
                    .bind::<Text, _>(hash)
                    .bind::<Text, _>(&note.updated_at)
                    .bind::<Text, _>(&note.id)
                    .execute(tx)?;

                    sync_fts_for_node_sync(tx, note)?;
                }

                for ((a, b), weight) in &valid_pairs {
                    upsert_edge_sync(
                        tx,
                        a,
                        b,
                        EdgeRelation::CoRecalledWith,
                        *weight,
                        "co_recall",
                        &now_iso,
                    )?;
                }

                insert_maintenance_run_sync(tx, &run_record)?;
                Ok(())
            })?;

            write_sleep_cycle_digest(&vault, &report)?;
            refresh_vault_index_sync(&vault, conn)?;

            Ok(report)
        })
        .await
}

/// Restores an archived (or superseded) note back to active (or pinned) status,
/// moving its Markdown file back to `<kind_dir>/<slug>.md` and re-indexing FTS5.
pub async fn restore_note(
    vault_dir: &Path,
    store: &MemoryStore,
    vault_lock: &Arc<Mutex<()>>,
    id: &str,
    pin: bool,
    caller_scope: Option<&str>,
) -> MemoryBankResult<MemoryNote> {
    let _guard = vault_lock.lock().await;
    let mut note = load_full_note(vault_dir, store, id)
        .await?
        .ok_or_else(|| MemoryBankError::NotFound(id.to_string()))?;

    if !scope_allows(&note.scope, caller_scope) {
        return Err(MemoryBankError::Forbidden(format!(
            "scope cannot restore '{id}'"
        )));
    }

    let now_iso = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let old_rel = note.rel_path.clone();
    let slug = Path::new(&old_rel)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_slug)
        .unwrap_or_else(|| sanitize_slug(&note.title));

    let vault = vault_dir.to_path_buf();

    note.status = if pin || note.pinned {
        MemoryStatus::Pinned
    } else {
        MemoryStatus::Active
    };
    if pin {
        note.pinned = true;
    }
    note.salience = note.salience.max(0.55);
    note.archive_reason = None;
    note.archived_at = None;
    note.superseded_by = None;
    note.last_accessed_at = Some(now_iso.clone());
    note.last_decayed_at = Some(now_iso.clone());
    note.updated_at = now_iso;

    let note_template = note.clone();
    store
        .run(move |conn| {
            let mut note_for_apply = note_template;
            let target_rel = if old_rel.starts_with("archive/") {
                choose_unique_rel_path(
                    &vault,
                    note_for_apply.kind.dir_name(),
                    &slug,
                    &note_for_apply.id,
                    Some(&old_rel),
                )?
            } else {
                old_rel.clone()
            };
            note_for_apply.rel_path = target_rel;

            let hash = move_and_write_note_file(&vault, &old_rel, &note_for_apply)?;
            conn.transaction::<_, MemoryBankError, _>(|tx| {
                diesel::sql_query(
                    "UPDATE memory_nodes
                     SET rel_path = ?1,
                         status = ?2,
                         pinned = ?3,
                         salience = ?4,
                         archive_reason = NULL,
                         archived_at = NULL,
                         superseded_by = NULL,
                         content_hash = ?5,
                         last_accessed_at = ?6,
                         last_decayed_at = ?7,
                         updated_at = ?8
                     WHERE id = ?9",
                )
                .bind::<Text, _>(&note_for_apply.rel_path)
                .bind::<Text, _>(note_for_apply.status.as_str())
                .bind::<diesel::sql_types::Integer, _>(i32::from(note_for_apply.pinned))
                .bind::<Double, _>(note_for_apply.salience)
                .bind::<Text, _>(&hash)
                .bind::<diesel::sql_types::Nullable<Text>, _>(&note_for_apply.last_accessed_at)
                .bind::<diesel::sql_types::Nullable<Text>, _>(&note_for_apply.last_decayed_at)
                .bind::<Text, _>(&note_for_apply.updated_at)
                .bind::<Text, _>(&note_for_apply.id)
                .execute(tx)?;

                sync_fts_for_node_sync(tx, &note_for_apply)?;
                Ok(())
            })?;
            refresh_vault_index_sync(&vault, conn)?;
            Ok(note_for_apply)
        })
        .await
}

/// Pins or unpins a note; if pinning an archived note, atomically restores it from `archive/`.
pub async fn pin_note(
    vault_dir: &Path,
    store: &MemoryStore,
    vault_lock: &Arc<Mutex<()>>,
    id: &str,
    pinned: bool,
    caller_scope: Option<&str>,
) -> MemoryBankResult<MemoryNote> {
    {
        let note_opt = load_full_note(vault_dir, store, id).await?;
        let Some(existing) = note_opt else {
            return Err(MemoryBankError::NotFound(id.to_string()));
        };
        if !scope_allows(&existing.scope, caller_scope) {
            return Err(MemoryBankError::Forbidden(format!(
                "scope cannot modify pin for '{id}'"
            )));
        }
        if pinned && existing.status == MemoryStatus::Archived {
            return restore_note(vault_dir, store, vault_lock, id, true, caller_scope).await;
        }
    }

    let _guard = vault_lock.lock().await;
    let mut note = load_full_note(vault_dir, store, id)
        .await?
        .ok_or_else(|| MemoryBankError::NotFound(id.to_string()))?;

    if !scope_allows(&note.scope, caller_scope) {
        return Err(MemoryBankError::Forbidden(format!(
            "scope cannot modify pin for '{id}'"
        )));
    }

    let now_iso = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    note.pinned = pinned;
    if note.status != MemoryStatus::Archived && note.status != MemoryStatus::Superseded {
        note.status = if pinned {
            MemoryStatus::Pinned
        } else {
            MemoryStatus::Active
        };
    }
    if pinned {
        note.salience = note.salience.max(0.75);
    }
    note.updated_at = now_iso;

    let vault = vault_dir.to_path_buf();
    let note_for_apply = note.clone();
    store
        .run(move |conn| {
            let hash = write_note_file(&vault, &note_for_apply)?;
            conn.transaction::<_, MemoryBankError, _>(|tx| {
                diesel::sql_query(
                    "UPDATE memory_nodes
                     SET status = ?1,
                         pinned = ?2,
                         salience = ?3,
                         content_hash = ?4,
                         updated_at = ?5
                     WHERE id = ?6",
                )
                .bind::<Text, _>(note_for_apply.status.as_str())
                .bind::<diesel::sql_types::Integer, _>(i32::from(note_for_apply.pinned))
                .bind::<Double, _>(note_for_apply.salience)
                .bind::<Text, _>(&hash)
                .bind::<Text, _>(&note_for_apply.updated_at)
                .bind::<Text, _>(&note_for_apply.id)
                .execute(tx)?;

                sync_fts_for_node_sync(tx, &note_for_apply)?;
                Ok(())
            })?;
            refresh_vault_index_sync(&vault, conn)?;
            Ok(())
        })
        .await?;

    Ok(note)
}

/// Spawns the background nightly sleep-cycle scheduler checking every 30s for the configured local time (`03:15`).
pub fn spawn_sleep_scheduler(
    vault_dir: PathBuf,
    store: MemoryStore,
    vault_lock: Arc<Mutex<()>>,
    sleep_time: String,
    shutdown: CancellationToken,
) -> tokio::task::JoinHandle<()> {
    let (target_hour, target_min) = validate_hh_mm(&sleep_time).unwrap_or((3, 15));
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => {
                    tracing::info!("memory bank sleep scheduler shutting down");
                    break;
                }
                _ = interval.tick() => {
                    let now_local = Local::now();
                    if now_local.hour() == target_hour && now_local.minute() == target_min {
                        let run_date = now_local.format("%Y-%m-%d").to_string();
                        let run_date_check = run_date.clone();
                        let already_ran = store
                            .run(move |conn| has_maintenance_run_for_date_sync(conn, &run_date_check))
                            .await
                            .unwrap_or(true);
                        if !already_ran {
                            tracing::info!(run_date = %run_date, "starting scheduled nightly memory bank sleep cycle");
                            let req = SleepCycleRequest {
                                dry_run: Some(false),
                                trigger_source: Some("scheduler".to_string()),
                            };
                            if let Err(err) = run_sleep_cycle(&vault_dir, &store, &vault_lock, &req).await {
                                tracing::error!(error = %err, "scheduled memory bank sleep cycle failed");
                            }
                        }
                    }
                }
            }
        }
    })
}

fn compute_idempotent_decay(
    node: &StoredNodeRow,
    now_utc: DateTime<Utc>,
    today_date: &str,
) -> Option<f64> {
    if let Some(last_decayed) = node.last_decayed_at.as_deref()
        && let Ok(parsed) = DateTime::parse_from_rfc3339(last_decayed)
    {
        let decayed_local_date = parsed.with_timezone(&Local).format("%Y-%m-%d").to_string();
        if decayed_local_date == today_date {
            return None;
        }
    }

    let created_ts = parse_ts(&node.created_at).unwrap_or(now_utc);
    let access_ts = node
        .last_accessed_at
        .as_deref()
        .and_then(parse_ts)
        .unwrap_or(created_ts);
    let access_origin = access_ts.max(created_ts);

    let (grace_days, rate_per_day) = match node.kind {
        MemoryKind::Episode => (2.0, 0.08),
        MemoryKind::Fact => (7.0, 0.025),
        MemoryKind::Procedure | MemoryKind::Entity | MemoryKind::Pointer => (14.0, 0.008),
    };

    let inactive_days =
        (now_utc.signed_duration_since(access_origin).num_seconds() as f64).max(0.0) / 86_400.0;
    if inactive_days <= grace_days {
        return None;
    }

    let decayed_ts = node.last_decayed_at.as_deref().and_then(parse_ts);
    let baseline = match decayed_ts {
        Some(d) => access_origin.max(d),
        None => access_origin,
    };

    let delta_days =
        (now_utc.signed_duration_since(baseline).num_seconds() as f64).max(0.0) / 86_400.0;
    if delta_days < 1.0 {
        return None;
    }

    // Never decay for days inside the grace window.
    let grace_end = access_origin + chrono::Duration::seconds((grace_days * 86_400.0) as i64);
    let effective_start = baseline.max(grace_end);
    let undecayed_days =
        (now_utc.signed_duration_since(effective_start).num_seconds() as f64).max(0.0) / 86_400.0;
    if undecayed_days < 1.0 {
        return None;
    }

    let next_salience = (node.salience - rate_per_day * undecayed_days).clamp(0.0, 1.0);
    Some(next_salience)
}

fn check_archive_eligibility(
    node: &StoredNodeRow,
    effective_salience: f64,
    now_utc: DateTime<Utc>,
) -> Option<String> {
    if node.pinned || node.authoritative || node.status == MemoryStatus::Pinned {
        return None;
    }
    if node.status == MemoryStatus::Superseded {
        let target = node.superseded_by.as_deref().unwrap_or("unknown");
        return Some(format!("superseded_by:{target}"));
    }
    if effective_salience < 0.20 {
        return Some("low_salience_decay".to_string());
    }

    let created_ts = parse_ts(&node.created_at).unwrap_or(now_utc);
    let age_days =
        (now_utc.signed_duration_since(created_ts).num_seconds() as f64).max(0.0) / 86_400.0;

    if node.kind == MemoryKind::Episode
        && age_days > 30.0
        && node.access_count == 0
        && effective_salience < 0.35
    {
        return Some("stale_episode".to_string());
    }

    if node.body.trim().chars().count() < 12
        && node.trust_tier == TrustTier::Unverified
        && node.access_count == 0
        && age_days > 3.0
    {
        return Some("noise_low_signal".to_string());
    }

    None
}

fn parse_ts(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

fn load_note_from_disk_or_row(
    vault_dir: &Path,
    row: &StoredNodeRow,
) -> MemoryBankResult<MemoryNote> {
    let abs = resolve_contained_path(vault_dir, &row.rel_path)?;
    if abs.exists()
        && let Ok(raw) = std::fs::read_to_string(&abs)
        && let Ok(note) = parse_note_markdown(&row.rel_path, &raw, None)
    {
        return Ok(note);
    }
    Ok(row.to_memory_note(Vec::new()))
}
