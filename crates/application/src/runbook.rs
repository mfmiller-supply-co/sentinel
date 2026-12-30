use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use sentinel_core::{ActorContext, DomainError, DomainResult, PermissionScope};

use crate::AppService;

pub const DEFAULT_RUNBOOK_DIR: &str = "/mnt/nas/runbook";
pub const RUNBOOK_ASSETS_DIR_NAME: &str = "_assets";
pub const MAX_RUNBOOK_MARKDOWN_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_RUNBOOK_ASSET_BYTES: usize = 20 * 1024 * 1024;

const ALLOWED_ASSET_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "svg", "pdf"];

const CATEGORY_ORDER: &[&str] = &[
    "Overview",
    "Networking",
    "Security",
    "Storage",
    "Compute",
    "Media",
    "Operations",
    "Planning",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookHeading {
    pub level: u8,
    pub text: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookPageSummary {
    pub slug: String,
    pub filename: String,
    pub title: String,
    pub category: String,
    pub order: i32,
    pub updated: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub size_bytes: u64,
    pub mtime: String,
    pub is_home: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookCategoryGroup {
    pub category: String,
    pub pages: Vec<RunbookPageSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookListResponse {
    pub available: bool,
    pub root_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub total: usize,
    pub categories: Vec<RunbookCategoryGroup>,
    pub pages: Vec<RunbookPageSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookPageDetail {
    pub slug: String,
    pub filename: String,
    pub title: String,
    pub category: String,
    pub order: i32,
    pub updated: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub body: String,
    pub raw_markdown: String,
    pub headings: Vec<RunbookHeading>,
    pub size_bytes: u64,
    pub mtime: String,
    pub is_home: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpsertRunbookPageRequest {
    pub slug: Option<String>,
    pub filename: Option<String>,
    pub title: Option<String>,
    pub category: Option<String>,
    pub order: Option<i32>,
    pub summary: Option<String>,
    pub tags: Option<Vec<String>>,
    pub body: Option<String>,
    pub raw_markdown: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookUploadedAsset {
    pub kind: String,
    pub filename: String,
    pub url: String,
    pub markdown: String,
    pub content_type: String,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookUploadItem {
    pub kind: String,
    pub filename: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
    pub size_bytes: usize,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookUploadResponse {
    pub uploaded: Vec<RunbookUploadItem>,
}

#[derive(Debug, Clone, Default)]
struct ParsedFrontmatter {
    title: Option<String>,
    slug: Option<String>,
    category: Option<String>,
    order: Option<i32>,
    updated: Option<String>,
    summary: Option<String>,
    tags: Vec<String>,
    extra_lines: Vec<String>,
}

pub fn resolve_default_runbook_dir() -> PathBuf {
    if let Ok(raw) = std::env::var("SENTINEL_RUNBOOK_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    PathBuf::from(DEFAULT_RUNBOOK_DIR)
}

fn require_runbook_scope(actor: &ActorContext, scope: PermissionScope) -> DomainResult<()> {
    if actor.has_scope(scope) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(format!(
            "missing required scope '{scope:?}' for runbook operation"
        )))
    }
}

fn today_iso_date() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

fn is_ignored_entry(name: &str) -> bool {
    name.starts_with('.')
        || name.eq_ignore_ascii_case("#recycle")
        || name.eq_ignore_ascii_case("@eadir")
        || name == RUNBOOK_ASSETS_DIR_NAME
}

fn is_markdown_filename(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn is_home_file(filename: &str, slug: &str) -> bool {
    filename.eq_ignore_ascii_case("README.md") || slug.eq_ignore_ascii_case("home")
}

fn validate_single_segment_name(raw: &str, label: &str) -> DomainResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DomainError::Validation(format!("{label} cannot be empty")));
    }
    if trimmed.contains('\0')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(DomainError::Validation(format!(
            "invalid {label}: path traversal or directory separators are not allowed"
        )));
    }
    if trimmed.starts_with('.') {
        return Err(DomainError::Validation(format!(
            "invalid {label}: dotfiles are not allowed"
        )));
    }
    let p = Path::new(trimmed);
    let mut comps = p.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(trimmed.to_string()),
        _ => Err(DomainError::Validation(format!(
            "invalid {label}: must be a single filename segment"
        ))),
    }
}

pub fn sanitize_slug(raw: &str) -> DomainResult<String> {
    let trimmed = raw.trim().trim_end_matches(".md").trim_end_matches(".MD");
    if trimmed.is_empty() {
        return Err(DomainError::Validation("slug cannot be empty".into()));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err(DomainError::Validation(
            "slug cannot contain path separators or '..'".into(),
        ));
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut prev_dash = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == ' ') && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let cleaned = out.trim_matches('-').to_string();
    if cleaned.is_empty() {
        return Err(DomainError::Validation(
            "slug must contain at least one alphanumeric character".into(),
        ));
    }
    Ok(cleaned)
}

fn sanitize_markdown_filename(raw: &str) -> DomainResult<String> {
    let single = validate_single_segment_name(raw, "filename")?;
    if is_ignored_entry(&single) {
        return Err(DomainError::Validation(format!(
            "filename '{single}' is reserved"
        )));
    }
    if !is_markdown_filename(&single) {
        return Err(DomainError::Validation(
            "runbook page filename must end with .md".into(),
        ));
    }
    if single
        .chars()
        .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ')))
    {
        return Err(DomainError::Validation(
            "filename contains unsupported characters".into(),
        ));
    }
    Ok(single)
}

fn sanitize_asset_filename(raw: &str) -> DomainResult<(String, String)> {
    let base_raw = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(raw.trim());
    let single = validate_single_segment_name(base_raw, "asset filename")?;
    let ext = Path::new(&single)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .ok_or_else(|| DomainError::Validation("asset must have a file extension".into()))?;
    if !ALLOWED_ASSET_EXTENSIONS.contains(&ext.as_str()) {
        return Err(DomainError::Validation(format!(
            "unsupported asset extension '.{ext}' (allowed: {})",
            ALLOWED_ASSET_EXTENSIONS.join(", ")
        )));
    }
    let stem = Path::new(&single)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("asset");
    let mut clean_stem = String::with_capacity(stem.len());
    let mut prev_dash = false;
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            clean_stem.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !clean_stem.is_empty() {
            clean_stem.push('-');
            prev_dash = true;
        }
    }
    let clean_stem = clean_stem.trim_matches('-');
    let final_stem = if clean_stem.is_empty() {
        "asset"
    } else {
        clean_stem
    };
    let final_name = format!("{final_stem}.{ext}");
    let content_type = asset_content_type(&ext).to_string();
    Ok((final_name, content_type))
}

fn asset_content_type(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn canonicalize_root(root: &Path) -> DomainResult<PathBuf> {
    let meta = fs::metadata(root).map_err(|err| {
        DomainError::Internal(format!(
            "runbook directory '{}' is unavailable: {err}",
            root.display()
        ))
    })?;
    if !meta.is_dir() {
        return Err(DomainError::Internal(format!(
            "runbook path '{}' is not a directory",
            root.display()
        )));
    }
    fs::canonicalize(root).map_err(|err| {
        DomainError::Internal(format!(
            "failed to canonicalize runbook directory '{}': {err}",
            root.display()
        ))
    })
}

fn ensure_confined_existing(canon_root: &Path, target: &Path) -> DomainResult<PathBuf> {
    let meta = fs::symlink_metadata(target)
        .map_err(|_| DomainError::NotFound("runbook file not found".into()))?;
    if meta.file_type().is_symlink() {
        let resolved = fs::canonicalize(target)
            .map_err(|_| DomainError::Validation("symlink target could not be resolved".into()))?;
        if !resolved.starts_with(canon_root) {
            return Err(DomainError::Validation(
                "refusing to access symlink escaping runbook root".into(),
            ));
        }
        return Ok(resolved);
    }
    let resolved = fs::canonicalize(target)
        .map_err(|_| DomainError::NotFound("runbook file not found".into()))?;
    if !resolved.starts_with(canon_root) {
        return Err(DomainError::Validation("path escapes runbook root".into()));
    }
    Ok(resolved)
}

fn ensure_confined_write_target(
    canon_root: &Path,
    parent_dir: &Path,
    filename: &str,
) -> DomainResult<PathBuf> {
    let canon_parent = fs::canonicalize(parent_dir).map_err(|err| {
        DomainError::Internal(format!("runbook target directory unavailable: {err}"))
    })?;
    if !canon_parent.starts_with(canon_root) {
        return Err(DomainError::Validation(
            "write target directory escapes runbook root".into(),
        ));
    }
    let candidate = canon_parent.join(filename);
    if let Ok(meta) = fs::symlink_metadata(&candidate)
        && meta.file_type().is_symlink()
    {
        return Err(DomainError::Validation(
            "refusing to overwrite symlink inside runbook root".into(),
        ));
    }
    Ok(candidate)
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> DomainResult<()> {
    let parent = target.parent().ok_or_else(|| {
        DomainError::Internal("cannot resolve parent directory for atomic write".into())
    })?;
    let tmp_name = format!(".sentinel-runbook-tmp-{}.tmp", Uuid::new_v4().simple());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(DomainError::Internal(format!(
            "failed to write runbook file: {err}"
        )));
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(DomainError::Internal(format!(
            "failed to commit runbook file: {err}"
        )));
    }
    Ok(())
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        let inner = &t[1..t.len() - 1];
        if t.starts_with('"') {
            return inner
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
                .replace("\\n", "\n");
        }
        return inner.replace("''", "'");
    }
    t.to_string()
}

fn quote_yaml_scalar(val: &str) -> String {
    let needs_quotes = val.is_empty()
        || val.starts_with(' ')
        || val.ends_with(' ')
        || val.contains(':')
        || val.contains('#')
        || val.contains('"')
        || val.contains('\'')
        || val.contains('[')
        || val.contains(']')
        || val.contains('{')
        || val.contains('}')
        || val.contains('\n')
        || matches!(
            val.to_ascii_lowercase().as_str(),
            "true" | "false" | "null" | "yes" | "no" | "~"
        );
    if !needs_quotes {
        return val.to_string();
    }
    let escaped = val
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n");
    format!("\"{escaped}\"")
}

fn parse_inline_yaml_list(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let mut items = Vec::new();
    let mut cur = String::new();
    let mut in_quote: Option<char> = None;
    for ch in inner.chars() {
        match in_quote {
            Some(q) if ch == q => {
                in_quote = None;
                cur.push(ch);
            }
            Some(_) => cur.push(ch),
            None if ch == '"' || ch == '\'' => {
                in_quote = Some(ch);
                cur.push(ch);
            }
            None if ch == ',' => {
                let v = unquote_yaml_scalar(&cur);
                if !v.is_empty() {
                    items.push(v);
                }
                cur.clear();
            }
            None => cur.push(ch),
        }
    }
    let v = unquote_yaml_scalar(&cur);
    if !v.is_empty() {
        items.push(v);
    }
    items
}

fn split_frontmatter(raw: &str) -> (ParsedFrontmatter, String) {
    let normalized = raw.replace("\r\n", "\n");
    let Some(rest) = normalized
        .strip_prefix("---\n")
        .or_else(|| normalized.strip_prefix("--- \n"))
    else {
        return (ParsedFrontmatter::default(), normalized);
    };

    let mut fm_lines = Vec::new();
    let mut body_start_idx: Option<usize> = None;
    let mut offset = 0usize;
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            body_start_idx = Some(offset + line.len());
            break;
        }
        fm_lines.push(line.trim_end_matches('\n'));
        offset += line.len();
    }

    let Some(body_idx) = body_start_idx else {
        return (ParsedFrontmatter::default(), normalized);
    };

    let mut parsed = ParsedFrontmatter::default();
    let mut in_tags_list = false;

    for line in fm_lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if in_tags_list {
            if let Some(item) = trimmed.strip_prefix("- ") {
                let tag = unquote_yaml_scalar(item);
                if !tag.is_empty() {
                    parsed.tags.push(tag);
                }
                continue;
            }
            if line.starts_with(' ') || line.starts_with('\t') {
                continue;
            }
            in_tags_list = false;
        }

        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "title" => {
                    let s = unquote_yaml_scalar(val);
                    if !s.is_empty() {
                        parsed.title = Some(s);
                    }
                }
                "slug" => {
                    let s = unquote_yaml_scalar(val);
                    if !s.is_empty() {
                        parsed.slug = Some(s);
                    }
                }
                "category" => {
                    let s = unquote_yaml_scalar(val);
                    if !s.is_empty() {
                        parsed.category = Some(s);
                    }
                }
                "order" => {
                    if let Ok(n) = unquote_yaml_scalar(val).parse::<i32>() {
                        parsed.order = Some(n);
                    }
                }
                "updated" => {
                    let s = unquote_yaml_scalar(val);
                    if !s.is_empty() {
                        parsed.updated = Some(s);
                    }
                }
                "summary" | "description" => {
                    let s = unquote_yaml_scalar(val);
                    if !s.is_empty() {
                        parsed.summary = Some(s);
                    }
                }
                "tags" => {
                    if val.is_empty() {
                        in_tags_list = true;
                    } else {
                        parsed.tags = parse_inline_yaml_list(val);
                    }
                }
                _ => {
                    parsed.extra_lines.push(line.to_string());
                }
            }
        } else {
            parsed.extra_lines.push(line.to_string());
        }
    }

    let body = rest[body_idx..].trim_start_matches('\n').to_string();
    (parsed, body)
}

struct FrontmatterOutput<'a> {
    title: &'a str,
    slug: &'a str,
    category: &'a str,
    order: i32,
    updated: &'a str,
    summary: &'a str,
    tags: &'a [String],
    extra_lines: &'a [String],
}

fn render_markdown_with_frontmatter(fm: &FrontmatterOutput<'_>, body: &str) -> String {
    let mut out = String::new();
    out.push_str("---\n");
    out.push_str(&format!("title: {}\n", quote_yaml_scalar(fm.title)));
    out.push_str(&format!("slug: {}\n", quote_yaml_scalar(fm.slug)));
    out.push_str(&format!("category: {}\n", quote_yaml_scalar(fm.category)));
    out.push_str(&format!("order: {}\n", fm.order));
    out.push_str(&format!("updated: {}\n", quote_yaml_scalar(fm.updated)));
    if !fm.summary.trim().is_empty() {
        out.push_str(&format!(
            "summary: {}\n",
            quote_yaml_scalar(fm.summary.trim())
        ));
    }
    let clean_tags: Vec<String> = fm
        .tags
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .map(quote_yaml_scalar)
        .collect();
    if !clean_tags.is_empty() {
        out.push_str(&format!("tags: [{}]\n", clean_tags.join(", ")));
    }
    for extra in fm.extra_lines {
        out.push_str(extra);
        out.push('\n');
    }
    out.push_str("---\n\n");
    let clean_body = body.replace("\r\n", "\n");
    out.push_str(clean_body.trim_start_matches('\n'));
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

pub fn extract_headings(body: &str) -> Vec<RunbookHeading> {
    let mut out = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut in_fence = false;
    let mut fence_marker: Option<&str> = None;

    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = if trimmed.starts_with("```") {
                "```"
            } else {
                "~~~"
            };
            if !in_fence {
                in_fence = true;
                fence_marker = Some(marker);
            } else if fence_marker == Some(marker) {
                in_fence = false;
                fence_marker = None;
            }
            continue;
        }
        if in_fence {
            continue;
        }

        let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (1..=4).contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
            let text = trimmed[hashes + 1..]
                .trim()
                .trim_end_matches('#')
                .trim()
                .to_string();
            if text.is_empty() {
                continue;
            }
            let base = slugify_heading(&text);
            let count = seen.entry(base.clone()).or_insert(0);
            let id = if *count == 0 {
                base
            } else {
                format!("{base}-{}", *count)
            };
            *count += 1;
            out.push(RunbookHeading {
                level: hashes as u8,
                text,
                id,
            });
        }
    }
    out
}

fn slugify_heading(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_dash = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == ' ' || ch == '-' || ch == '_' || ch == '/')
            && !prev_dash
            && !out.is_empty()
        {
            out.push('-');
            prev_dash = true;
        }
    }
    let clean = out.trim_matches('-');
    if clean.is_empty() {
        "section".to_string()
    } else {
        clean.to_string()
    }
}

fn infer_order_from_filename(filename: &str, is_home: bool) -> i32 {
    if is_home {
        return 0;
    }
    let digits: String = filename
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if !digits.is_empty()
        && let Ok(n) = digits.parse::<i32>()
    {
        return n;
    }
    999
}

fn humanize_filename(filename: &str) -> String {
    let stem = filename
        .trim_end_matches(".md")
        .trim_end_matches(".MD")
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '-' || c == '_');
    if stem.is_empty() || filename.eq_ignore_ascii_case("README.md") {
        return "Overview".to_string();
    }
    stem.split(['-', '_'])
        .filter(|p| !p.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn format_mtime(meta: &fs::Metadata) -> (String, String) {
    let dt: DateTime<Utc> = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| DateTime::from_timestamp(d.as_secs() as i64, d.subsec_nanos()))
        .unwrap_or_else(Utc::now);
    (dt.to_rfc3339(), dt.format("%Y-%m-%d").to_string())
}

fn load_page_from_path(canon_root: &Path, path: &Path) -> DomainResult<RunbookPageDetail> {
    let resolved = ensure_confined_existing(canon_root, path)?;
    let filename = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| DomainError::Validation("invalid runbook filename".into()))?
        .to_string();

    let meta = fs::metadata(&resolved)
        .map_err(|err| DomainError::Internal(format!("failed to stat '{filename}': {err}")))?;
    if meta.len() as usize > MAX_RUNBOOK_MARKDOWN_BYTES {
        return Err(DomainError::Validation(format!(
            "runbook file '{filename}' exceeds {} byte limit",
            MAX_RUNBOOK_MARKDOWN_BYTES
        )));
    }
    let raw_markdown = fs::read_to_string(&resolved)
        .map_err(|err| DomainError::Internal(format!("failed to read '{filename}': {err}")))?;
    let (fm, body) = split_frontmatter(&raw_markdown);
    let headings = extract_headings(&body);
    let (mtime, mtime_date) = format_mtime(&meta);

    let default_slug = if filename.eq_ignore_ascii_case("README.md") {
        "home".to_string()
    } else {
        sanitize_slug(&filename).unwrap_or_else(|_| "page".to_string())
    };
    let slug = fm
        .slug
        .as_deref()
        .and_then(|s| sanitize_slug(s).ok())
        .unwrap_or(default_slug);

    let is_home = is_home_file(&filename, &slug);
    let title = fm
        .title
        .or_else(|| {
            headings
                .iter()
                .find(|h| h.level == 1)
                .map(|h| h.text.clone())
        })
        .unwrap_or_else(|| humanize_filename(&filename));
    let category = fm
        .category
        .unwrap_or_else(|| if is_home { "Overview" } else { "General" }.to_string());
    let order = fm
        .order
        .unwrap_or_else(|| infer_order_from_filename(&filename, is_home));
    let updated = fm.updated.unwrap_or(mtime_date);
    let summary = fm.summary.unwrap_or_default();

    Ok(RunbookPageDetail {
        slug,
        filename,
        title,
        category,
        order,
        updated,
        summary,
        tags: fm.tags,
        body,
        raw_markdown,
        headings,
        size_bytes: meta.len(),
        mtime,
        is_home,
    })
}

fn category_rank(cat: &str) -> (usize, String) {
    let idx = CATEGORY_ORDER
        .iter()
        .position(|c| c.eq_ignore_ascii_case(cat))
        .unwrap_or(CATEGORY_ORDER.len());
    (idx, cat.to_ascii_lowercase())
}

fn floor_utf8_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_utf8_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn build_search_snippet(body: &str, needle: &str) -> Option<String> {
    let lower_body = body.to_ascii_lowercase();
    let pos = lower_body.find(needle)?;
    let start_byte = floor_utf8_boundary(body, pos.saturating_sub(60));
    let end_byte = ceil_utf8_boundary(body, (pos + needle.len() + 100).min(body.len()));
    let slice = body[start_byte..end_byte]
        .replace('\n', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let prefix = if start_byte > 0 { "…" } else { "" };
    let suffix = if end_byte < body.len() { "…" } else { "" };
    Some(format!("{prefix}{slice}{suffix}"))
}

fn list_all_pages_internal(canon_root: &Path) -> DomainResult<Vec<RunbookPageDetail>> {
    let entries = fs::read_dir(canon_root)
        .map_err(|err| DomainError::Internal(format!("failed to read runbook directory: {err}")))?;

    let mut pages = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_entry(&name) || !is_markdown_filename(&name) {
            continue;
        }
        let path = entry.path();
        if let Ok(meta) = fs::metadata(&path)
            && !meta.is_file()
        {
            continue;
        }
        match load_page_from_path(canon_root, &path) {
            Ok(page) => pages.push(page),
            Err(err) => {
                tracing::warn!(filename = %name, error = %err, "skipping unreadable runbook markdown file");
            }
        }
    }

    pages.sort_by(|a, b| {
        b.is_home
            .cmp(&a.is_home)
            .then_with(|| a.order.cmp(&b.order))
            .then_with(|| category_rank(&a.category).cmp(&category_rank(&b.category)))
            .then_with(|| {
                a.title
                    .to_ascii_lowercase()
                    .cmp(&b.title.to_ascii_lowercase())
            })
    });
    Ok(pages)
}

fn find_page_by_slug_or_filename<'a>(
    pages: &'a [RunbookPageDetail],
    target: &str,
) -> Option<&'a RunbookPageDetail> {
    let raw = target.trim().trim_start_matches("./");
    let clean_slug = sanitize_slug(raw).ok();
    pages.iter().find(|p| {
        p.slug.eq_ignore_ascii_case(raw)
            || p.filename.eq_ignore_ascii_case(raw)
            || p.filename.trim_end_matches(".md").eq_ignore_ascii_case(raw)
            || clean_slug
                .as_deref()
                .is_some_and(|s| p.slug.eq_ignore_ascii_case(s))
    })
}

impl AppService {
    pub async fn runbook_list_pages(
        &self,
        actor: &ActorContext,
        query: Option<&str>,
        category: Option<&str>,
    ) -> DomainResult<RunbookListResponse> {
        require_runbook_scope(actor, PermissionScope::Observe)?;
        let root = self.runbook_dir();
        let root_str = root.display().to_string();
        let query_owned = query
            .map(|q| q.trim().to_ascii_lowercase())
            .filter(|q| !q.is_empty());
        let category_owned = category
            .map(|c| c.trim().to_ascii_lowercase())
            .filter(|c| !c.is_empty());

        tokio::task::spawn_blocking(move || {
            let canon_root = match canonicalize_root(&root) {
                Ok(c) => c,
                Err(err) => {
                    return Ok(RunbookListResponse {
                        available: false,
                        root_dir: root_str,
                        error: Some(err.to_string()),
                        total: 0,
                        categories: Vec::new(),
                        pages: Vec::new(),
                    });
                }
            };

            let all_pages = list_all_pages_internal(&canon_root)?;
            let mut filtered = Vec::new();
            for page in all_pages {
                if let Some(ref cat) = category_owned
                    && page.category.to_ascii_lowercase() != *cat
                {
                    continue;
                }
                let mut snippet = None;
                if let Some(ref q) = query_owned {
                    let matches_meta = page.title.to_ascii_lowercase().contains(q)
                        || page.slug.to_ascii_lowercase().contains(q)
                        || page.filename.to_ascii_lowercase().contains(q)
                        || page.category.to_ascii_lowercase().contains(q)
                        || page.summary.to_ascii_lowercase().contains(q)
                        || page.tags.iter().any(|t| t.to_ascii_lowercase().contains(q));
                    let body_snippet = build_search_snippet(&page.body, q);
                    if !matches_meta && body_snippet.is_none() {
                        continue;
                    }
                    snippet = body_snippet;
                }

                filtered.push(RunbookPageSummary {
                    slug: page.slug,
                    filename: page.filename,
                    title: page.title,
                    category: page.category,
                    order: page.order,
                    updated: page.updated,
                    summary: page.summary,
                    tags: page.tags,
                    size_bytes: page.size_bytes,
                    mtime: page.mtime,
                    is_home: page.is_home,
                    snippet,
                });
            }

            let mut grouped: BTreeMap<(usize, String), (String, Vec<RunbookPageSummary>)> =
                BTreeMap::new();
            for summary in &filtered {
                let key = category_rank(&summary.category);
                let entry = grouped
                    .entry(key)
                    .or_insert_with(|| (summary.category.clone(), Vec::new()));
                entry.1.push(summary.clone());
            }

            let categories = grouped
                .into_values()
                .map(|(cat, mut pages)| {
                    pages.sort_by(|a, b| {
                        b.is_home
                            .cmp(&a.is_home)
                            .then_with(|| a.order.cmp(&b.order))
                            .then_with(|| {
                                a.title
                                    .to_ascii_lowercase()
                                    .cmp(&b.title.to_ascii_lowercase())
                            })
                    });
                    RunbookCategoryGroup {
                        category: cat,
                        pages,
                    }
                })
                .collect();

            Ok(RunbookListResponse {
                available: true,
                root_dir: root_str,
                error: None,
                total: filtered.len(),
                categories,
                pages: filtered,
            })
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))?
    }

    pub async fn runbook_get_page(
        &self,
        actor: &ActorContext,
        slug: &str,
    ) -> DomainResult<RunbookPageDetail> {
        require_runbook_scope(actor, PermissionScope::Observe)?;
        let root = self.runbook_dir();
        let slug_owned = slug.trim().to_string();
        if slug_owned.is_empty()
            || slug_owned.contains("..")
            || slug_owned.contains('/')
            || slug_owned.contains('\\')
        {
            return Err(DomainError::Validation("invalid runbook page slug".into()));
        }

        tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let pages = list_all_pages_internal(&canon_root)?;
            find_page_by_slug_or_filename(&pages, &slug_owned)
                .cloned()
                .ok_or_else(|| {
                    DomainError::NotFound(format!("runbook page '{slug_owned}' not found"))
                })
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))?
    }

    pub async fn runbook_upsert_page(
        &self,
        actor: &ActorContext,
        path_slug: Option<&str>,
        req: UpsertRunbookPageRequest,
    ) -> DomainResult<RunbookPageDetail> {
        require_runbook_scope(actor, PermissionScope::Control)?;
        let root = self.runbook_dir();
        let path_slug_owned = path_slug.map(str::to_string);

        let saved = tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let pages = list_all_pages_internal(&canon_root)?;

            let lookup_key = path_slug_owned
                .as_deref()
                .or(req.slug.as_deref())
                .or(req.filename.as_deref());
            let existing = lookup_key.and_then(|k| find_page_by_slug_or_filename(&pages, k));

            let today = today_iso_date();

            let (target_filename, final_markdown) = if let Some(raw_md) = req.raw_markdown {
                if raw_md.len() > MAX_RUNBOOK_MARKDOWN_BYTES {
                    return Err(DomainError::Validation(
                        "markdown content exceeds 5 MiB limit".into(),
                    ));
                }
                let (mut fm, body) = split_frontmatter(&raw_md);
                let resolved_slug = if let Some(s) = req
                    .slug
                    .as_deref()
                    .or(path_slug_owned.as_deref())
                    .or(fm.slug.as_deref())
                    .or(existing.map(|e| e.slug.as_str()))
                {
                    sanitize_slug(s)?
                } else if let Some(f) = req.filename.as_deref() {
                    if f.eq_ignore_ascii_case("README.md") {
                        "home".to_string()
                    } else {
                        sanitize_slug(f)?
                    }
                } else if let Some(t) = req.title.as_deref().or(fm.title.as_deref()) {
                    sanitize_slug(t)?
                } else {
                    return Err(DomainError::Validation(
                        "slug, filename, or title is required".into(),
                    ));
                };

                let filename = if let Some(f) = req.filename.as_deref() {
                    sanitize_markdown_filename(f)?
                } else if let Some(ex) = existing {
                    ex.filename.clone()
                } else if resolved_slug == "home" {
                    "README.md".to_string()
                } else {
                    sanitize_markdown_filename(&format!("{resolved_slug}.md"))?
                };

                let is_home = is_home_file(&filename, &resolved_slug);
                let title = req
                    .title
                    .or(fm.title.take())
                    .or_else(|| existing.map(|e| e.title.clone()))
                    .unwrap_or_else(|| humanize_filename(&filename));
                let category = req
                    .category
                    .or(fm.category.take())
                    .or_else(|| existing.map(|e| e.category.clone()))
                    .unwrap_or_else(|| if is_home { "Overview" } else { "General" }.to_string());
                let order = req
                    .order
                    .or(fm.order)
                    .or_else(|| existing.map(|e| e.order))
                    .unwrap_or_else(|| infer_order_from_filename(&filename, is_home));
                let summary = req
                    .summary
                    .or(fm.summary.take())
                    .or_else(|| existing.map(|e| e.summary.clone()))
                    .unwrap_or_default();
                let tags = req.tags.unwrap_or(fm.tags);

                let rendered = render_markdown_with_frontmatter(
                    &FrontmatterOutput {
                        title: &title,
                        slug: &resolved_slug,
                        category: &category,
                        order,
                        updated: &today,
                        summary: &summary,
                        tags: &tags,
                        extra_lines: &fm.extra_lines,
                    },
                    &body,
                );
                (filename, rendered)
            } else {
                let body = req.body.ok_or_else(|| {
                    DomainError::Validation(
                        "either 'body' or 'raw_markdown' must be provided".into(),
                    )
                })?;
                if body.len() > MAX_RUNBOOK_MARKDOWN_BYTES {
                    return Err(DomainError::Validation(
                        "markdown content exceeds 5 MiB limit".into(),
                    ));
                }

                let resolved_slug = if let Some(s) = req
                    .slug
                    .as_deref()
                    .or(path_slug_owned.as_deref())
                    .or(existing.map(|e| e.slug.as_str()))
                {
                    sanitize_slug(s)?
                } else if let Some(t) = req.title.as_deref() {
                    sanitize_slug(t)?
                } else if let Some(f) = req.filename.as_deref() {
                    if f.eq_ignore_ascii_case("README.md") {
                        "home".to_string()
                    } else {
                        sanitize_slug(f)?
                    }
                } else {
                    return Err(DomainError::Validation(
                        "slug, filename, or title is required".into(),
                    ));
                };

                let filename = if let Some(f) = req.filename.as_deref() {
                    sanitize_markdown_filename(f)?
                } else if let Some(ex) = existing {
                    ex.filename.clone()
                } else if resolved_slug == "home" {
                    "README.md".to_string()
                } else {
                    let prefix = req
                        .order
                        .filter(|&n| n > 0 && n < 100)
                        .map(|n| format!("{n:02}-"))
                        .unwrap_or_default();
                    sanitize_markdown_filename(&format!("{prefix}{resolved_slug}.md"))?
                };

                let is_home = is_home_file(&filename, &resolved_slug);
                let title = req
                    .title
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| existing.map(|e| e.title.clone()))
                    .unwrap_or_else(|| humanize_filename(&filename));
                let category = req
                    .category
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| existing.map(|e| e.category.clone()))
                    .unwrap_or_else(|| if is_home { "Overview" } else { "General" }.to_string());
                let order = req
                    .order
                    .or_else(|| existing.map(|e| e.order))
                    .unwrap_or_else(|| infer_order_from_filename(&filename, is_home));
                let summary = req
                    .summary
                    .or_else(|| existing.map(|e| e.summary.clone()))
                    .unwrap_or_default();
                let tags = req
                    .tags
                    .or_else(|| existing.map(|e| e.tags.clone()))
                    .unwrap_or_default();
                let extra_lines = existing
                    .map(|ex| split_frontmatter(&ex.raw_markdown).0.extra_lines)
                    .unwrap_or_default();

                let rendered = render_markdown_with_frontmatter(
                    &FrontmatterOutput {
                        title: &title,
                        slug: &resolved_slug,
                        category: &category,
                        order,
                        updated: &today,
                        summary: &summary,
                        tags: &tags,
                        extra_lines: &extra_lines,
                    },
                    &body,
                );
                (filename, rendered)
            };

            let target_path =
                ensure_confined_write_target(&canon_root, &canon_root, &target_filename)?;
            atomic_write_bytes(&target_path, final_markdown.as_bytes())?;
            load_page_from_path(&canon_root, &target_path)
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))??;

        let app_bg = self.clone();
        tokio::spawn(async move {
            let _ = app_bg.reindex_vector_knowledge(false).await;
        });
        Ok(saved)
    }

    pub async fn runbook_delete_page(
        &self,
        actor: &ActorContext,
        slug: &str,
        force: bool,
    ) -> DomainResult<String> {
        require_runbook_scope(actor, PermissionScope::Control)?;
        let root = self.runbook_dir();
        let slug_owned = slug.trim().to_string();

        let deleted = tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let pages = list_all_pages_internal(&canon_root)?;
            let page = find_page_by_slug_or_filename(&pages, &slug_owned).ok_or_else(|| {
                DomainError::NotFound(format!("runbook page '{slug_owned}' not found"))
            })?;
            if page.is_home && !force {
                return Err(DomainError::Validation(
                    "refusing to delete home/README.md without explicit confirmation (force=true)"
                        .into(),
                ));
            }
            let target = canon_root.join(&page.filename);
            let resolved = ensure_confined_existing(&canon_root, &target)?;
            fs::remove_file(&resolved).map_err(|err| {
                DomainError::Internal(format!("failed to delete '{}': {err}", page.filename))
            })?;
            Ok(page.filename.clone())
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))??;

        let app_bg = self.clone();
        tokio::spawn(async move {
            let _ = app_bg.reindex_vector_knowledge(false).await;
        });
        Ok(deleted)
    }

    pub async fn runbook_upload_markdown(
        &self,
        actor: &ActorContext,
        filename: &str,
        bytes: Vec<u8>,
        overwrite: bool,
    ) -> DomainResult<RunbookPageDetail> {
        require_runbook_scope(actor, PermissionScope::Control)?;
        if bytes.len() > MAX_RUNBOOK_MARKDOWN_BYTES {
            return Err(DomainError::Validation(
                "uploaded markdown file exceeds 5 MiB limit".into(),
            ));
        }
        let text = String::from_utf8(bytes)
            .map_err(|_| DomainError::Validation("uploaded .md file must be valid UTF-8".into()))?;
        let clean_name = sanitize_markdown_filename(filename)?;
        let root = self.runbook_dir();

        tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let target = ensure_confined_write_target(&canon_root, &canon_root, &clean_name)?;
            if target.exists() && !overwrite {
                return Err(DomainError::Conflict(format!(
                    "runbook page '{clean_name}' already exists (set overwrite=true to replace)"
                )));
            }
            atomic_write_bytes(&target, text.as_bytes())?;
            load_page_from_path(&canon_root, &target)
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))?
    }

    pub async fn runbook_upload_asset(
        &self,
        actor: &ActorContext,
        filename: &str,
        bytes: Vec<u8>,
        _mime_type: Option<&str>,
    ) -> DomainResult<RunbookUploadedAsset> {
        require_runbook_scope(actor, PermissionScope::Control)?;
        if bytes.is_empty() {
            return Err(DomainError::Validation(
                "asset payload cannot be empty".into(),
            ));
        }
        if bytes.len() > MAX_RUNBOOK_ASSET_BYTES {
            return Err(DomainError::Validation(
                "uploaded asset exceeds 20 MiB limit".into(),
            ));
        }
        let (clean_name, content_type) = sanitize_asset_filename(filename)?;
        let root = self.runbook_dir();

        tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let assets_dir = canon_root.join(RUNBOOK_ASSETS_DIR_NAME);
            if !assets_dir.exists() {
                fs::create_dir_all(&assets_dir).map_err(|err| {
                    DomainError::Internal(format!("failed to create _assets directory: {err}"))
                })?;
            }

            // Avoid clobbering existing assets of the same name by appending a short suffix if needed
            let mut final_name = clean_name.clone();
            let candidate = assets_dir.join(&final_name);
            if candidate.exists() {
                let stem = Path::new(&clean_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("asset");
                let ext = Path::new(&clean_name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("bin");
                let stamp = Utc::now().format("%Y%m%d-%H%M%S");
                final_name = format!("{stem}-{stamp}.{ext}");
            }

            let target = ensure_confined_write_target(&canon_root, &assets_dir, &final_name)?;
            let size_bytes = bytes.len();
            atomic_write_bytes(&target, &bytes)?;

            let url = format!("/api/runbook/assets/{final_name}");
            let is_pdf = content_type == "application/pdf";
            let alt = Path::new(&final_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&final_name);
            let markdown = if is_pdf {
                format!("[{final_name}]({url})")
            } else {
                format!("![{alt}]({url})")
            };

            Ok(RunbookUploadedAsset {
                kind: "asset".to_string(),
                filename: final_name,
                url,
                markdown,
                content_type,
                size_bytes,
            })
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))?
    }

    pub async fn runbook_read_asset(
        &self,
        actor: &ActorContext,
        filename: &str,
    ) -> DomainResult<(Vec<u8>, String)> {
        require_runbook_scope(actor, PermissionScope::Observe)?;
        let single = validate_single_segment_name(filename, "asset filename")?;
        let ext = Path::new(&single)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .ok_or_else(|| {
                DomainError::Validation("asset filename must include extension".into())
            })?;
        if !ALLOWED_ASSET_EXTENSIONS.contains(&ext.as_str()) {
            return Err(DomainError::Validation("disallowed asset extension".into()));
        }
        let content_type = asset_content_type(&ext).to_string();
        let root = self.runbook_dir();

        tokio::task::spawn_blocking(move || {
            let canon_root = canonicalize_root(&root)?;
            let assets_dir = canon_root.join(RUNBOOK_ASSETS_DIR_NAME);
            let canon_assets = fs::canonicalize(&assets_dir)
                .map_err(|_| DomainError::NotFound("runbook asset not found".into()))?;
            if !canon_assets.starts_with(&canon_root) {
                return Err(DomainError::Validation(
                    "assets directory escapes runbook root".into(),
                ));
            }
            let target = canon_assets.join(&single);
            let resolved = ensure_confined_existing(&canon_assets, &target)?;
            let meta = fs::metadata(&resolved)
                .map_err(|_| DomainError::NotFound("runbook asset not found".into()))?;
            if meta.len() as usize > MAX_RUNBOOK_ASSET_BYTES {
                return Err(DomainError::Validation("asset exceeds size limit".into()));
            }
            let data = fs::read(&resolved)
                .map_err(|err| DomainError::Internal(format!("failed to read asset: {err}")))?;
            Ok((data, content_type))
        })
        .await
        .map_err(|e| DomainError::Internal(format!("runbook task failed: {e}")))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_frontmatter_and_extracts_headings_ignoring_code_fences() {
        let md = r#"---
title: Network & VLANs
slug: network-vlans
category: Networking
order: 1
updated: 2026-12-28
summary: Core switching and VLAN layout
tags: [unifi, vlan, firewall]
custom_key: keep-me
---

# Network & VLANs

## Core Switch

```bash
# Not a heading inside fence
echo "hello"
```

### VLAN Table

## Firewall Rules
"#;
        let (fm, body) = split_frontmatter(md);
        assert_eq!(fm.title.as_deref(), Some("Network & VLANs"));
        assert_eq!(fm.slug.as_deref(), Some("network-vlans"));
        assert_eq!(fm.category.as_deref(), Some("Networking"));
        assert_eq!(fm.order, Some(1));
        assert_eq!(fm.tags, vec!["unifi", "vlan", "firewall"]);
        assert_eq!(fm.extra_lines, vec!["custom_key: keep-me"]);

        let headings = extract_headings(&body);
        assert_eq!(headings.len(), 4);
        assert_eq!(headings[0].id, "network-vlans");
        assert_eq!(headings[1].id, "core-switch");
        assert_eq!(headings[2].id, "vlan-table");
        assert_eq!(headings[3].id, "firewall-rules");
    }

    #[test]
    fn rejects_path_traversal_and_bad_extensions() {
        assert!(sanitize_markdown_filename("../secret.md").is_err());
        assert!(sanitize_markdown_filename(".hidden.md").is_err());
        assert!(sanitize_markdown_filename("notes.txt").is_err());
        assert!(sanitize_markdown_filename("sub/page.md").is_err());
        assert!(sanitize_asset_filename("../../etc/passwd").is_err());
        assert!(sanitize_asset_filename("script.exe").is_err());
        let (clean, ct) = sanitize_asset_filename("My Diagram (v2).PNG").unwrap_or_default();
        assert_eq!(clean, "my-diagram-v2.png");
        assert_eq!(ct, "image/png");
    }

    #[test]
    fn ignores_synology_system_dirs_and_sorts_home_first() {
        let dir = tempfile::tempdir().ok();
        let Some(dir) = dir else {
            return;
        };
        let root = dir.path();
        let _ = fs::create_dir_all(root.join("#recycle"));
        let _ = fs::create_dir_all(root.join("@eaDir"));
        let _ = fs::create_dir_all(root.join("_assets"));
        let _ = fs::write(
            root.join("README.md"),
            "---\ntitle: Home\nslug: home\ncategory: Overview\norder: 0\n---\n# Home\n",
        );
        let _ = fs::write(
            root.join("02-storage.md"),
            "---\ntitle: Storage\nslug: storage\ncategory: Storage\norder: 2\n---\n# Storage\n",
        );
        let _ = fs::write(
            root.join("01-network.md"),
            "---\ntitle: Network\nslug: network\ncategory: Networking\norder: 1\n---\n# Network\n",
        );
        let _ = fs::write(root.join(".DS_Store"), "ignore");

        let canon = canonicalize_root(root).ok();
        let Some(canon) = canon else {
            return;
        };
        let pages = list_all_pages_internal(&canon).unwrap_or_default();
        assert_eq!(pages.len(), 3);
        assert_eq!(pages[0].slug, "home");
        assert_eq!(pages[1].slug, "network");
        assert_eq!(pages[2].slug, "storage");
    }
}
