//! Native Rust SSRF guard, SVG/HTML sanitizer, content-addressed asset cache,
//! RSS 2.0 / Atom 1.0 / OPML / Bookmark HTML parsers, and HTTP/TCP health prober.

use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use reqwest::header::{
    CONTENT_TYPE, ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED, LOCATION,
};
use sentinel_core::{
    AppHealthConfig, AppHealthState, AppHealthStatus, FeedArticle, HealthCheckKind, IconRef,
    LauncherApp, LauncherDiscoverySuggestion, Resource, ResourceKind,
};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;

/// Maximum permitted remote icon / upload size (2 MiB).
pub const MAX_ASSET_BYTES: usize = 2 * 1024 * 1024;
/// Maximum permitted RSS/Atom feed body size (4 MiB).
pub const MAX_FEED_BYTES: usize = 4 * 1024 * 1024;

/// Validates an outbound URL against SSRF & DNS-rebinding policies.
/// Always blocks non-HTTP(S) schemes, loopback, link-local / cloud metadata (169.254.169.254),
/// unspecified, and multicast targets. Blocks private RFC1918/ULA addresses unless
/// `allow_local_lan` is explicitly authorized for local household infrastructure monitoring.
pub async fn validate_outbound_url(
    raw_url: &str,
    allow_local_lan: bool,
) -> Result<(reqwest::Url, Vec<SocketAddr>), String> {
    let url = reqwest::Url::parse(raw_url.trim()).map_err(|e| format!("invalid URL: {e}"))?;
    match url.scheme() {
        "http" | "https" => {}
        other => return Err(format!("disallowed URL scheme: {other}")),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with embedded credentials are not permitted".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?;
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return Err("loopback hostname is blocked by SSRF policy".into());
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "unknown port".to_string())?;

    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS resolution failed for {host}: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("DNS returned no addresses for {host}"));
    }

    for addr in &addrs {
        validate_ip(addr.ip(), allow_local_lan)?;
    }

    Ok((url, addrs))
}

pub fn validate_ip(ip: IpAddr, allow_local_lan: bool) -> Result<(), String> {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
            {
                return Err(format!("blocked destination IP {v4}"));
            }
            // CGNAT 100.64.0.0/10
            let oct = v4.octets();
            let is_cgnat = oct[0] == 100 && (oct[1] & 0b1100_0000) == 64;
            if (v4.is_private() || is_cgnat) && !allow_local_lan {
                return Err(format!(
                    "private LAN IP {v4} requires explicit local monitoring authorization"
                ));
            }
            Ok(())
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return validate_ip(IpAddr::V4(mapped), allow_local_lan);
            }
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return Err(format!("blocked destination IPv6 {v6}"));
            }
            let seg0 = v6.segments()[0];
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            let is_ula = (seg0 & 0xfe00) == 0xfc00;
            if is_link_local {
                return Err(format!("blocked link-local IPv6 {v6}"));
            }
            if is_ula && !allow_local_lan {
                return Err(format!(
                    "private ULA IPv6 {v6} requires explicit local monitoring authorization"
                ));
            }
            Ok(())
        }
    }
}

pub struct SafeHttpResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub body: Vec<u8>,
    pub final_url: String,
    pub not_modified: bool,
}

/// Performs an SSRF-checked HTTP GET with manual hop-by-hop redirect validation (max 3 redirects),
/// conditional request headers, timeout, and strict body byte cap.
pub async fn safe_http_get(
    raw_url: &str,
    allow_local_lan: bool,
    etag: Option<&str>,
    last_modified: Option<&str>,
    max_bytes: usize,
    timeout: Duration,
) -> Result<SafeHttpResponse, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .user_agent("Sentinel/0.1 (+https://sentinel.local)")
        .danger_accept_invalid_certs(allow_local_lan)
        .build()
        .map_err(|e| format!("http client build failed: {e}"))?;

    let mut current_url = raw_url.to_string();
    for _hop in 0..=3 {
        let (parsed, _addrs) = validate_outbound_url(&current_url, allow_local_lan).await?;
        let mut req = client.get(parsed.clone());
        if let Some(et) = etag {
            req = req.header(IF_NONE_MATCH, et);
        }
        if let Some(lm) = last_modified {
            req = req.header(IF_MODIFIED_SINCE, lm);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("outbound request failed: {e}"))?;
        let status = resp.status();

        if status.is_redirection() {
            if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                let next = parsed
                    .join(loc)
                    .map_err(|e| format!("invalid redirect target: {e}"))?;
                current_url = next.to_string();
                continue;
            }
            return Err(format!("redirect HTTP {status} missing Location header"));
        }

        let resp_etag = resp
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let resp_lm = resp
            .headers()
            .get(LAST_MODIFIED)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let resp_ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);

        if status == reqwest::StatusCode::NOT_MODIFIED {
            return Ok(SafeHttpResponse {
                status: 304,
                content_type: resp_ct,
                etag: resp_etag,
                last_modified: resp_lm,
                body: Vec::new(),
                final_url: parsed.to_string(),
                not_modified: true,
            });
        }

        if let Some(len) = resp.content_length()
            && (len as usize) > max_bytes
        {
            return Err(format!(
                "response exceeds maximum size limit ({len} > {max_bytes} bytes)"
            ));
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("failed reading response body: {e}"))?;
        if bytes.len() > max_bytes {
            return Err(format!(
                "response body exceeds maximum size limit ({} > {max_bytes} bytes)",
                bytes.len()
            ));
        }

        return Ok(SafeHttpResponse {
            status: status.as_u16(),
            content_type: resp_ct,
            etag: resp_etag,
            last_modified: resp_lm,
            body: bytes.to_vec(),
            final_url: parsed.to_string(),
            not_modified: false,
        });
    }

    Err("too many HTTP redirects".into())
}

/// Strictly sanitizes SVG content: strips `<script>`, `<foreignObject>`, `<iframe>`, `<object>`,
/// `<embed>`, inline event handlers (`on*`), `javascript:`/`data:` URIs, and external `<image>`/`<use>` links.
pub fn sanitize_svg(input: &str) -> Result<String, String> {
    if input.len() > MAX_ASSET_BYTES {
        return Err("SVG exceeds size limit".into());
    }
    let trimmed = input.trim();
    if !trimmed.contains("<svg") {
        return Err("not a valid SVG document".into());
    }
    let doc = roxmltree::Document::parse(trimmed).map_err(|e| format!("invalid SVG XML: {e}"))?;
    let root = doc.root_element();
    if !root.tag_name().name().eq_ignore_ascii_case("svg") {
        return Err("SVG root element must be <svg>".into());
    }
    let mut out = String::with_capacity(trimmed.len());
    render_sanitized_svg_node(root, &mut out);
    Ok(out)
}

fn render_sanitized_svg_node(node: roxmltree::Node<'_, '_>, out: &mut String) {
    if node.is_text() {
        if let Some(t) = node.text() {
            out.push_str(&escape_xml_text(t));
        }
        return;
    }
    if !node.is_element() {
        return;
    }
    let tag_lower = node.tag_name().name().to_ascii_lowercase();
    let canonical_tag = match tag_lower.as_str() {
        "svg" => "svg",
        "g" => "g",
        "path" => "path",
        "circle" => "circle",
        "ellipse" => "ellipse",
        "rect" => "rect",
        "line" => "line",
        "polyline" => "polyline",
        "polygon" => "polygon",
        "defs" => "defs",
        "lineargradient" => "linearGradient",
        "radialgradient" => "radialGradient",
        "stop" => "stop",
        "clippath" => "clipPath",
        "mask" => "mask",
        "title" => "title",
        "desc" => "desc",
        "symbol" => "symbol",
        "text" => "text",
        "tspan" => "tspan",
        _ => return,
    };

    out.push('<');
    out.push_str(canonical_tag);
    if canonical_tag == "svg" {
        out.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
    }
    for attr in node.attributes() {
        let name = attr.name();
        let lower = name.to_ascii_lowercase();
        if lower == "xmlns"
            || lower.starts_with("on")
            || lower == "href"
            || lower == "xlink:href"
            || lower == "style"
        {
            continue;
        }
        let val = attr.value();
        let val_lower = val.to_ascii_lowercase();
        if val_lower.contains("javascript:")
            || val_lower.contains("vbscript:")
            || val_lower.contains("data:")
            || val_lower.contains("url(http")
        {
            continue;
        }
        out.push(' ');
        out.push_str(name);
        out.push_str("=\"");
        out.push_str(&escape_xml_attr(val));
        out.push('"');
    }
    out.push('>');
    for child in node.children() {
        render_sanitized_svg_node(child, out);
    }
    out.push_str("</");
    out.push_str(canonical_tag);
    out.push('>');
}

/// Sanitizes untrusted RSS/Atom article HTML to safe readable markup: removes scripts, iframes,
/// forms, styles, event handlers, javascript URLs, and 1x1 tracking pixels while preserving images,
/// links, tables, blockquotes, and code blocks.
#[must_use]
pub fn sanitize_article_html(raw: &str) -> String {
    sanitize_article_html_with_base(raw, None)
}

#[must_use]
pub fn sanitize_article_html_with_base(raw: &str, base_url: Option<&str>) -> String {
    let base = base_url.and_then(|u| reqwest::Url::parse(u).ok());
    let resolve_http = |raw_u: &str| -> Option<String> {
        let trimmed = raw_u.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("javascript:")
            || trimmed.starts_with("data:")
            || trimmed.starts_with("vbscript:")
        {
            return None;
        }
        if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
            return Some(trimmed.to_string());
        }
        if let Some(ref b) = base
            && let Ok(joined) = b.join(trimmed)
            && matches!(joined.scheme(), "http" | "https")
        {
            return Some(joined.to_string());
        }
        None
    };

    let mut out = String::with_capacity(raw.len().min(65_536));
    let mut chars = raw.chars().peekable();
    let mut skip_tag: Option<String> = None;
    let mut skip_depth: usize = 0;

    while let Some(c) = chars.next() {
        if c == '<' {
            let mut tag_buf = String::new();
            for tc in chars.by_ref() {
                if tc == '>' {
                    break;
                }
                tag_buf.push(tc);
            }
            let trimmed = tag_buf.trim();
            if trimmed.is_empty() || trimmed.starts_with('!') || trimmed.starts_with('?') {
                continue;
            }
            let is_close = trimmed.starts_with('/');
            let is_self_close = trimmed.ends_with('/');
            let body = trimmed.trim_start_matches('/').trim_end_matches('/').trim();
            let mut parts = body.split_whitespace();
            let tag_name = parts.next().unwrap_or("").to_ascii_lowercase();

            if let Some(ref skipping) = skip_tag {
                if tag_name == *skipping {
                    if is_close {
                        skip_depth = skip_depth.saturating_sub(1);
                        if skip_depth == 0 {
                            skip_tag = None;
                        }
                    } else if !is_self_close {
                        skip_depth += 1;
                    }
                }
                continue;
            }

            if matches!(
                tag_name.as_str(),
                "script"
                    | "style"
                    | "noscript"
                    | "iframe"
                    | "object"
                    | "embed"
                    | "form"
                    | "input"
                    | "button"
                    | "select"
                    | "textarea"
                    | "svg"
                    | "nav"
                    | "footer"
            ) {
                if !is_close && !is_self_close {
                    skip_tag = Some(tag_name);
                    skip_depth = 1;
                }
                continue;
            }

            if tag_name == "img" {
                if is_close {
                    continue;
                }
                let width_attr = extract_attr(body, "width");
                let height_attr = extract_attr(body, "height");
                let is_tracking_pixel = matches!(width_attr.as_deref(), Some("1" | "0"))
                    || matches!(height_attr.as_deref(), Some("1" | "0"));
                if is_tracking_pixel {
                    continue;
                }
                let src = extract_attr(body, "src")
                    .or_else(|| extract_attr(body, "data-src"))
                    .or_else(|| extract_attr(body, "data-lazy-src"))
                    .and_then(|s| resolve_http(&s));
                if let Some(img_url) = src {
                    let alt = extract_attr(body, "alt").unwrap_or_default();
                    out.push_str("<img src=\"");
                    out.push_str(&escape_xml_attr(&img_url));
                    out.push_str("\" alt=\"");
                    out.push_str(&escape_xml_attr(&alt));
                    out.push_str("\" loading=\"lazy\" referrerpolicy=\"no-referrer\" />");
                }
                continue;
            }

            const SAFE_TAGS: &[&str] = &[
                "p",
                "br",
                "hr",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "ul",
                "ol",
                "li",
                "dl",
                "dt",
                "dd",
                "blockquote",
                "pre",
                "code",
                "strong",
                "b",
                "em",
                "i",
                "del",
                "s",
                "mark",
                "sub",
                "sup",
                "a",
                "span",
                "div",
                "figure",
                "figcaption",
                "table",
                "thead",
                "tbody",
                "tr",
                "th",
                "td",
            ];
            if !SAFE_TAGS.contains(&tag_name.as_str()) {
                continue;
            }

            if is_close {
                out.push_str("</");
                out.push_str(&tag_name);
                out.push('>');
            } else if tag_name == "br" || tag_name == "hr" {
                out.push('<');
                out.push_str(&tag_name);
                out.push_str(" />");
            } else if tag_name == "a" {
                let href = extract_attr(body, "href").and_then(|h| resolve_http(&h));
                if let Some(h) = href {
                    out.push_str("<a href=\"");
                    out.push_str(&escape_xml_attr(&h));
                    out.push_str("\" target=\"_blank\" rel=\"noopener noreferrer\">");
                } else {
                    out.push_str("<a>");
                }
            } else {
                out.push('<');
                out.push_str(&tag_name);
                out.push('>');
            }
        } else if skip_tag.is_none() {
            out.push(c);
        }
    }
    out
}

/// Extracts clean, readable full-article HTML from a fetched web page (Reader Mode).
/// Prefers `<article>` or `<main>` content blocks, preserves `og:image` hero photography,
/// strips navigation/chrome, and resolves relative image/link URLs cleanly.
#[must_use]
pub fn extract_readable_article_html(page_url: &str, raw_html: &str) -> Option<String> {
    let og_image = extract_meta_content(raw_html, "og:image")
        .or_else(|| extract_meta_content(raw_html, "twitter:image"));

    let candidate = extract_tag_inner(raw_html, "article")
        .filter(|s| strip_html_to_text(s).len() >= 180)
        .or_else(|| {
            extract_tag_inner(raw_html, "main").filter(|s| strip_html_to_text(s).len() >= 180)
        })
        .or_else(|| extract_tag_inner(raw_html, "body"))
        .unwrap_or(raw_html);

    // Strip header/aside blocks inside candidate before final sanitization
    let cleaned_chrome = strip_block_tags(candidate, &["header", "aside"]);
    let mut sanitized = sanitize_article_html_with_base(&cleaned_chrome, Some(page_url));

    if !sanitized.contains("<img ")
        && let Some(hero) = og_image
        && let Ok(base) = reqwest::Url::parse(page_url)
        && let Ok(joined) = base.join(hero.trim())
        && matches!(joined.scheme(), "http" | "https")
    {
        sanitized = format!(
            "<figure><img src=\"{}\" alt=\"\" loading=\"lazy\" referrerpolicy=\"no-referrer\" /></figure>{}",
            escape_xml_attr(joined.as_str()),
            sanitized
        );
    }

    let plain = strip_html_to_text(&sanitized);
    if plain.len() < 40 {
        return None;
    }
    Some(sanitized)
}

fn extract_tag_inner<'a>(html: &'a str, tag: &str) -> Option<&'a str> {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut best: Option<&'a str> = None;
    let mut search_from = 0usize;

    while let Some(rel) = lower[search_from..].find(&open_pat) {
        let start = search_from + rel;
        let after_name = start + open_pat.len();
        let next_ch = lower.as_bytes().get(after_name).copied().unwrap_or(b' ');
        if next_ch != b'>' && !next_ch.is_ascii_whitespace() {
            search_from = after_name;
            continue;
        }
        let Some(gt_rel) = lower[start..].find('>') else {
            break;
        };
        let content_start = start + gt_rel + 1;
        if let Some(close_rel) = lower[content_start..].find(&close_pat) {
            let slice = &html[content_start..content_start + close_rel];
            if best.is_none_or(|prev| slice.len() > prev.len()) {
                best = Some(slice);
            }
            search_from = content_start + close_rel + close_pat.len();
        } else {
            break;
        }
    }
    best
}

fn strip_block_tags(html: &str, tags: &[&str]) -> String {
    let mut out = String::with_capacity(html.len());
    let mut chars = html.chars().peekable();
    let mut skipping: Option<String> = None;
    let mut depth: usize = 0;

    while let Some(c) = chars.next() {
        if c == '<' {
            let mut buf = String::new();
            for tc in chars.by_ref() {
                if tc == '>' {
                    break;
                }
                buf.push(tc);
            }
            let trimmed = buf.trim();
            let is_close = trimmed.starts_with('/');
            let is_self_close = trimmed.ends_with('/');
            let name = trimmed
                .trim_start_matches('/')
                .trim_end_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();

            if let Some(ref active) = skipping {
                if name == *active {
                    if is_close {
                        depth = depth.saturating_sub(1);
                        if depth == 0 {
                            skipping = None;
                        }
                    } else if !is_self_close {
                        depth += 1;
                    }
                }
                continue;
            }
            if tags.contains(&name.as_str()) && !is_close && !is_self_close {
                skipping = Some(name);
                depth = 1;
                continue;
            }
            out.push('<');
            out.push_str(&buf);
            out.push('>');
        } else if skipping.is_none() {
            out.push(c);
        }
    }
    out
}

fn extract_meta_content(html: &str, property_or_name: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let needle = property_or_name.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(idx) = lower[cursor..].find("<meta") {
        let start = cursor + idx;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        let tag_l = tag.to_ascii_lowercase();
        if tag_l.contains(&needle)
            && let Some(content) = extract_attr(tag, "content")
            && !content.trim().is_empty()
        {
            return Some(content);
        }
        cursor = start + end_rel + 1;
    }
    None
}

#[must_use]
pub fn strip_html_to_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(2048));
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_attr(tag_body: &str, attr_name: &str) -> Option<String> {
    let lower = tag_body.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let pos = lower.find(&needle)?;
    let rest = tag_body[pos + needle.len()..].trim_start();
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else if let Some(stripped) = rest.strip_prefix('\'') {
        let end = stripped.find('\'')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        Some(rest[..end].to_string())
    }
}

fn escape_xml_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_xml_attr(s: &str) -> String {
    escape_xml_text(s)
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Content-addressed local disk asset store for cached icons, favicons, and sanitized uploads.
#[derive(Clone)]
pub struct AssetDiskStore {
    root: PathBuf,
}

impl AssetDiskStore {
    #[must_use]
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            root: data_dir.as_ref().join("assets"),
        }
    }

    pub fn hash_bytes(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        hex::encode(hasher.finalize())
    }

    fn path_for_hash(&self, hash: &str) -> PathBuf {
        let prefix = hash.get(0..2).unwrap_or("00");
        self.root.join(prefix).join(hash)
    }

    pub async fn write_bytes(&self, bytes: &[u8]) -> Result<String, String> {
        if bytes.len() > MAX_ASSET_BYTES {
            return Err("asset exceeds 2 MiB limit".into());
        }
        let hash = Self::hash_bytes(bytes);
        let path = self.path_for_hash(&hash);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("failed creating asset directory: {e}"))?;
        }
        if !path.exists() {
            tokio::fs::write(&path, bytes)
                .await
                .map_err(|e| format!("failed writing asset file: {e}"))?;
        }
        Ok(hash)
    }

    pub async fn read_bytes(&self, hash: &str) -> Result<Vec<u8>, String> {
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("invalid asset hash".into());
        }
        let path = self.path_for_hash(hash);
        tokio::fs::read(&path)
            .await
            .map_err(|e| format!("cached asset missing: {e}"))
    }
}

/// Parsed RSS 2.0 / Atom 1.0 feed output.
pub struct ParsedFeed {
    pub title: String,
    pub site_url: Option<String>,
    pub articles: Vec<FeedArticle>,
}

/// Parses RSS 2.0 or Atom 1.0 XML documents natively via `roxmltree`.
pub fn parse_feed_xml(feed_id: &str, xml: &str) -> Result<ParsedFeed, String> {
    let doc =
        roxmltree::Document::parse(xml.trim()).map_err(|e| format!("invalid RSS/Atom XML: {e}"))?;
    let root = doc.root_element();
    let root_name = root.tag_name().name().to_ascii_lowercase();
    let now = Utc::now();

    if root_name == "rss" || root_name == "rdf" {
        let channel = root
            .children()
            .find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("channel"))
            .unwrap_or(root);
        let title = child_text(channel, "title").unwrap_or_else(|| "Untitled Feed".into());
        let site_url = child_text(channel, "link");
        let mut articles = Vec::new();

        for item in channel
            .children()
            .filter(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("item"))
        {
            let art_title = child_text(item, "title").unwrap_or_else(|| "Untitled".into());
            let link = child_text(item, "link").unwrap_or_default();
            let guid = child_text(item, "guid")
                .or_else(|| (!link.is_empty()).then(|| link.clone()))
                .unwrap_or_else(|| format!("{feed_id}:{art_title}"));
            let author = child_text(item, "author").or_else(|| child_text(item, "creator"));
            let raw_content = child_text(item, "encoded")
                .or_else(|| child_text(item, "description"))
                .unwrap_or_default();
            let base_opt = (!link.is_empty())
                .then_some(link.as_str())
                .or(site_url.as_deref());
            let mut sanitized = sanitize_article_html_with_base(&raw_content, base_opt);
            if !sanitized.contains("<img ")
                && let Some(media_img) = extract_item_media_image(item)
            {
                sanitized = format!(
                    "<figure><img src=\"{}\" alt=\"\" loading=\"lazy\" referrerpolicy=\"no-referrer\" /></figure>{}",
                    escape_xml_attr(&media_img),
                    sanitized
                );
            }
            let summary_plain = strip_html_to_text(&sanitized);
            let summary = if summary_plain.is_empty() {
                None
            } else {
                Some(summary_plain.chars().take(320).collect())
            };
            let published_at = child_text(item, "pubDate")
                .or_else(|| child_text(item, "date"))
                .and_then(|s| parse_feed_date(&s));

            articles.push(FeedArticle {
                id: uuid::Uuid::now_v7().to_string(),
                feed_id: feed_id.to_string(),
                feed_title: Some(title.clone()),
                guid,
                title: art_title,
                url: link,
                author,
                summary,
                sanitized_html: (!sanitized.is_empty()).then_some(sanitized),
                published_at,
                is_read: false,
                is_saved: false,
                created_at: now,
            });
        }

        return Ok(ParsedFeed {
            title,
            site_url,
            articles,
        });
    }

    if root_name == "feed" {
        let title = child_text(root, "title").unwrap_or_else(|| "Untitled Atom Feed".into());
        let site_url = root
            .children()
            .find(|n| {
                n.is_element()
                    && n.tag_name().name().eq_ignore_ascii_case("link")
                    && n.attribute("rel").unwrap_or("alternate") == "alternate"
            })
            .and_then(|n| n.attribute("href"))
            .map(str::to_string);
        let mut articles = Vec::new();

        for entry in root
            .children()
            .filter(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("entry"))
        {
            let art_title = child_text(entry, "title").unwrap_or_else(|| "Untitled".into());
            let link = entry
                .children()
                .find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("link"))
                .and_then(|n| n.attribute("href"))
                .map(str::to_string)
                .unwrap_or_default();
            let guid = child_text(entry, "id")
                .or_else(|| (!link.is_empty()).then(|| link.clone()))
                .unwrap_or_else(|| format!("{feed_id}:{art_title}"));
            let author = entry
                .children()
                .find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("author"))
                .and_then(|a| child_text(a, "name"));
            let raw_content = child_text(entry, "content")
                .or_else(|| child_text(entry, "summary"))
                .unwrap_or_default();
            let base_opt = (!link.is_empty())
                .then_some(link.as_str())
                .or(site_url.as_deref());
            let mut sanitized = sanitize_article_html_with_base(&raw_content, base_opt);
            if !sanitized.contains("<img ")
                && let Some(media_img) = extract_item_media_image(entry)
            {
                sanitized = format!(
                    "<figure><img src=\"{}\" alt=\"\" loading=\"lazy\" referrerpolicy=\"no-referrer\" /></figure>{}",
                    escape_xml_attr(&media_img),
                    sanitized
                );
            }
            let summary_plain = strip_html_to_text(&sanitized);
            let summary = if summary_plain.is_empty() {
                None
            } else {
                Some(summary_plain.chars().take(320).collect())
            };
            let published_at = child_text(entry, "published")
                .or_else(|| child_text(entry, "updated"))
                .and_then(|s| parse_feed_date(&s));

            articles.push(FeedArticle {
                id: uuid::Uuid::now_v7().to_string(),
                feed_id: feed_id.to_string(),
                feed_title: Some(title.clone()),
                guid,
                title: art_title,
                url: link,
                author,
                summary,
                sanitized_html: (!sanitized.is_empty()).then_some(sanitized),
                published_at,
                is_read: false,
                is_saved: false,
                created_at: now,
            });
        }

        return Ok(ParsedFeed {
            title,
            site_url,
            articles,
        });
    }

    Err(format!("unrecognized feed root element <{root_name}>"))
}

fn child_text(node: roxmltree::Node<'_, '_>, name: &str) -> Option<String> {
    node.children()
        .find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case(name))
        .and_then(|n| n.text())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn extract_item_media_image(node: roxmltree::Node<'_, '_>) -> Option<String> {
    for child in node.descendants().filter(|n| n.is_element()) {
        let name = child.tag_name().name().to_ascii_lowercase();
        if name == "enclosure" {
            let mime = child.attribute("type").unwrap_or("").to_ascii_lowercase();
            if mime.starts_with("image/")
                && let Some(u) = child.attribute("url")
                && (u.starts_with("https://") || u.starts_with("http://"))
            {
                return Some(u.to_string());
            }
        } else if name == "content" || name == "thumbnail" {
            let medium = child.attribute("medium").unwrap_or("").to_ascii_lowercase();
            let mime = child.attribute("type").unwrap_or("").to_ascii_lowercase();
            let is_img = name == "thumbnail"
                || medium == "image"
                || mime.starts_with("image/")
                || child
                    .attribute("url")
                    .map(|u| {
                        let l = u.to_ascii_lowercase();
                        l.contains(".jpg")
                            || l.contains(".jpeg")
                            || l.contains(".png")
                            || l.contains(".webp")
                            || l.contains(".gif")
                    })
                    .unwrap_or(false);
            if is_img
                && let Some(u) = child.attribute("url")
                && (u.starts_with("https://") || u.starts_with("http://"))
            {
                return Some(u.to_string());
            }
        }
    }
    None
}

fn parse_feed_date(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s.trim())
        .or_else(|_| DateTime::parse_from_rfc2822(s.trim()))
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

/// Discovers `<link rel="alternate" type="application/rss+xml|atom+xml" href="...">` URLs from HTML.
#[must_use]
pub fn discover_feed_urls_in_html(base_url: &str, html: &str) -> Vec<String> {
    let Ok(base) = reqwest::Url::parse(base_url) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(rel_idx) = lower[cursor..].find("<link") {
        let start = cursor + rel_idx;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        let tag_lower = tag.to_ascii_lowercase();
        if (tag_lower.contains("application/rss+xml") || tag_lower.contains("application/atom+xml"))
            && let Some(href) = extract_attr(tag, "href")
            && let Ok(joined) = base.join(&href)
        {
            let s = joined.to_string();
            if !found.contains(&s) {
                found.push(s);
            }
        }
        cursor = start + end_rel + 1;
    }
    found
}

/// Parses OPML XML into `(title, feed_url, category)` entries.
pub fn parse_opml(xml: &str) -> Result<Vec<(String, String, Option<String>)>, String> {
    let doc = roxmltree::Document::parse(xml.trim()).map_err(|e| format!("invalid OPML: {e}"))?;
    let mut out = Vec::new();
    fn walk(
        node: roxmltree::Node<'_, '_>,
        current_cat: Option<String>,
        out: &mut Vec<(String, String, Option<String>)>,
    ) {
        if node.is_element() && node.tag_name().name().eq_ignore_ascii_case("outline") {
            let label = node
                .attribute("title")
                .or_else(|| node.attribute("text"))
                .map(str::to_string);
            if let Some(xml_url) = node.attribute("xmlUrl") {
                out.push((
                    label.unwrap_or_else(|| xml_url.to_string()),
                    xml_url.to_string(),
                    current_cat.clone(),
                ));
            } else {
                let next_cat = label.or(current_cat);
                for child in node.children() {
                    walk(child, next_cat.clone(), out);
                }
                return;
            }
        }
        for child in node.children() {
            walk(child, current_cat.clone(), out);
        }
    }
    walk(doc.root_element(), None, &mut out);
    Ok(out)
}

#[must_use]
pub fn generate_opml(feeds: &[sentinel_core::FeedSubscription]) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<opml version=\"2.0\">\n  <head><title>Sentinel Subscriptions</title></head>\n  <body>\n",
    );
    for f in feeds {
        let title = escape_xml_attr(&f.title);
        let url = escape_xml_attr(&f.feed_url);
        let site = f
            .site_url
            .as_deref()
            .map(|s| format!(" htmlUrl=\"{}\"", escape_xml_attr(s)))
            .unwrap_or_default();
        let cat = f
            .category
            .as_deref()
            .map(|c| format!(" category=\"{}\"", escape_xml_attr(c)))
            .unwrap_or_default();
        out.push_str(&format!(
            "    <outline type=\"rss\" text=\"{title}\" title=\"{title}\" xmlUrl=\"{url}\"{site}{cat}/>\n"
        ));
    }
    out.push_str("  </body>\n</opml>\n");
    out
}

/// Discovers candidate favicon URLs from an HTML document's `<link rel="...icon...">` tags,
/// followed by standard `/favicon.svg`, `/apple-touch-icon.png`, `/favicon.png`, and `/favicon.ico` fallbacks.
#[must_use]
pub fn discover_favicon_urls_in_html(base_url: &str, html: &str) -> Vec<String> {
    let Ok(base) = reqwest::Url::parse(base_url) else {
        return Vec::new();
    };
    let mut svg_or_png = Vec::new();
    let mut others = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0usize;

    while let Some(idx) = lower[pos..].find("<link") {
        let start = pos + idx;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let tag = &html[start..start + end_rel + 1];
        let tag_l = tag.to_ascii_lowercase();
        let is_icon = tag_l.contains("rel=\"icon\"")
            || tag_l.contains("rel='icon'")
            || tag_l.contains("shortcut icon")
            || tag_l.contains("apple-touch-icon")
            || tag_l.contains("mask-icon");
        if is_icon
            && let Some(href) = extract_attr(tag, "href")
            && !href.starts_with("data:")
            && let Ok(resolved) = base.join(&href)
        {
            let url_s = resolved.to_string();
            let ul = url_s.to_ascii_lowercase();
            if ul.ends_with(".svg") || ul.ends_with(".png") || tag_l.contains("apple-touch-icon") {
                if !svg_or_png.contains(&url_s) {
                    svg_or_png.push(url_s);
                }
            } else if !others.contains(&url_s) {
                others.push(url_s);
            }
        }
        pos = start + end_rel + 1;
    }

    let mut out = svg_or_png;
    out.extend(others);

    let origin = base.origin().ascii_serialization();
    if origin != "null" {
        for suffix in [
            "/favicon.svg",
            "/apple-touch-icon.png",
            "/favicon.png",
            "/favicon.ico",
        ] {
            let candidate = format!("{origin}{suffix}");
            if !out.contains(&candidate) {
                out.push(candidate);
            }
        }
    }
    out
}

/// Parses browser Netscape Bookmark HTML exports (`<A HREF="...">Title</A>`) into `(name, url)`.
#[must_use]
pub fn parse_browser_bookmarks_html(html: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(idx) = lower[cursor..].find("<a ") {
        let start = cursor + idx;
        let Some(gt) = lower[start..].find('>') else {
            break;
        };
        let open_tag = &html[start..start + gt];
        let body_start = start + gt + 1;
        let Some(close_rel) = lower[body_start..].find("</a>") else {
            break;
        };
        let title = strip_html_to_text(&html[body_start..body_start + close_rel]);
        if let Some(href) = extract_attr(open_tag, "href")
            && (href.starts_with("http://") || href.starts_with("https://"))
        {
            out.push((
                if title.is_empty() {
                    href.clone()
                } else {
                    title
                },
                href,
            ));
        }
        cursor = body_start + close_rel + 4;
    }
    out
}

/// Probes an explicitly opted-in application endpoint (HTTP or TCP) with SSRF safeguards.
pub async fn probe_app_health(app: &LauncherApp, cfg: &AppHealthConfig) -> AppHealthStatus {
    let target = cfg
        .target_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(app.local_url.as_deref().unwrap_or(&app.url));
    let timeout = Duration::from_millis(cfg.timeout_ms.clamp(500, 15_000));
    let started = Instant::now();
    let now = Utc::now();

    match cfg.kind {
        HealthCheckKind::Http => {
            match safe_http_get(target, cfg.allow_local_lan, None, None, 64 * 1024, timeout).await {
                Ok(resp) => {
                    let latency_ms = started.elapsed().as_millis() as u64;
                    let ok = resp.status == cfg.expected_status
                        || (cfg.expected_status == 200 && (200..400).contains(&resp.status));
                    AppHealthStatus {
                        state: if ok {
                            AppHealthState::Online
                        } else {
                            AppHealthState::Degraded
                        },
                        status_code: Some(resp.status),
                        latency_ms: Some(latency_ms),
                        last_checked_at: Some(now),
                        last_ok_at: if ok {
                            Some(now)
                        } else {
                            app.health_status.last_ok_at
                        },
                        error: if ok {
                            None
                        } else {
                            Some(format!("unexpected HTTP {}", resp.status))
                        },
                    }
                }
                Err(err) => AppHealthStatus {
                    state: AppHealthState::Offline,
                    status_code: None,
                    latency_ms: Some(started.elapsed().as_millis() as u64),
                    last_checked_at: Some(now),
                    last_ok_at: app.health_status.last_ok_at,
                    error: Some(err),
                },
            }
        }
        HealthCheckKind::Tcp => match validate_outbound_url(target, cfg.allow_local_lan).await {
            Ok((_url, addrs)) => {
                let first = addrs[0];
                match tokio::time::timeout(timeout, TcpStream::connect(first)).await {
                    Ok(Ok(_stream)) => AppHealthStatus {
                        state: AppHealthState::Online,
                        status_code: None,
                        latency_ms: Some(started.elapsed().as_millis() as u64),
                        last_checked_at: Some(now),
                        last_ok_at: Some(now),
                        error: None,
                    },
                    Ok(Err(e)) => AppHealthStatus {
                        state: AppHealthState::Offline,
                        status_code: None,
                        latency_ms: Some(started.elapsed().as_millis() as u64),
                        last_checked_at: Some(now),
                        last_ok_at: app.health_status.last_ok_at,
                        error: Some(e.to_string()),
                    },
                    Err(_) => AppHealthStatus {
                        state: AppHealthState::Offline,
                        status_code: None,
                        latency_ms: Some(timeout.as_millis() as u64),
                        last_checked_at: Some(now),
                        last_ok_at: app.health_status.last_ok_at,
                        error: Some("TCP connect timed out".into()),
                    },
                }
            }
            Err(err) => AppHealthStatus {
                state: AppHealthState::Offline,
                status_code: None,
                latency_ms: None,
                last_checked_at: Some(now),
                last_ok_at: app.health_status.last_ok_at,
                error: Some(err),
            },
        },
    }
}

/// Suggests a recognizable built-in icon from an app name or URL.
#[must_use]
pub fn suggest_icon_for_app(name: &str, url: &str) -> IconRef {
    let hay = format!("{} {}", name.to_ascii_lowercase(), url.to_ascii_lowercase());
    let known: &[(&[&str], &str, &str)] = &[
        (
            &["unifi", "protect", "ubiquiti"],
            "dashboard-icons",
            "unifi-protect",
        ),
        (&["proxmox", "pve"], "dashboard-icons", "proxmox"),
        (&["synology", "dsm"], "dashboard-icons", "synology"),
        (&["plex"], "dashboard-icons", "plex"),
        (&["jellyfin"], "dashboard-icons", "jellyfin"),
        (&["pi-hole", "pihole"], "dashboard-icons", "pi-hole"),
        (&["adguard"], "dashboard-icons", "adguard-home"),
        (
            &["home assistant", "hass"],
            "dashboard-icons",
            "home-assistant",
        ),
        (&["grafana"], "dashboard-icons", "grafana"),
        (&["prometheus"], "dashboard-icons", "prometheus"),
        (&["gitea"], "dashboard-icons", "gitea"),
        (&["github"], "simple-icons", "github"),
        (&["gitlab"], "simple-icons", "gitlab"),
        (&["docker", "portainer"], "dashboard-icons", "portainer"),
        (&["tailscale"], "dashboard-icons", "tailscale"),
        (&["cloudflare"], "simple-icons", "cloudflare"),
        (&["truenas"], "dashboard-icons", "truenas"),
        (&["nextcloud"], "dashboard-icons", "nextcloud"),
        (
            &["vaultwarden", "bitwarden"],
            "dashboard-icons",
            "vaultwarden",
        ),
        (&["immich"], "dashboard-icons", "immich"),
        (&["paperless"], "dashboard-icons", "paperless-ngx"),
        (&["sonarr"], "dashboard-icons", "sonarr"),
        (&["radarr"], "dashboard-icons", "radarr"),
        (&["uptime", "kuma"], "dashboard-icons", "uptime-kuma"),
        (&["nginx", "caddy", "traefik"], "dashboard-icons", "traefik"),
    ];
    for (needles, source, slug) in known {
        if needles.iter().any(|n| hay.contains(n)) {
            return IconRef::Catalog {
                source: (*source).to_string(),
                slug: (*slug).to_string(),
                variant: None,
            };
        }
    }
    IconRef::Catalog {
        source: "lucide".into(),
        slug: "globe".into(),
        variant: None,
    }
}

/// Converts discovered Sentinel infrastructure resources into opt-in launcher suggestions
/// (never implicitly enrolling or creating duplicates).
#[must_use]
pub fn build_discovery_suggestions(
    resources: &[Resource],
    existing_apps: &[LauncherApp],
) -> Vec<LauncherDiscoverySuggestion> {
    let mut suggestions = Vec::new();
    for res in resources {
        let interesting = matches!(
            res.kind,
            ResourceKind::HouseholdService
                | ResourceKind::PhysicalDevice
                | ResourceKind::NetworkInterface
                | ResourceKind::VirtualMachine
                | ResourceKind::StorageVolume
                | ResourceKind::SoftwareResource
        );
        if !interesting {
            continue;
        }
        let suggested_url = res
            .metadata
            .get("url")
            .or_else(|| res.metadata.get("host"))
            .and_then(serde_json::Value::as_str)
            .map(|u| {
                if u.starts_with("http://") || u.starts_with("https://") {
                    u.to_string()
                } else {
                    format!("https://{u}")
                }
            })
            .unwrap_or_else(|| format!("/resources/{}", res.id));

        let already_registered = existing_apps.iter().any(|a| {
            a.resource_id == Some(res.id)
                || a.name.eq_ignore_ascii_case(&res.name)
                || a.url == suggested_url
        });

        let icon = suggest_icon_for_app(
            &format!("{} {}", res.name, res.model.as_deref().unwrap_or("")),
            &suggested_url,
        );
        suggestions.push(LauncherDiscoverySuggestion {
            resource_id: res.id,
            resource_name: res.name.clone(),
            suggested_name: res.name.clone(),
            suggested_url,
            suggested_icon: icon,
            suggested_category: "Infrastructure".into(),
            already_registered,
        });
    }
    suggestions
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn ssrf_blocks_loopback_and_cloud_metadata() {
        assert!(validate_ip("127.0.0.1".parse().unwrap(), true).is_err());
        assert!(validate_ip("169.254.169.254".parse().unwrap(), true).is_err());
        assert!(validate_ip("192.168.1.1".parse().unwrap(), false).is_err());
        assert!(validate_ip("192.168.1.1".parse().unwrap(), true).is_ok());
        assert!(validate_ip("93.184.216.34".parse().unwrap(), false).is_ok());
    }

    #[test]
    fn svg_sanitizer_strips_scripts_and_event_handlers() {
        let evil = r#"<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(1)</script><path d="M0 0h24v24H0z" onclick="evil()"/><foreignObject>bad</foreignObject></svg>"#;
        let clean = sanitize_svg(evil).unwrap();
        assert!(!clean.contains("script"));
        assert!(!clean.contains("onload"));
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("foreignObject"));
        assert!(clean.contains("<path"));
    }

    #[test]
    fn svg_sanitizer_preserves_camel_case_gradients_and_clip_paths() {
        let svg = r##"<svg viewBox="0 0 100 100"><defs><linearGradient id="g1" gradientUnits="objectBoundingBox"><stop stop-color="#FF3B67"/></linearGradient><radialGradient id="g2"><stop offset="1" stop-color="#610C49"/></radialGradient><clipPath id="c1"><rect width="100" height="100"/></clipPath></defs><path fill="url(#g1)" clip-path="url(#c1)" d="M0 0h100v100H0z"/></svg>"##;
        let clean = sanitize_svg(svg).unwrap();
        assert!(clean.contains("<linearGradient"));
        assert!(clean.contains("</linearGradient>"));
        assert!(clean.contains("<radialGradient"));
        assert!(clean.contains("</radialGradient>"));
        assert!(clean.contains("<clipPath"));
        assert!(clean.contains("</clipPath>"));
        assert!(clean.contains("gradientUnits=\"objectBoundingBox\""));
        assert!(clean.contains("fill=\"url(#g1)\""));
    }

    #[test]
    fn rss_atom_and_opml_parsers_work() {
        let rss = r#"<?xml version="1.0"?><rss version="2.0"><channel><title>Rust Blog</title><link>https://blog.rust-lang.org</link><item><title>Rust 1.90</title><link>https://blog.rust-lang.org/1.90</link><guid>rust-190</guid><description>&lt;p&gt;Hello &lt;script&gt;bad()&lt;/script&gt;world&lt;/p&gt;</description></item></channel></rss>"#;
        let parsed = parse_feed_xml("feed-1", rss).unwrap();
        assert_eq!(parsed.title, "Rust Blog");
        assert_eq!(parsed.articles.len(), 1);
        assert!(
            !parsed.articles[0]
                .sanitized_html
                .as_deref()
                .unwrap()
                .contains("script")
        );

        let opml = r#"<opml version="2.0"><body><outline text="Tech"><outline text="Lobsters" xmlUrl="https://lobste.rs/rss"/></outline></body></opml>"#;
        let items = parse_opml(opml).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].2.as_deref(), Some("Tech"));
    }
}
