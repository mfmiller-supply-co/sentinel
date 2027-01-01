//! Bi-directional synchronization between the Obsidian/Git Markdown vault and the SQLite WAL index.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

use diesel::Connection;

use crate::embed::{EmbeddingBundle, MemoryModelClient, encode_f32_le};
use crate::markdown::{
    ScannedVaultFile, content_sha256, parse_note_markdown, resolve_contained_path,
    scan_vault_markdown_files, serialize_note_markdown, write_note_file, write_vault_index,
};
use crate::store::{
    MemoryStore, StoredNodeRow, delete_node_sync, list_maintenance_runs_sync, load_all_nodes_sync,
    replace_explicit_edges_sync, upsert_node_sync,
};
use crate::types::{MemoryBankError, MemoryBankResult, MemoryNote, ReindexReport};

/// Reads the full [`MemoryNote`] from its Markdown file on disk (preserving `extra` YAML keys),
/// falling back to the SQLite row if the file cannot be read.
pub async fn load_full_note(
    vault_dir: &Path,
    store: &MemoryStore,
    id: &str,
) -> MemoryBankResult<Option<MemoryNote>> {
    let id_owned = id.to_string();
    let row_opt = store
        .run(move |conn| crate::store::get_node_sync(conn, &id_owned))
        .await?;
    let Some(row) = row_opt else {
        return Ok(None);
    };

    let vault = vault_dir.to_path_buf();
    let rel_path = row.rel_path.clone();
    let id_for_links = row.id.clone();

    let disk_note = tokio::task::spawn_blocking(move || -> MemoryBankResult<Option<MemoryNote>> {
        let abs = resolve_contained_path(&vault, &rel_path)?;
        if !abs.exists() {
            return Ok(None);
        }
        let raw = std::fs::read_to_string(&abs)?;
        let note = parse_note_markdown(&rel_path, &raw, None)?;
        Ok(Some(note))
    })
    .await
    .map_err(|e| MemoryBankError::Join(e.to_string()))??;

    if let Some(note) = disk_note {
        return Ok(Some(note));
    }

    let links = store
        .run(move |conn| crate::store::load_outgoing_links_sync(conn, &id_for_links))
        .await?;
    Ok(Some(row.to_memory_note(links)))
}

/// Persists a note to Markdown first (canonical source of truth), then updates SQLite, FTS5, edges, and `_index.md`.
/// Caller MUST hold `vault_lock`.
pub async fn write_note_and_index(
    vault_dir: &Path,
    store: &MemoryStore,
    models: &MemoryModelClient,
    note: &MemoryNote,
) -> MemoryBankResult<()> {
    let embed_text = format!(
        "{}\n{}\n{}\n{}",
        note.title,
        note.tags.join(" "),
        note.entities.join(" "),
        note.body
    );
    let embed = models.embed(&embed_text).await;

    let vault = vault_dir.to_path_buf();
    let note_clone = note.clone();

    store
        .run(move |conn| {
            let hash = write_note_file(&vault, &note_clone)?;
            conn.transaction::<_, MemoryBankError, _>(|tx| {
                upsert_node_sync(tx, &note_clone, &hash, &embed)?;
                replace_explicit_edges_sync(
                    tx,
                    &note_clone.id,
                    &note_clone.links,
                    &note_clone.updated_at,
                )?;
                Ok(())
            })?;
            refresh_vault_index_sync(&vault, conn)?;
            Ok(())
        })
        .await
}

/// Regenerates `_index.md` from current SQLite state on a blocking thread.
pub fn refresh_vault_index_sync(
    vault_dir: &Path,
    conn: &mut diesel::SqliteConnection,
) -> MemoryBankResult<()> {
    let rows = load_all_nodes_sync(conn)?;
    let notes: Vec<MemoryNote> = rows
        .into_iter()
        .map(|r| r.to_memory_note(Vec::new()))
        .collect();
    let runs = list_maintenance_runs_sync(conn, 1)?;
    let latest_sleep = runs.first().map(|r| {
        (
            r.run_date.as_str(),
            r.digest_rel_path.as_str(),
            r.archived_count,
        )
    });
    write_vault_index(vault_dir, &notes, latest_sleep)
}

/// Performs a full bi-directional scan & reconciliation between the Markdown vault and SQLite WAL index.
/// Caller MUST hold `vault_lock`.
pub async fn sync_vault_to_sqlite(
    vault_dir: &Path,
    store: &MemoryStore,
    models: &MemoryModelClient,
    force: bool,
) -> MemoryBankResult<ReindexReport> {
    let started = Instant::now();
    let vault = vault_dir.to_path_buf();

    let scanned = tokio::task::spawn_blocking(move || scan_vault_markdown_files(&vault))
        .await
        .map_err(|e| MemoryBankError::Join(e.to_string()))??;

    let existing_rows = store.run(load_all_nodes_sync).await?;
    let existing_by_id: HashMap<String, StoredNodeRow> = existing_rows
        .into_iter()
        .map(|r| (r.id.clone(), r))
        .collect();

    let mut seen_ids: HashSet<String> = HashSet::with_capacity(scanned.len());
    let mut inserted = 0usize;
    let mut updated = 0usize;
    let mut moved = 0usize;
    let mut unchanged = 0usize;

    enum PendingAction {
        Upsert {
            file: ScannedVaultFile,
            embed: EmbeddingBundle,
            rewrite_disk: bool,
        },
        MoveOnly {
            file: ScannedVaultFile,
            existing: Box<StoredNodeRow>,
            rewrite_disk: bool,
        },
    }

    let mut actions: Vec<PendingAction> = Vec::new();

    for mut file in scanned {
        let id = file.note.id.clone();
        seen_ids.insert(id.clone());

        let needs_disk_sync = match existing_by_id.get(&id) {
            Some(prev) if prev.rel_path != file.rel_path => {
                (file.rel_path.starts_with("archive/") && prev.status != file.note.status)
                    || (prev.rel_path.starts_with("archive/")
                        && !file.rel_path.starts_with("archive/")
                        && prev.status != file.note.status)
            }
            None if file.rel_path.starts_with("archive/") => {
                file.note.archive_reason.as_deref() == Some("manual_archive_move")
                    && serialize_note_markdown(&file.note)
                        .map(|md| content_sha256(md.as_bytes()) != file.content_hash)
                        .unwrap_or(false)
            }
            _ => false,
        };

        match existing_by_id.get(&id) {
            None => {
                inserted += 1;
                let embed = embed_note(models, &file.note).await;
                actions.push(PendingAction::Upsert {
                    file,
                    embed,
                    rewrite_disk: needs_disk_sync,
                });
            }
            Some(prev) => {
                let path_changed = prev.rel_path != file.rel_path;
                let hash_changed = prev.content_hash != file.content_hash;
                if path_changed {
                    moved += 1;
                }
                if force || hash_changed || (path_changed && prev.status != file.note.status) {
                    if !path_changed || hash_changed {
                        updated += 1;
                    }
                    let embed = embed_note(models, &file.note).await;
                    actions.push(PendingAction::Upsert {
                        file,
                        embed,
                        rewrite_disk: needs_disk_sync,
                    });
                } else if path_changed {
                    file.note.status = prev.status;
                    actions.push(PendingAction::MoveOnly {
                        file,
                        existing: Box::new(prev.clone()),
                        rewrite_disk: needs_disk_sync,
                    });
                } else {
                    unchanged += 1;
                }
            }
        }
    }

    let pruned_ids: Vec<String> = existing_by_id
        .keys()
        .filter(|id| !seen_ids.contains(*id))
        .cloned()
        .collect();
    let pruned = pruned_ids.len();
    let scanned_files = seen_ids.len();

    let vault_apply = vault_dir.to_path_buf();
    store
        .run(move |conn| {
            conn.transaction::<_, MemoryBankError, _>(|tx| {
                for id in &pruned_ids {
                    delete_node_sync(tx, id)?;
                }

                let mut edges_to_sync: Vec<(String, Vec<crate::types::NoteLink>, String)> =
                    Vec::new();

                // Pass 1: upsert all nodes before inserting foreign-key-constrained edges.
                for action in actions {
                    match action {
                        PendingAction::Upsert {
                            file,
                            embed,
                            rewrite_disk,
                        } => {
                            let final_hash = if rewrite_disk {
                                write_note_file(&vault_apply, &file.note)?
                            } else {
                                file.content_hash
                            };
                            upsert_node_sync(tx, &file.note, &final_hash, &embed)?;
                            edges_to_sync.push((
                                file.note.id,
                                file.note.links,
                                file.note.updated_at,
                            ));
                        }
                        PendingAction::MoveOnly {
                            file,
                            existing,
                            rewrite_disk,
                        } => {
                            let final_hash = if rewrite_disk {
                                write_note_file(&vault_apply, &file.note)?
                            } else {
                                file.content_hash
                            };
                            let reuse_embed = EmbeddingBundle {
                                embedder_id: existing.embedder_id,
                                embedding_dim: existing.embedding_dim,
                                remote_vec: existing.embedding_vec,
                                local_vec: existing.local_embedding_vec,
                            };
                            // Avoid unused encode warning; reuse existing embeddings directly.
                            let _ = encode_f32_le(&reuse_embed.local_vec);
                            upsert_node_sync(tx, &file.note, &final_hash, &reuse_embed)?;
                            edges_to_sync.push((
                                file.note.id,
                                file.note.links,
                                file.note.updated_at,
                            ));
                        }
                    }
                }

                // Pass 2: upsert explicit edges now that all target nodes are present.
                for (source_id, links, updated_at) in edges_to_sync {
                    replace_explicit_edges_sync(tx, &source_id, &links, &updated_at)?;
                }

                Ok(())
            })?;

            refresh_vault_index_sync(&vault_apply, conn)?;
            Ok(())
        })
        .await?;

    Ok(ReindexReport {
        scanned_files,
        inserted,
        updated,
        moved,
        pruned,
        unchanged,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

async fn embed_note(models: &MemoryModelClient, note: &MemoryNote) -> EmbeddingBundle {
    let text = format!(
        "{}\n{}\n{}\n{}",
        note.title,
        note.tags.join(" "),
        note.entities.join(" "),
        note.body
    );
    models.embed(&text).await
}
