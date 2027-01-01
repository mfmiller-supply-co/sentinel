//! Obsidian/Git-friendly Markdown + YAML frontmatter vault parser, serializer,
//! path containment validator, atomic file writer, and `_index.md` generator.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::types::{
    ArchivedItemSummary, MemoryBankError, MemoryBankResult, MemoryKind, MemoryNote, MemoryStatus,
    NoteLink, SleepCycleReport, TrustTier, truncate_chars,
};

/// Canonical YAML frontmatter schema for a Memory Bank Markdown file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryFrontmatter {
    /// Stable canonical identifier (e.g. `"fact:furnace-air-filter"`).
    #[serde(default)]
    pub id: String,
    /// Human-readable title.
    #[serde(default)]
    pub title: String,
    /// Classification kind.
    #[serde(default)]
    pub kind: MemoryKind,
    /// Lifecycle status.
    #[serde(default)]
    pub status: MemoryStatus,
    /// Trust tier.
    #[serde(default)]
    pub trust_tier: TrustTier,
    /// Salience in `[0.0, 1.0]`.
    #[serde(default = "default_salience")]
    pub salience: f64,
    /// Confidence in `[0.0, 1.0]`.
    #[serde(default = "default_confidence")]
    pub confidence: f64,
    /// Number of times assembled into prompt context.
    #[serde(default)]
    pub access_count: i64,
    /// Pinned against decay and archiving.
    #[serde(default)]
    pub pinned: bool,
    /// Authoritative source-of-record flag.
    #[serde(default)]
    pub authoritative: bool,
    /// Scope (`"household"` or `"actor:<uuid>"`).
    #[serde(default = "default_scope")]
    pub scope: String,
    /// Topic tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Referenced entities.
    #[serde(default)]
    pub entities: Vec<String>,
    /// Associated UI routes.
    #[serde(default)]
    pub routes: Vec<String>,
    /// Smart pointer URI when `kind == Pointer`.
    #[serde(default)]
    pub pointer_uri: Option<String>,
    /// Superseding note ID when `status == Superseded`.
    #[serde(default)]
    pub superseded_by: Option<String>,
    /// Exact archive reason when `status == Archived`.
    #[serde(default)]
    pub archive_reason: Option<String>,
    /// RFC3339 archive timestamp.
    #[serde(default)]
    pub archived_at: Option<String>,
    /// RFC3339 last recall timestamp.
    #[serde(default)]
    pub last_accessed_at: Option<String>,
    /// RFC3339 last sleep-cycle decay timestamp.
    #[serde(default)]
    pub last_decayed_at: Option<String>,
    /// RFC3339 creation timestamp.
    #[serde(default)]
    pub created_at: String,
    /// RFC3339 update timestamp.
    #[serde(default)]
    pub updated_at: String,
    /// Outgoing typed graph edges.
    #[serde(default)]
    pub links: Vec<NoteLink>,
    /// Custom Obsidian/user YAML frontmatter keys preserved verbatim on roundtrip.
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_yaml_ng::Value>,
}

const fn default_salience() -> f64 {
    0.65
}

const fn default_confidence() -> f64 {
    0.80
}

fn default_scope() -> String {
    "household".to_string()
}

/// Ensures the standard vault subdirectory layout and `.sentinel-memory/.gitignore` exist.
pub fn ensure_vault_layout(vault_dir: &Path) -> MemoryBankResult<()> {
    std::fs::create_dir_all(vault_dir)?;
    for sub in [
        "facts",
        "entities",
        "procedures",
        "episodes",
        "pointers",
        "archive",
        "maintenance",
        ".sentinel-memory",
    ] {
        std::fs::create_dir_all(vault_dir.join(sub))?;
    }
    let gitignore_path = vault_dir.join(".sentinel-memory").join(".gitignore");
    if !gitignore_path.exists() {
        atomic_write_bytes(
            &gitignore_path,
            b"index.sqlite\nindex.sqlite-wal\nindex.sqlite-shm\n",
        )?;
    }
    Ok(())
}

/// Sanitizes an arbitrary string into a strict `[a-z0-9-]` vault filename slug (max 80 chars).
///
/// Rejects path traversal tokens (`..`, `/`, `\`) when explicit slug input attempts traversal,
/// and collapses arbitrary titles into safe `[a-z0-9-]` slugs with fallback `"note"`.
pub fn sanitize_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(80));
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 80 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "note".to_string()
    } else {
        out
    }
}

/// Validates an explicit caller-supplied slug or relative path fragment, rejecting traversal escapes.
pub fn validate_explicit_slug(raw: &str) -> MemoryBankResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return Err(MemoryBankError::InvalidPath(format!(
            "rejected unsafe slug '{raw}'"
        )));
    }
    let sanitized = sanitize_slug(trimmed);
    if sanitized.is_empty() {
        return Err(MemoryBankError::InvalidPath(format!(
            "empty slug after sanitization for '{raw}'"
        )));
    }
    Ok(sanitized)
}

/// Resolves a relative vault path and verifies both lexical and canonical containment inside `vault_dir`.
pub fn resolve_contained_path(vault_dir: &Path, rel_path: &str) -> MemoryBankResult<PathBuf> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(MemoryBankError::InvalidPath(
            "empty or NUL relative path".to_string(),
        ));
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err(MemoryBankError::InvalidPath(format!(
            "absolute path not allowed inside vault: '{trimmed}'"
        )));
    }
    for comp in rel.components() {
        match comp {
            Component::Normal(_) => {}
            Component::CurDir
            | Component::ParentDir
            | Component::RootDir
            | Component::Prefix(_) => {
                return Err(MemoryBankError::InvalidPath(format!(
                    "path traversal component rejected in '{trimmed}'"
                )));
            }
        }
    }

    let canon_root = std::fs::canonicalize(vault_dir)?;
    let joined = vault_dir.join(rel);
    let parent = joined.parent().ok_or_else(|| {
        MemoryBankError::InvalidPath(format!("missing parent directory for '{trimmed}'"))
    })?;
    if parent.exists() {
        let canon_parent = std::fs::canonicalize(parent)?;
        if !canon_parent.starts_with(&canon_root) {
            return Err(MemoryBankError::InvalidPath(format!(
                "path '{trimmed}' escapes vault root"
            )));
        }
    } else {
        // Walk up to deepest existing ancestor and verify it stays inside canon_root.
        let mut cursor = parent.to_path_buf();
        while !cursor.exists() {
            if !cursor.pop() {
                return Err(MemoryBankError::InvalidPath(format!(
                    "cannot resolve ancestor for '{trimmed}'"
                )));
            }
        }
        let canon_ancestor = std::fs::canonicalize(&cursor)?;
        if !canon_ancestor.starts_with(&canon_root) {
            return Err(MemoryBankError::InvalidPath(format!(
                "ancestor for '{trimmed}' escapes vault root"
            )));
        }
    }

    if joined.exists() {
        let canon_target = std::fs::canonicalize(&joined)?;
        if !canon_target.starts_with(&canon_root) {
            return Err(MemoryBankError::InvalidPath(format!(
                "existing target '{trimmed}' escapes vault root"
            )));
        }
    }

    Ok(joined)
}

/// Computes lowercase hex SHA-256 of raw UTF-8/bytes content.
#[must_use]
pub fn content_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Atomically writes bytes to `target` using a `.tmp-<uuid>` sibling file and `std::fs::rename`.
pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> MemoryBankResult<()> {
    let parent = target.parent().ok_or_else(|| {
        MemoryBankError::InvalidPath(format!("missing parent for '{}'", target.display()))
    })?;
    std::fs::create_dir_all(parent)?;
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("note.md");
    let tmp_path = parent.join(format!(".{file_name}.tmp-{}", uuid::Uuid::new_v4()));
    std::fs::write(&tmp_path, bytes)?;
    if let Err(err) = std::fs::rename(&tmp_path, target) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(MemoryBankError::Io(err));
    }
    Ok(())
}

/// Serializes a [`MemoryNote`] to deterministic Markdown + YAML frontmatter preserving `extra` keys.
pub fn serialize_note_markdown(note: &MemoryNote) -> MemoryBankResult<String> {
    let fm = MemoryFrontmatter {
        id: note.id.clone(),
        title: note.title.clone(),
        kind: note.kind,
        status: note.status,
        trust_tier: note.trust_tier,
        salience: round4(note.salience.clamp(0.0, 1.0)),
        confidence: round4(note.confidence.clamp(0.0, 1.0)),
        access_count: note.access_count,
        pinned: note.pinned,
        authoritative: note.authoritative,
        scope: if note.scope.trim().is_empty() {
            "household".to_string()
        } else {
            note.scope.clone()
        },
        tags: note.tags.clone(),
        entities: note.entities.clone(),
        routes: note.routes.clone(),
        pointer_uri: note.pointer_uri.clone(),
        superseded_by: note.superseded_by.clone(),
        archive_reason: note.archive_reason.clone(),
        archived_at: note.archived_at.clone(),
        last_accessed_at: note.last_accessed_at.clone(),
        last_decayed_at: note.last_decayed_at.clone(),
        created_at: note.created_at.clone(),
        updated_at: note.updated_at.clone(),
        links: note.links.clone(),
        extra: note.extra.clone(),
    };

    let mut yaml = serde_yaml_ng::to_string(&fm)?;
    if let Some(stripped) = yaml.strip_prefix("---\n") {
        yaml = stripped.to_string();
    } else if let Some(stripped) = yaml.strip_prefix("---\r\n") {
        yaml = stripped.to_string();
    }
    let yaml_trimmed = yaml.trim_end();
    let body_trimmed = note.body.trim();
    if body_trimmed.is_empty() {
        Ok(format!("---\n{yaml_trimmed}\n---\n"))
    } else {
        Ok(format!("---\n{yaml_trimmed}\n---\n\n{body_trimmed}\n"))
    }
}

/// Parses a Markdown note file from disk (supporting external Obsidian edits with partial frontmatter).
pub fn parse_note_markdown(
    rel_path: &str,
    raw: &str,
    fallback_mtime: Option<DateTime<Utc>>,
) -> MemoryBankResult<MemoryNote> {
    let normalized = raw.replace("\r\n", "\n");
    let (fm_opt, body) = split_frontmatter(&normalized)?;
    let mut fm = match fm_opt {
        Some(yaml) => serde_yaml_ng::from_str::<MemoryFrontmatter>(yaml)?,
        None => serde_yaml_ng::from_str::<MemoryFrontmatter>("{}")?,
    };

    let file_stem = Path::new(rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note");
    let slug = sanitize_slug(file_stem);

    if let Some(path_kind) = MemoryKind::from_rel_path(rel_path)
        && fm.id.trim().is_empty()
    {
        fm.kind = path_kind;
    }

    if fm.id.trim().is_empty() {
        fm.id = format!("{}:{slug}", fm.kind.id_prefix());
    }

    if fm.title.trim().is_empty() {
        fm.title = extract_heading(&body).unwrap_or_else(|| title_from_slug(&slug));
    }

    // Reconcile archive path vs frontmatter status on external moves.
    let in_archive_dir = rel_path.starts_with("archive/");
    let default_ts = fallback_mtime
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    if fm.created_at.trim().is_empty() {
        fm.created_at = default_ts.clone();
    }
    if fm.updated_at.trim().is_empty() {
        fm.updated_at = default_ts.clone();
    }

    if in_archive_dir {
        if fm.status != MemoryStatus::Archived {
            fm.status = MemoryStatus::Archived;
        }
        if fm.archived_at.is_none() {
            fm.archived_at = Some(default_ts);
        }
        if fm.archive_reason.is_none() {
            fm.archive_reason = Some("manual_archive_move".to_string());
        }
    } else if fm.status == MemoryStatus::Archived {
        // Moved out of archive/ externally: restore to active.
        fm.status = if fm.pinned {
            MemoryStatus::Pinned
        } else {
            MemoryStatus::Active
        };
        fm.archived_at = None;
        fm.archive_reason = None;
    }

    if fm.pinned && fm.status == MemoryStatus::Active {
        fm.status = MemoryStatus::Pinned;
    }
    if fm.status == MemoryStatus::Pinned {
        fm.pinned = true;
    }
    if fm.scope.trim().is_empty() {
        fm.scope = "household".to_string();
    }

    Ok(MemoryNote {
        id: fm.id,
        rel_path: rel_path.to_string(),
        title: fm.title,
        kind: fm.kind,
        status: fm.status,
        trust_tier: fm.trust_tier,
        salience: fm.salience.clamp(0.0, 1.0),
        confidence: fm.confidence.clamp(0.0, 1.0),
        access_count: fm.access_count,
        pinned: fm.pinned,
        authoritative: fm.authoritative,
        scope: fm.scope,
        tags: fm.tags,
        entities: fm.entities,
        routes: fm.routes,
        pointer_uri: fm.pointer_uri,
        superseded_by: fm.superseded_by,
        archive_reason: fm.archive_reason,
        archived_at: fm.archived_at,
        last_accessed_at: fm.last_accessed_at,
        last_decayed_at: fm.last_decayed_at,
        created_at: fm.created_at,
        updated_at: fm.updated_at,
        links: fm.links,
        body: body.trim().to_string(),
        extra: fm.extra,
    })
}

/// Writes a [`MemoryNote`] atomically into the vault after validating path containment.
pub fn write_note_file(vault_dir: &Path, note: &MemoryNote) -> MemoryBankResult<String> {
    let target = resolve_contained_path(vault_dir, &note.rel_path)?;
    let markdown = serialize_note_markdown(note)?;
    let bytes = markdown.as_bytes();
    let hash = content_sha256(bytes);
    atomic_write_bytes(&target, bytes)?;
    Ok(hash)
}

/// Moves an existing note file atomically to `dest_rel_path` (writing updated content first).
pub fn move_and_write_note_file(
    vault_dir: &Path,
    old_rel_path: &str,
    note: &MemoryNote,
) -> MemoryBankResult<String> {
    let old_path = resolve_contained_path(vault_dir, old_rel_path)?;
    let new_path = resolve_contained_path(vault_dir, &note.rel_path)?;
    let markdown = serialize_note_markdown(note)?;
    let bytes = markdown.as_bytes();
    let hash = content_sha256(bytes);

    if old_path == new_path {
        atomic_write_bytes(&new_path, bytes)?;
        return Ok(hash);
    }

    atomic_write_bytes(&new_path, bytes)?;
    if old_path.exists() {
        std::fs::remove_file(&old_path)?;
    }
    Ok(hash)
}

/// Generates a deterministic non-colliding relative path under `<kind_dir>/` or `archive/YYYY-MM/`.
pub fn choose_unique_rel_path(
    vault_dir: &Path,
    dir_rel: &str,
    slug: &str,
    note_id: &str,
    current_rel_path: Option<&str>,
) -> MemoryBankResult<String> {
    let clean_slug = sanitize_slug(slug);
    let candidate = format!("{dir_rel}/{clean_slug}.md");
    if current_rel_path == Some(candidate.as_str()) {
        return Ok(candidate);
    }
    let abs = resolve_contained_path(vault_dir, &candidate)?;
    if !abs.exists() {
        return Ok(candidate);
    }

    // Check if existing file belongs to the same note ID.
    if let Ok(raw) = std::fs::read_to_string(&abs)
        && let Ok(existing) = parse_note_markdown(&candidate, &raw, None)
        && existing.id == note_id
    {
        return Ok(candidate);
    }

    let id_hash = &content_sha256(note_id.as_bytes())[..8];
    let suffixed = format!("{dir_rel}/{clean_slug}-{id_hash}.md");
    let suffixed_abs = resolve_contained_path(vault_dir, &suffixed)?;
    if !suffixed_abs.exists() {
        return Ok(suffixed);
    }

    for idx in 2..=100 {
        let numbered = format!("{dir_rel}/{clean_slug}-{id_hash}-{idx}.md");
        let numbered_abs = resolve_contained_path(vault_dir, &numbered)?;
        if !numbered_abs.exists() {
            return Ok(numbered);
        }
    }

    Err(MemoryBankError::InvalidPath(format!(
        "could not allocate unique path for '{clean_slug}' in '{dir_rel}'"
    )))
}

/// Scanned Markdown vault file metadata and parsed note.
#[derive(Debug, Clone)]
pub struct ScannedVaultFile {
    /// Relative path from vault root using forward slashes.
    pub rel_path: String,
    /// Content SHA-256 hex digest.
    pub content_hash: String,
    /// Parsed note.
    pub note: MemoryNote,
}

/// Scans all note directories (`facts`, `entities`, `procedures`, `episodes`, `pointers`, `archive`).
/// Ignores `_index.md`, `maintenance/`, and `.sentinel-memory/`.
pub fn scan_vault_markdown_files(vault_dir: &Path) -> MemoryBankResult<Vec<ScannedVaultFile>> {
    ensure_vault_layout(vault_dir)?;
    let mut out = Vec::new();
    for top in [
        "facts",
        "entities",
        "procedures",
        "episodes",
        "pointers",
        "archive",
    ] {
        let dir = vault_dir.join(top);
        if dir.exists() {
            walk_markdown_dir(vault_dir, &dir, &mut out)?;
        }
    }
    out.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(out)
}

fn walk_markdown_dir(
    vault_root: &Path,
    dir: &Path,
    out: &mut Vec<ScannedVaultFile>,
) -> MemoryBankResult<()> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let path = entry.path();
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let meta = std::fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            // Ensure symlink does not escape vault_root.
            let canon_root = std::fs::canonicalize(vault_root)?;
            let canon_target = std::fs::canonicalize(&path)?;
            if !canon_target.starts_with(&canon_root) {
                continue;
            }
        }
        if path.is_dir() {
            walk_markdown_dir(vault_root, &path, out)?;
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            let rel = path
                .strip_prefix(vault_root)
                .map_err(|e| MemoryBankError::InvalidPath(e.to_string()))?;
            let rel_slash = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let bytes = std::fs::read(&path)?;
            let hash = content_sha256(&bytes);
            let raw = String::from_utf8_lossy(&bytes);
            let mtime = meta.modified().ok().map(DateTime::<Utc>::from);
            match parse_note_markdown(&rel_slash, &raw, mtime) {
                Ok(note) => out.push(ScannedVaultFile {
                    rel_path: rel_slash,
                    content_hash: hash,
                    note,
                }),
                Err(err) => {
                    tracing::warn!(
                        rel_path = %rel_slash,
                        error = %err,
                        "skipping malformed markdown file during vault scan"
                    );
                }
            }
        }
    }
    Ok(())
}

/// Regenerates `_index.md` summarizing counts by kind, top salient notes, smart pointers, and latest sleep cycle.
pub fn write_vault_index(
    vault_dir: &Path,
    notes: &[MemoryNote],
    latest_sleep: Option<(&str, &str, usize)>,
) -> MemoryBankResult<()> {
    let mut counts: BTreeMap<&'static str, (usize, usize)> = BTreeMap::new();
    for kind in [
        MemoryKind::Fact,
        MemoryKind::Entity,
        MemoryKind::Procedure,
        MemoryKind::Episode,
        MemoryKind::Pointer,
    ] {
        counts.insert(kind.as_str(), (0, 0));
    }

    let mut active_notes: Vec<&MemoryNote> = Vec::new();
    let mut pointers: Vec<&MemoryNote> = Vec::new();
    let mut archived_count = 0usize;
    let mut superseded_count = 0usize;

    for note in notes {
        match note.status {
            MemoryStatus::Active => {
                let entry = counts.entry(note.kind.as_str()).or_insert((0, 0));
                entry.0 += 1;
                active_notes.push(note);
                if note.kind == MemoryKind::Pointer || note.pointer_uri.is_some() {
                    pointers.push(note);
                }
            }
            MemoryStatus::Pinned => {
                let entry = counts.entry(note.kind.as_str()).or_insert((0, 0));
                entry.1 += 1;
                active_notes.push(note);
                if note.kind == MemoryKind::Pointer || note.pointer_uri.is_some() {
                    pointers.push(note);
                }
            }
            MemoryStatus::Archived => archived_count += 1,
            MemoryStatus::Superseded => superseded_count += 1,
        }
    }

    active_notes.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| {
                b.salience
                    .partial_cmp(&a.salience)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.id.cmp(&b.id))
    });
    pointers.sort_by(|a, b| a.id.cmp(&b.id));

    let now = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let mut md = String::new();
    md.push_str("# Sentinel Living Memory Bank Index\n\n");
    md.push_str(&format!("- **Updated:** `{now}`\n"));
    md.push_str(&format!(
        "- **Active / Pinned:** `{}` · **Archived:** `{archived_count}` · **Superseded:** `{superseded_count}`\n\n",
        active_notes.len()
    ));

    md.push_str("## Counts by Kind\n\n");
    md.push_str("| Kind | Active | Pinned |\n| --- | ---: | ---: |\n");
    for (kind, (active, pinned)) in counts {
        md.push_str(&format!("| `{kind}` | {active} | {pinned} |\n"));
    }

    md.push_str("\n## Top Salient Notes\n\n");
    if active_notes.is_empty() {
        md.push_str("_No active memories yet._\n");
    } else {
        md.push_str(
            "| Salience | Status | Trust | Title | Path |\n| ---: | --- | --- | --- | --- |\n",
        );
        for note in active_notes.iter().take(20) {
            let safe_title = note.title.replace('|', "\\|");
            md.push_str(&format!(
                "| {:.2} | `{}` | `{}` | {} | [`{}`]({}) |\n",
                note.salience,
                note.status,
                note.trust_tier,
                safe_title,
                note.rel_path,
                note.rel_path
            ));
        }
    }

    md.push_str("\n## Smart Pointers\n\n");
    if pointers.is_empty() {
        md.push_str("_No smart pointers registered._\n");
    } else {
        md.push_str("| URI | Title | Path |\n| --- | --- | --- |\n");
        for ptr in pointers.iter().take(30) {
            let uri = ptr.pointer_uri.as_deref().unwrap_or("-");
            let safe_title = ptr.title.replace('|', "\\|");
            md.push_str(&format!(
                "| `{uri}` | {safe_title} | [`{}`]({}) |\n",
                ptr.rel_path, ptr.rel_path
            ));
        }
    }

    md.push_str("\n## Recent Sleep Cycle\n\n");
    if let Some((run_date, digest_path, archived)) = latest_sleep {
        md.push_str(&format!(
            "- Latest run `{run_date}` archived `{archived}` notes: [`{digest_path}`]({digest_path})\n"
        ));
    } else {
        md.push_str("_No sleep cycle has run yet._\n");
    }

    let index_path = resolve_contained_path(vault_dir, "_index.md")?;
    atomic_write_bytes(&index_path, md.as_bytes())
}

/// Renders the Markdown digest for `maintenance/YYYY-MM-DD-sleep-cycle.md`.
#[must_use]
pub fn render_sleep_cycle_digest(
    run_date: &str,
    trigger_source: &str,
    reviewed_count: usize,
    strengthened_count: usize,
    decayed_count: usize,
    edges_reinforced: usize,
    archived_items: &[ArchivedItemSummary],
) -> String {
    let mut md = String::new();
    md.push_str(&format!(
        "# Sleep Cycle Maintenance Digest — {run_date}\n\n"
    ));
    md.push_str(&format!("- **Trigger:** `{trigger_source}`\n"));
    md.push_str(&format!("- **Reviewed notes:** `{reviewed_count}`\n"));
    md.push_str(&format!(
        "- **Strengthened hot notes:** `{strengthened_count}`\n"
    ));
    md.push_str(&format!(
        "- **Co-occurrence edges reinforced:** `{edges_reinforced}`\n"
    ));
    md.push_str(&format!("- **Decayed notes:** `{decayed_count}`\n"));
    md.push_str(&format!(
        "- **Safely archived:** `{}`\n\n",
        archived_items.len()
    ));

    md.push_str("## Archive Review Queue\n\n");
    if archived_items.is_empty() {
        md.push_str("_No notes met archiving thresholds during this sleep cycle._\n");
    } else {
        md.push_str(
            "| ID | Title | Kind | Salience | Archive Reason | Archive Path | Restore Hint |\n",
        );
        md.push_str("| --- | --- | --- | ---: | --- | --- | --- |\n");
        for item in archived_items {
            let safe_title = truncate_chars(&item.title, 64).replace('|', "\\|");
            md.push_str(&format!(
                "| `{}` | {} | `{}` | {:.2} | `{}` | `{}` | `POST /v1/memories/{}/restore` |\n",
                item.id,
                safe_title,
                item.kind,
                item.salience,
                item.archive_reason,
                item.rel_path,
                item.id
            ));
        }
    }
    md
}

/// Writes the sleep-cycle digest file atomically inside `maintenance/`.
pub fn write_sleep_cycle_digest(
    vault_dir: &Path,
    report: &SleepCycleReport,
) -> MemoryBankResult<()> {
    let target = resolve_contained_path(vault_dir, &report.digest_rel_path)?;
    atomic_write_bytes(&target, report.summary_markdown.as_bytes())
}

fn split_frontmatter(normalized: &str) -> MemoryBankResult<(Option<&str>, String)> {
    let Some(rest) = normalized.strip_prefix("---\n") else {
        return Ok((None, normalized.to_string()));
    };

    if let Some(end_idx) = rest.find("\n---\n") {
        let yaml = &rest[..end_idx];
        let body = rest[end_idx + 5..].trim_start_matches('\n').to_string();
        return Ok((Some(yaml), body));
    }
    if let Some(stripped) = rest.strip_suffix("\n---") {
        return Ok((Some(stripped), String::new()));
    }
    if rest.trim() == "---" {
        return Ok((Some(""), String::new()));
    }

    Err(MemoryBankError::InvalidInput(
        "unterminated YAML frontmatter block".to_string(),
    ))
}

fn extract_heading(body: &str) -> Option<String> {
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(title) = trimmed.strip_prefix("# ") {
            let clean = title.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn title_from_slug(slug: &str) -> String {
    slug.split('-')
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let mut word = first.to_ascii_uppercase().to_string();
                    word.push_str(chars.as_str());
                    word
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn round4(val: f64) -> f64 {
    (val * 10_000.0).round() / 10_000.0
}
