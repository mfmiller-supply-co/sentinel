//! Secure file containment, NAS photo discovery, bounded ZIP extraction,
//! image thumbnail caching, and local per-page PDF text extraction for Sentinel House.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};

use image::imageops::FilterType;
use sentinel_core::{DomainError, DomainResult, HouseAttachmentCandidate};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct HouseStorageConfig {
    /// Explicitly configured read-only NAS photo folder (None when unconfigured).
    pub nas_photo_root: Option<PathBuf>,
    /// Sentinel-managed writable directory for uploaded files and extracted bundle PDFs.
    pub managed_files_dir: PathBuf,
    /// Application-managed cache directory for derived thumbnails and temporary artifacts.
    pub cache_dir: PathBuf,
    pub max_upload_bytes: usize,
    pub max_zip_entries: usize,
    pub max_zip_uncompressed_bytes: u64,
}

impl Default for HouseStorageConfig {
    fn default() -> Self {
        Self {
            nas_photo_root: None,
            managed_files_dir: PathBuf::from("./data/house-files"),
            cache_dir: PathBuf::from("./data/house-cache"),
            max_upload_bytes: 150 * 1024 * 1024,
            max_zip_entries: 256,
            max_zip_uncompressed_bytes: 250 * 1024 * 1024,
        }
    }
}

/// Validates a root-relative path string (no absolute paths, no `..`, no NUL, no drive prefix).
pub fn validate_relative_path(relative: &str) -> DomainResult<PathBuf> {
    let trimmed = relative.trim();
    if trimmed.is_empty() {
        return Err(DomainError::Validation(
            "relative path cannot be empty".into(),
        ));
    }
    if trimmed.contains('\0') || trimmed.contains('\\') || trimmed.starts_with('/') {
        return Err(DomainError::Validation(format!(
            "disallowed characters or leading slash in path '{trimmed}'"
        )));
    }
    let mut clean = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.contains(':') {
                    return Err(DomainError::Validation(format!(
                        "disallowed path segment '{s}'"
                    )));
                }
                clean.push(seg);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(DomainError::Validation(format!(
                    "path traversal rejected for '{trimmed}'"
                )));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(DomainError::Validation(
            "relative path resolves to empty".into(),
        ));
    }
    Ok(clean)
}

/// Resolves an existing file inside `root` while strictly defending against both `../` traversal
/// AND symlink escapes pointing outside `root`.
pub fn resolve_contained_existing_file(root: &Path, relative: &str) -> DomainResult<PathBuf> {
    let rel = validate_relative_path(relative)?;
    let canon_root = fs::canonicalize(root).map_err(|e| {
        DomainError::NotFound(format!(
            "storage root unavailable ({}): {e}",
            root.display()
        ))
    })?;
    let candidate = canon_root.join(&rel);
    let canon_target = fs::canonicalize(&candidate).map_err(|_| {
        DomainError::NotFound(format!(
            "attachment file not found at relative path '{relative}'"
        ))
    })?;
    if !canon_target.starts_with(&canon_root) {
        return Err(DomainError::Forbidden(format!(
            "path '{relative}' escapes configured storage root"
        )));
    }
    let meta = fs::metadata(&canon_target)
        .map_err(|e| DomainError::Internal(format!("stat failed: {e}")))?;
    if !meta.is_file() {
        return Err(DomainError::Validation(format!(
            "path '{relative}' is not a regular file"
        )));
    }
    Ok(canon_target)
}

/// Evaluates whether a configured storage root is unconfigured, available, or unavailable.
#[must_use]
pub fn evaluate_root_availability(configured_path: Option<&str>) -> String {
    let Some(raw) = configured_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return "unconfigured".into();
    };
    let p = Path::new(raw);
    match fs::metadata(p) {
        Ok(m) if m.is_dir() => "available".into(),
        _ => "unavailable".into(),
    }
}

/// Computes SHA-256 hex digest and byte length of a file by streaming in 64 KiB chunks.
pub fn sha256_file(path: &Path) -> DomainResult<(String, u64)> {
    let mut f = File::open(path).map_err(|e| DomainError::Internal(format!("open failed: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| DomainError::Internal(format!("read failed: {e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

#[derive(Debug, Clone)]
pub struct DiscoveredRootFile {
    pub relative_path: String,
    pub filename_lower: String,
    pub canonical_path: PathBuf,
    pub byte_size: u64,
}

/// Walks ONLY inside `root` (bounded depth = 8, bounded files = 25,000), ignoring symlinks
/// that point outside `root`. Never scans outside the selected folder.
pub fn index_root_files_safely(
    root: &Path,
) -> DomainResult<HashMap<String, Vec<DiscoveredRootFile>>> {
    let canon_root = fs::canonicalize(root)
        .map_err(|e| DomainError::NotFound(format!("NAS/storage root unavailable: {e}")))?;
    let mut by_filename: HashMap<String, Vec<DiscoveredRootFile>> = HashMap::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(canon_root.clone(), 0)];
    let mut seen_count = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if depth > 8 || seen_count >= 25_000 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if seen_count >= 25_000 {
                break;
            }
            let path = entry.path();
            let Ok(sym_meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            let Ok(canon) = fs::canonicalize(&path) else {
                continue;
            };
            if !canon.starts_with(&canon_root) {
                // Strictly refuse symlink escapes outside configured root
                continue;
            }
            if sym_meta.file_type().is_dir() {
                stack.push((canon, depth + 1));
            } else if canon.is_file() {
                let Ok(rel) = canon.strip_prefix(&canon_root) else {
                    continue;
                };
                let rel_str = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                let fname = canon
                    .file_name()
                    .map(|n| n.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                let byte_size = fs::metadata(&canon).map(|m| m.len()).unwrap_or(0);
                by_filename
                    .entry(fname.clone())
                    .or_default()
                    .push(DiscoveredRootFile {
                        relative_path: rel_str,
                        filename_lower: fname,
                        canonical_path: canon,
                        byte_size,
                    });
                seen_count += 1;
            }
        }
    }
    Ok(by_filename)
}

#[derive(Debug, Clone)]
pub struct NasPhotoResolution {
    pub resolution_status: String,
    pub matched_relative_path: Option<String>,
    pub discovered_sha256: Option<String>,
    pub byte_size: Option<i64>,
    pub candidates: Vec<HouseAttachmentCandidate>,
}

/// Resolves a photo reference against an indexed NAS folder.
/// Never silently picks among duplicate filenames; preserves both source and discovered hashes.
#[must_use]
pub fn resolve_photo_from_index(
    index: &HashMap<String, Vec<DiscoveredRootFile>>,
    expected_relative_path: Option<&str>,
    filename: &str,
    source_sha256: Option<&str>,
) -> NasPhotoResolution {
    let key = filename.trim().to_ascii_lowercase();
    let Some(matches) = index.get(&key) else {
        return NasPhotoResolution {
            resolution_status: "missing".into(),
            matched_relative_path: None,
            discovered_sha256: None,
            byte_size: None,
            candidates: Vec::new(),
        };
    };

    // Prefer exact relative path match ONLY if uniquely present
    if let Some(exp) = expected_relative_path
        && let Some(exact) = matches
            .iter()
            .find(|m| m.relative_path.eq_ignore_ascii_case(exp))
        && matches.len() == 1
    {
        return build_single_resolution(exact, source_sha256);
    }

    if matches.len() == 1 {
        return build_single_resolution(&matches[0], source_sha256);
    }

    // Multiple files with the same filename: surface ALL candidates for explicit user review
    let mut candidates = Vec::with_capacity(matches.len());
    for item in matches {
        if let Ok((sha, sz)) = sha256_file(&item.canonical_path) {
            candidates.push(HouseAttachmentCandidate {
                storage_root_id: "nas_photos".into(),
                root_relative_path: item.relative_path.clone(),
                byte_size: sz,
                matches_source_sha256: source_sha256.is_some_and(|s| s.eq_ignore_ascii_case(&sha)),
                sha256: sha,
            });
        }
    }
    candidates.sort_by(|a, b| a.root_relative_path.cmp(&b.root_relative_path));
    NasPhotoResolution {
        resolution_status: "ambiguous".into(),
        matched_relative_path: None,
        discovered_sha256: None,
        byte_size: None,
        candidates,
    }
}

fn build_single_resolution(
    file: &DiscoveredRootFile,
    source_sha256: Option<&str>,
) -> NasPhotoResolution {
    match sha256_file(&file.canonical_path) {
        Ok((sha, sz)) => {
            let exact = source_sha256.is_some_and(|s| s.eq_ignore_ascii_case(&sha));
            let status = if source_sha256.is_none() || exact {
                "matched_exact"
            } else {
                "candidate_hash_differs"
            };
            NasPhotoResolution {
                resolution_status: status.into(),
                matched_relative_path: Some(file.relative_path.clone()),
                discovered_sha256: Some(sha.clone()),
                byte_size: Some(sz as i64),
                candidates: vec![HouseAttachmentCandidate {
                    storage_root_id: "nas_photos".into(),
                    root_relative_path: file.relative_path.clone(),
                    byte_size: sz,
                    sha256: sha,
                    matches_source_sha256: exact,
                }],
            }
        }
        Err(_) => NasPhotoResolution {
            resolution_status: "missing".into(),
            matched_relative_path: None,
            discovered_sha256: None,
            byte_size: None,
            candidates: Vec::new(),
        },
    }
}

/// Safely extracts a ZIP archive into `dest_dir` with strict entry count, uncompressed byte cap,
/// symlink rejection, and path traversal checks.
pub fn extract_zip_safely(
    zip_bytes: &[u8],
    dest_dir: &Path,
    max_entries: usize,
    max_uncompressed_bytes: u64,
) -> DomainResult<Vec<String>> {
    let cursor = Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(cursor)
        .map_err(|e| DomainError::Validation(format!("invalid ZIP archive: {e}")))?;

    if archive.len() > max_entries {
        return Err(DomainError::Validation(format!(
            "ZIP archive exceeds maximum entry limit ({} > {max_entries})",
            archive.len()
        )));
    }

    fs::create_dir_all(dest_dir)
        .map_err(|e| DomainError::Internal(format!("failed creating extraction dir: {e}")))?;
    let canon_dest = fs::canonicalize(dest_dir)
        .map_err(|e| DomainError::Internal(format!("failed canonicalizing extraction dir: {e}")))?;

    let mut total_uncompressed = 0u64;
    let mut extracted = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| DomainError::Validation(format!("corrupt ZIP entry {i}: {e}")))?;
        let raw_name = entry
            .name()
            .map_err(|e| DomainError::Validation(format!("invalid ZIP entry name {i}: {e}")))?
            .into_owned();
        if raw_name.ends_with('/') {
            continue;
        }
        // Reject macOS resource-fork noise cleanly without failing
        if raw_name.starts_with("__MACOSX/") {
            continue;
        }
        if entry.is_symlink() {
            return Err(DomainError::Validation(format!(
                "ZIP symlink entry rejected: '{raw_name}'"
            )));
        }
        let rel = validate_relative_path(&raw_name)?;
        let declared_size = entry.size();
        total_uncompressed = total_uncompressed.saturating_add(declared_size);
        if total_uncompressed > max_uncompressed_bytes {
            return Err(DomainError::Validation(format!(
                "ZIP uncompressed size exceeds limit ({max_uncompressed_bytes} bytes)"
            )));
        }

        let target = canon_dest.join(&rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| DomainError::Internal(format!("failed creating parent dir: {e}")))?;
            let canon_parent = fs::canonicalize(parent).map_err(|e| {
                DomainError::Internal(format!("failed canonicalizing parent dir: {e}"))
            })?;
            if !canon_parent.starts_with(&canon_dest) {
                return Err(DomainError::Forbidden(format!(
                    "ZIP entry escapes extraction root: '{raw_name}'"
                )));
            }
        }

        let mut out = File::create(&target)
            .map_err(|e| DomainError::Internal(format!("failed writing ZIP entry: {e}")))?;
        let mut written = 0u64;
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| DomainError::Validation(format!("ZIP read error: {e}")))?;
            if n == 0 {
                break;
            }
            written += n as u64;
            if written > max_uncompressed_bytes {
                return Err(DomainError::Validation(
                    "ZIP entry exceeded uncompressed limit during stream read".into(),
                ));
            }
            std::io::Write::write_all(&mut out, &buf[..n])
                .map_err(|e| DomainError::Internal(format!("write failed: {e}")))?;
        }
        let rel_str = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        extracted.push(rel_str);
    }

    Ok(extracted)
}

/// Extracts readable string operands from a page's PDF content stream as a fallback
/// when `lopdf::Document::extract_text` fails on custom/legacy font dictionaries.
fn extract_page_content_strings(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> String {
    let Ok(raw_bytes) = doc.get_page_content(page_id) else {
        return String::new();
    };
    let Ok(content) = lopdf::content::Content::decode(&raw_bytes) else {
        return String::new();
    };
    let mut buf = String::new();
    let push_bytes = |out: &mut String, bytes: &[u8]| {
        let mut prev_space = out.ends_with(' ');
        for &b in bytes {
            if (0x20..=0x7E).contains(&b) {
                let c = b as char;
                if c == ' ' {
                    if !prev_space {
                        out.push(' ');
                        prev_space = true;
                    }
                } else {
                    out.push(c);
                    prev_space = false;
                }
            }
        }
    };
    for op in &content.operations {
        match op.operator.as_str() {
            "Tj" | "'" | "\"" => {
                for operand in &op.operands {
                    if let Ok(bytes) = operand.as_str() {
                        push_bytes(&mut buf, bytes);
                        buf.push(' ');
                    }
                }
            }
            "TJ" => {
                for operand in &op.operands {
                    if let Ok(arr) = operand.as_array() {
                        for item in arr {
                            if let Ok(bytes) = item.as_str() {
                                push_bytes(&mut buf, bytes);
                            } else if let Ok(num) = item.as_i64()
                                && num < -120
                            {
                                buf.push(' ');
                            } else if let Ok(num) = item.as_f32()
                                && num < -120.0
                            {
                                buf.push(' ');
                            }
                        }
                        buf.push(' ');
                    }
                }
            }
            "Td" | "TD" | "T*" | "ET" if !buf.ends_with(' ') => {
                buf.push(' ');
            }
            _ => {}
        }
    }
    buf
}

fn try_pdftotext_pages(pdf_path: &Path) -> Option<Vec<(i32, String)>> {
    let output = std::process::Command::new("pdftotext")
        .arg("-enc")
        .arg("UTF-8")
        .arg(pdf_path)
        .arg("-")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut pages = Vec::new();
    for (idx, raw_page) in text.split('\x0c').enumerate() {
        let cleaned = raw_page
            .replace('\0', " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !cleaned.is_empty() || idx == 0 {
            pages.push(((idx + 1) as i32, cleaned));
        }
    }
    if pages.iter().any(|(_, t)| !t.is_empty()) {
        Some(pages)
    } else {
        None
    }
}

/// Extracts searchable per-page text from a local PDF file using pure-Rust `lopdf`
/// (with content-stream fallback and optional `pdftotext` fallback if installed),
/// preserving exact 1-based page numbers.
pub fn extract_pdf_pages_text(pdf_path: &Path) -> DomainResult<Vec<(i32, String)>> {
    let doc = lopdf::Document::load(pdf_path)
        .map_err(|e| DomainError::Validation(format!("failed to parse PDF: {e}")))?;
    let pages = doc.get_pages();
    let mut out = Vec::with_capacity(pages.len());
    for (&page_num, &page_id) in &pages {
        let primary = doc.extract_text(&[page_num]).unwrap_or_default();
        let raw_text = if primary.trim().is_empty() {
            extract_page_content_strings(&doc, page_id)
        } else {
            primary
        };
        let cleaned = raw_text
            .replace('\0', " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        out.push((page_num as i32, cleaned));
    }
    if out.iter().all(|(_, t)| t.is_empty())
        && let Some(cli_pages) = try_pdftotext_pages(pdf_path)
    {
        return Ok(cli_pages);
    }
    Ok(out)
}

/// Generates (or returns cached) a JPEG thumbnail (max 480px) in the application cache directory.
pub fn ensure_image_thumbnail(
    source_path: &Path,
    cache_dir: &Path,
    attachment_id: &str,
) -> DomainResult<PathBuf> {
    let thumbs_dir = cache_dir.join("thumbs");
    fs::create_dir_all(&thumbs_dir)
        .map_err(|e| DomainError::Internal(format!("failed creating thumbs dir: {e}")))?;
    let safe_id: String = attachment_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let thumb_path = thumbs_dir.join(format!("{safe_id}.jpg"));
    if thumb_path.is_file() {
        return Ok(thumb_path);
    }
    let img = image::open(source_path).map_err(|e| {
        DomainError::Validation(format!("failed decoding image for thumbnail: {e}"))
    })?;
    let resized = img.resize(480, 480, FilterType::Triangle);
    resized
        .to_rgb8()
        .save_with_format(&thumb_path, image::ImageFormat::Jpeg)
        .map_err(|e| DomainError::Internal(format!("failed saving JPEG thumbnail: {e}")))?;
    Ok(thumb_path)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn path_containment_blocks_traversal_and_symlink_escape() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("root");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(root.join("ok.txt"), b"hello").unwrap();
        let secret = outside.join("secret.txt");
        fs::write(&secret, b"top-secret").unwrap();

        assert!(resolve_contained_existing_file(&root, "ok.txt").is_ok());
        assert!(resolve_contained_existing_file(&root, "../outside/secret.txt").is_err());
        assert!(resolve_contained_existing_file(&root, "/etc/passwd").is_err());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, root.join("escape.txt")).unwrap();
            assert!(resolve_contained_existing_file(&root, "escape.txt").is_err());
        }
    }

    #[test]
    fn nas_photo_resolver_surfaces_ambiguity_and_hash_differences() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::create_dir_all(root.join("b")).unwrap();
        fs::write(root.join("a/IMG_1000.jpeg"), b"full-res-version-1").unwrap();
        fs::write(root.join("b/IMG_1000.jpeg"), b"full-res-version-2").unwrap();
        fs::write(root.join("a/IMG_2000.jpeg"), b"full-res-original").unwrap();

        let idx = index_root_files_safely(root).unwrap();

        // Ambiguous duplicate filename must NEVER silently choose one
        let amb = resolve_photo_from_index(&idx, None, "IMG_1000.jpeg", Some("deadbeef"));
        assert_eq!(amb.resolution_status, "ambiguous");
        assert!(amb.matched_relative_path.is_none());
        assert_eq!(amb.candidates.len(), 2);

        // Unambiguous filename with different hash (full-res NAS vs resized chat upload)
        let diff = resolve_photo_from_index(&idx, None, "IMG_2000.jpeg", Some("chat_hash_123"));
        assert_eq!(diff.resolution_status, "candidate_hash_differs");
        assert_eq!(
            diff.matched_relative_path.as_deref(),
            Some("a/IMG_2000.jpeg")
        );
        assert!(diff.discovered_sha256.is_some());
    }

    #[test]
    fn zip_extraction_rejects_escaping_paths_and_enforces_limits() {
        let dir = tempdir().unwrap();
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("../evil.txt", opts).unwrap();
            zw.write_all(b"pwn").unwrap();
            zw.finish().unwrap();
        }
        let err = extract_zip_safely(buf.get_ref(), dir.path(), 32, 1024 * 1024);
        assert!(err.is_err());
    }
}
