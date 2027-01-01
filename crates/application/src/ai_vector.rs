//! Native SQLite Hybrid Vector + FTS5 Knowledge Engine, Automatic Post-Turn Memory Distillation,
//! and Rolling Session Summarization for Sentinel AI.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::{ActorContext, ActorId, AppContextPayload, DomainError, DomainResult};
use sentinel_storage::{
    AiVectorChunkRecord, UpsertAiMemory, UpsertAiVectorChunk, VectorIndexStats,
    cosine_similarity_packed, pack_f32_embedding, unpack_f32_embedding,
};

use crate::AppService;
use crate::ai_agent::{EffectiveModelRuntime, ai_http_client};

const LOCAL_EMBEDDER_ID: &str = "local:hybrid-ngram-256";
const LOCAL_EMBED_DIM: usize = 256;
const PROVIDER_EMBED_DIM: usize = 768;
const QUERY_EMBED_CACHE_MAX: usize = 512;
const QUERY_EMBED_CACHE_TTL_SECS: u64 = 3600;
const SEMANTIC_CACHE_MAX: usize = 128;
const SEMANTIC_CACHE_TTL_SECS: u64 = 900;
const SEMANTIC_CACHE_COSINE_THRESHOLD: f32 = 0.94;

static KNOWLEDGE_CACHE_EPOCH: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
struct CachedQueryEmbedding {
    embedder_id: String,
    unit_vec: Vec<f32>,
    cached_at: Instant,
}

#[derive(Clone)]
struct SemanticResponseCacheEntry {
    actor_id: ActorId,
    model_key: String,
    knowledge_epoch: u64,
    embedder_id: String,
    query_blob: Vec<u8>,
    reply_text: String,
    tool_traces: Vec<Value>,
    cached_at: Instant,
}

static QUERY_EMBED_CACHE: OnceLock<Mutex<HashMap<String, CachedQueryEmbedding>>> = OnceLock::new();
static SEMANTIC_RESPONSE_CACHE: OnceLock<Mutex<Vec<SemanticResponseCacheEntry>>> = OnceLock::new();

/// Bumps the knowledge epoch so any cached Runbook/manual/memory answers automatically invalidate
/// whenever underlying knowledge changes.
pub fn bump_knowledge_cache_epoch() {
    KNOWLEDGE_CACHE_EPOCH.fetch_add(1, Ordering::Relaxed);
}

fn current_knowledge_epoch() -> u64 {
    KNOWLEDGE_CACHE_EPOCH.load(Ordering::Relaxed)
}

fn query_embed_cache() -> &'static Mutex<HashMap<String, CachedQueryEmbedding>> {
    QUERY_EMBED_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn semantic_response_cache() -> &'static Mutex<Vec<SemanticResponseCacheEntry>> {
    SEMANTIC_RESPONSE_CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn normalize_cache_query(q: &str) -> String {
    q.trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Strictly gates the semantic response cache to static/documentation knowledge answers ONLY.
/// Never caches device mutations or live-state queries (lights, climate, cameras, uptime, telemetry).
pub fn is_turn_eligible_for_semantic_cache(user_text: &str, tool_traces: &[Value]) -> bool {
    let clean = normalize_cache_query(user_text);
    if clean.len() < 12 || clean.len() > 360 {
        return false;
    }
    const LIVE_OR_MUTATING_CUES: &[&str] = &[
        "right now",
        "currently",
        "turn on",
        "turn off",
        "switch ",
        "toggle ",
        "set ",
        "dim ",
        "bright",
        "warm",
        "cool",
        "color",
        "today",
        "tonight",
        "yesterday",
        "last hour",
        "recent",
        "latest",
        "status",
        "uptime",
        "online",
        "offline",
        "temperature",
        "temp ",
        "thermostat",
        "weather",
        "camera",
        "front door",
        "driveway",
        "spotted",
        "who ",
        "remember ",
        "forget ",
        "update ",
        "delete ",
        "add ",
        "create ",
        "run ",
        "backup",
        "telemetry",
        "cpu",
        "ram",
        "power",
        "ups",
        "logs",
        "loki",
        "journal",
        "reboot",
        "restart",
        "pause ",
        "resume ",
        "move ",
        "probe",
        "ping",
        "diagnose",
        "proxmox",
        "snapshot",
        "shutdown",
    ];
    if LIVE_OR_MUTATING_CUES.iter().any(|cue| clean.contains(cue)) {
        return false;
    }

    const CACHEABLE_TOOLS: &[&str] = &[
        "runbook_list",
        "runbook_search",
        "runbook_read",
        "search_house_manuals",
        "search_house_registry",
        "semantic_recall",
        "knowledge_recall",
        "memory_modules",
        "guardrail_audit",
        "thinking_summary",
        "task_loop_summary",
    ];
    for tr in tool_traces {
        let name = tr.get("tool").and_then(Value::as_str).unwrap_or("");
        let status = tr.get("status").and_then(Value::as_str).unwrap_or("ok");
        if status == "error" || status == "pending_approval" || status == "warn" {
            return false;
        }
        if !CACHEABLE_TOOLS.contains(&name) {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiUsageSnapshot {
    pub provider: String,
    pub model: String,
    pub rpm_used: u32,
    pub rpm_limit: u32,
    pub tpm_used: u64,
    pub tpm_limit: u64,
    pub rpd_used: u32,
    pub rpd_limit: u32,
    pub today_prompt_tokens: u64,
    pub today_output_tokens: u64,
    pub today_thought_tokens: u64,
    pub today_cached_tokens: u64,
    pub last_prompt_tokens: u64,
    pub last_cached_tokens: u64,
    pub semantic_cache_hits: u64,
    pub embed_cache_hits: u64,
    pub embed_calls_today: u64,
    pub rate_limit_retries_today: u32,
    pub last_rate_limit_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
struct UsageEvent {
    at: DateTime<Utc>,
    prompt_tokens: u64,
    output_tokens: u64,
    thought_tokens: u64,
    cached_tokens: u64,
    is_rate_limit: bool,
}

#[derive(Default)]
struct LiveUsageState {
    events: Vec<UsageEvent>,
    last_prompt_tokens: u64,
    last_cached_tokens: u64,
    semantic_cache_hits: u64,
    embed_cache_hits: u64,
    embed_calls_today: u64,
    last_rate_limit_at: Option<DateTime<Utc>>,
}

static LIVE_USAGE_STATE: OnceLock<Mutex<LiveUsageState>> = OnceLock::new();

fn usage_state() -> &'static Mutex<LiveUsageState> {
    LIVE_USAGE_STATE.get_or_init(|| Mutex::new(LiveUsageState::default()))
}

pub fn record_llm_usage(
    prompt_tokens: u64,
    output_tokens: u64,
    thought_tokens: u64,
    cached_tokens: u64,
) {
    if let Ok(mut st) = usage_state().lock() {
        let now = Utc::now();
        let cutoff = now - chrono::Duration::hours(24);
        st.events.retain(|e| e.at >= cutoff);
        st.events.push(UsageEvent {
            at: now,
            prompt_tokens,
            output_tokens,
            thought_tokens,
            cached_tokens,
            is_rate_limit: false,
        });
        if prompt_tokens > 0 {
            st.last_prompt_tokens = prompt_tokens;
            st.last_cached_tokens = cached_tokens;
        }
    }
}

pub fn record_rate_limit_retry() {
    if let Ok(mut st) = usage_state().lock() {
        let now = Utc::now();
        let cutoff = now - chrono::Duration::hours(24);
        st.events.retain(|e| e.at >= cutoff);
        st.events.push(UsageEvent {
            at: now,
            prompt_tokens: 0,
            output_tokens: 0,
            thought_tokens: 0,
            cached_tokens: 0,
            is_rate_limit: true,
        });
        st.last_rate_limit_at = Some(now);
    }
}

pub fn record_semantic_cache_hit() {
    if let Ok(mut st) = usage_state().lock() {
        st.semantic_cache_hits = st.semantic_cache_hits.saturating_add(1);
    }
}

pub fn record_embed_cache_event(cache_hit: bool) {
    if let Ok(mut st) = usage_state().lock() {
        if cache_hit {
            st.embed_cache_hits = st.embed_cache_hits.saturating_add(1);
        } else {
            st.embed_calls_today = st.embed_calls_today.saturating_add(1);
        }
    }
}

fn provider_rate_limits(provider: &str, model: &str) -> (u32, u64, u32) {
    let p = provider.to_ascii_lowercase();
    let m = model.to_ascii_lowercase();
    if p == "gemini" {
        if m.contains("flash-lite") {
            return (15, 250_000, 1_000);
        }
        if m.contains("pro") {
            return (5, 250_000, 100);
        }
        // Standard Gemini Flash free/standard baseline
        return (10, 250_000, 250);
    }
    if p == "anthropic" {
        return (50, 40_000, 1_000);
    }
    if p == "openai" {
        return (60, 200_000, 10_000);
    }
    // Local / Ollama — effectively unconstrained LAN limits
    (120, 1_000_000, 50_000)
}

pub const TRUST_AUTHORITATIVE_MANUAL: &str = "authoritative_manual";
pub const TRUST_AGENT_DRAFT: &str = "agent_draft";
pub const TRUST_INCIDENT_NOTE: &str = "incident_note";

/// Retrieval authority weight by chunk trust tier:
/// - `authoritative_manual` (Git-merged Runbooks, House Manuals, live infra/uptime): `1.0`
/// - `agent_draft` (unpromoted agent patch or chat snippet): `0.35`
/// - `incident_note` (quarantined triage claim awaiting operator promotion): `0.25`
#[must_use]
pub fn trust_tier_weight(tier: &str) -> f64 {
    match tier {
        TRUST_AUTHORITATIVE_MANUAL => 1.0,
        TRUST_AGENT_DRAFT => 0.35,
        TRUST_INCIDENT_NOTE => 0.25,
        _ => 0.60,
    }
}

/// Filters RAG hits to strictly authoritative sources when `trusted_only` is true
/// (preventing unpromoted agent drafts or quarantined incident notes from poisoning autonomous triage).
#[must_use]
pub fn filter_trusted_rag_hits(
    hits: Vec<VectorSearchHit>,
    trusted_only: bool,
) -> Vec<VectorSearchHit> {
    if !trusted_only {
        return hits;
    }
    hits.into_iter()
        .filter(|h| h.trust_tier == TRUST_AUTHORITATIVE_MANUAL)
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorSearchHit {
    pub id: String,
    pub source_kind: String,
    pub source_id: String,
    pub title: String,
    pub section: String,
    pub snippet: String,
    pub score: f64,
    pub relevance_pct: u8,
    pub vec_score: f32,
    pub lex_score: f32,
    pub route: Option<String>,
    #[serde(default = "default_authoritative_tier")]
    pub trust_tier: String,
    #[serde(default)]
    pub provenance: String,
    pub updated_at: DateTime<Utc>,
}

fn default_authoritative_tier() -> String {
    TRUST_AUTHORITATIVE_MANUAL.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorReindexReport {
    pub ok: bool,
    pub embedder_id: String,
    pub embedding_dim: usize,
    pub total_candidates: usize,
    pub embedded_new_or_updated: usize,
    pub skipped_unchanged: usize,
    pub pruned_stale: usize,
    pub duration_ms: u64,
    pub stats: VectorIndexStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemPromptSectionPreview {
    pub id: String,
    pub label: String,
    pub token_estimate: usize,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemPromptPreviewResponse {
    pub total_tokens: usize,
    pub model: String,
    pub provider: String,
    pub vector_stats: VectorIndexStats,
    pub sections: Vec<SystemPromptSectionPreview>,
    pub retrieved_hits: Vec<VectorSearchHit>,
}

#[derive(Debug, Clone)]
struct CandidateChunk {
    id: String,
    source_kind: String,
    source_id: String,
    title: String,
    section: String,
    content: String,
    content_hash: String,
    metadata: Value,
}

fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let digest = h.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Deterministic, zero-dependency 256-dim signed feature-hashing vector over stemmed unigrams,
/// bigrams, and character 3-grams. L2-normalized so dot product == cosine similarity.
pub fn local_ngram_embed(text: &str) -> Vec<f32> {
    let mut vec = vec![0.0_f32; LOCAL_EMBED_DIM];
    let tokens = tokenize_for_search(text);
    if tokens.is_empty() {
        return vec;
    }

    let mut add_feat = |feat: &str, weight: f32| {
        // FNV-1a 64-bit for fast, deterministic signed feature hashing
        let mut h: u64 = 0xcbf29ce484222325;
        for &b in feat.as_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x100000001b3);
        }
        let idx = (h as usize) % LOCAL_EMBED_DIM;
        let sign = if (h >> 63) == 0 { 1.0_f32 } else { -1.0_f32 };
        vec[idx] += sign * weight;
    };

    for (i, tok) in tokens.iter().enumerate() {
        let w = if tok.len() >= 5 { 1.35 } else { 1.0 };
        add_feat(&format!("u:{tok}"), w);
        // Light suffix stem
        let stem = stem_token(tok);
        if stem != tok.as_str() {
            add_feat(&format!("s:{stem}"), 0.85);
        }
        // Word bigram
        if let Some(next) = tokens.get(i + 1) {
            add_feat(&format!("b:{tok}_{next}"), 1.25);
        }
        // Character trigrams for fuzzy morphology/acronym matching (e.g. vlans, synology, unifi)
        if tok.len() >= 4 && tok.is_ascii() {
            let bytes = tok.as_bytes();
            for win in bytes.windows(3) {
                if let Ok(tri) = std::str::from_utf8(win) {
                    add_feat(&format!("c:{tri}"), 0.35);
                }
            }
        }
    }

    let norm = vec
        .iter()
        .map(|v| (*v as f64) * (*v as f64))
        .sum::<f64>()
        .sqrt();
    if norm > 1e-12 {
        let inv = (1.0 / norm) as f32;
        for v in &mut vec {
            *v *= inv;
        }
    }
    vec
}

fn stem_token(tok: &str) -> &str {
    for suffix in ["ing", "ed", "es", "s"] {
        if tok.len() > suffix.len() + 3
            && let Some(stripped) = tok.strip_suffix(suffix)
        {
            return stripped;
        }
    }
    tok
}

pub fn tokenize_for_search(text: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "the", "and", "for", "that", "this", "with", "from", "have", "are", "was", "were", "not",
        "but", "you", "your", "our", "its", "can", "will", "just", "into", "about", "what", "when",
        "where", "which", "who", "how", "does", "did", "has", "had", "been", "they", "them",
        "their", "there", "then", "than", "also", "more", "some", "any",
    ];
    text.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_')
        .map(|s| s.trim_matches(|c: char| !c.is_ascii_alphanumeric()))
        .filter(|s| s.len() >= 2 && !STOP.contains(s))
        .map(str::to_string)
        .collect()
}

/// Splits a Markdown document cleanly along `##` / `###` headings while preserving code blocks
/// and carrying heading breadcrumbs into each chunk.
pub fn chunk_markdown_document(
    title: &str,
    markdown: &str,
    max_chars: usize,
) -> Vec<(String, String)> {
    let cap = max_chars.max(320);
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut current_heading = String::from("Overview");
    let mut current_body = String::new();
    let mut in_fence = false;

    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
        }
        if !in_fence && (trimmed.starts_with("## ") || trimmed.starts_with("### ")) {
            if !current_body.trim().is_empty() {
                sections.push((current_heading.clone(), current_body.trim().to_string()));
                current_body.clear();
            }
            current_heading = trimmed.trim_start_matches('#').trim().to_string();
        } else {
            current_body.push_str(line);
            current_body.push('\n');
        }
    }
    if !current_body.trim().is_empty() {
        sections.push((current_heading, current_body.trim().to_string()));
    }

    if sections.is_empty() {
        return Vec::new();
    }

    let mut chunks = Vec::new();
    for (heading, body) in sections {
        let prefix = format!("{title} — {heading}\n");
        if prefix.len() + body.len() <= cap {
            chunks.push((heading, format!("{prefix}{body}")));
            continue;
        }
        // Split large section by paragraph boundaries with light overlap
        let mut buf = prefix.clone();
        let mut part_idx = 1usize;
        for para in body.split("\n\n") {
            let p = para.trim();
            if p.is_empty() {
                continue;
            }
            if buf.len() + p.len() + 2 > cap && buf.len() > prefix.len() {
                let sec_label = if part_idx == 1 {
                    heading.clone()
                } else {
                    format!("{heading} (part {part_idx})")
                };
                chunks.push((sec_label, buf.trim().to_string()));
                part_idx += 1;
                buf = prefix.clone();
            }
            if p.len() > cap {
                let clipped: String = p.chars().take(cap.saturating_sub(prefix.len())).collect();
                buf.push_str(&clipped);
                buf.push_str("\n\n");
            } else {
                buf.push_str(p);
                buf.push_str("\n\n");
            }
        }
        if buf.len() > prefix.len() {
            let sec_label = if part_idx == 1 {
                heading
            } else {
                format!("{heading} (part {part_idx})")
            };
            chunks.push((sec_label, buf.trim().to_string()));
        }
    }
    chunks
}

fn desired_embedder_for_runtime(rt: &EffectiveModelRuntime) -> (String, usize) {
    match rt.provider.as_str() {
        "gemini" if rt.api_key.as_deref().is_some_and(|k| !k.is_empty()) => {
            ("gemini:gemini-embedding-001".into(), PROVIDER_EMBED_DIM)
        }
        "openai" if rt.api_key.as_deref().is_some_and(|k| !k.is_empty()) => {
            ("openai:text-embedding-3-small".into(), PROVIDER_EMBED_DIM)
        }
        "ollama" if !rt.base_url.trim().is_empty() => {
            ("ollama:nomic-embed-text".into(), PROVIDER_EMBED_DIM)
        }
        _ => (LOCAL_EMBEDDER_ID.into(), LOCAL_EMBED_DIM),
    }
}

async fn embed_batch_with_provider(
    rt: &EffectiveModelRuntime,
    texts: &[String],
    is_query: bool,
) -> Option<(String, Vec<Vec<f32>>)> {
    if texts.is_empty() {
        return None;
    }
    let client = ai_http_client();
    match rt.provider.as_str() {
        "gemini" => {
            let api_key = rt.api_key.as_deref().filter(|k| !k.is_empty())?;
            let task_type = if is_query {
                "RETRIEVAL_QUERY"
            } else {
                "RETRIEVAL_DOCUMENT"
            };
            let url = format!(
                "{}/models/gemini-embedding-001:batchEmbedContents?key={}",
                rt.base_url.trim_end_matches('/'),
                api_key
            );
            let requests: Vec<Value> = texts
                .iter()
                .map(|t| {
                    let clipped: String = t.chars().take(4000).collect();
                    json!({
                        "model": "models/gemini-embedding-001",
                        "content": { "parts": [{ "text": clipped }] },
                        "taskType": task_type,
                        "outputDimensionality": PROVIDER_EMBED_DIM,
                    })
                })
                .collect();
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(20))
                .json(&json!({ "requests": requests }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                tracing::debug!(status = %resp.status(), "Gemini batchEmbedContents unavailable, falling back to local embeddings");
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            let arr = val.get("embeddings").and_then(Value::as_array)?;
            if arr.len() != texts.len() {
                return None;
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let vals = item.get("values").and_then(Value::as_array)?;
                let v: Vec<f32> = vals
                    .iter()
                    .filter_map(|n| n.as_f64().map(|f| f as f32))
                    .collect();
                if v.is_empty() {
                    return None;
                }
                out.push(v);
            }
            Some(("gemini:gemini-embedding-001".into(), out))
        }
        "openai" => {
            let api_key = rt.api_key.as_deref().filter(|k| !k.is_empty())?;
            let url = format!("{}/embeddings", rt.base_url.trim_end_matches('/'));
            let input: Vec<String> = texts
                .iter()
                .map(|t| t.chars().take(4000).collect())
                .collect();
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(20))
                .bearer_auth(api_key)
                .json(&json!({
                    "model": "text-embedding-3-small",
                    "dimensions": PROVIDER_EMBED_DIM,
                    "input": input,
                }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            let data = val.get("data").and_then(Value::as_array)?;
            if data.len() != texts.len() {
                return None;
            }
            let mut out = Vec::with_capacity(data.len());
            for item in data {
                let vals = item.get("embedding").and_then(Value::as_array)?;
                let v: Vec<f32> = vals
                    .iter()
                    .filter_map(|n| n.as_f64().map(|f| f as f32))
                    .collect();
                if v.is_empty() {
                    return None;
                }
                out.push(v);
            }
            Some(("openai:text-embedding-3-small".into(), out))
        }
        "ollama" => {
            let url = format!("{}/api/embed", rt.base_url.trim_end_matches('/'));
            let input: Vec<String> = texts
                .iter()
                .map(|t| t.chars().take(4000).collect())
                .collect();
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(20))
                .json(&json!({
                    "model": "nomic-embed-text",
                    "input": input,
                }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            let arr = val.get("embeddings").and_then(Value::as_array)?;
            if arr.len() != texts.len() {
                return None;
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let vals = item.as_array()?;
                let v: Vec<f32> = vals
                    .iter()
                    .filter_map(|n| n.as_f64().map(|f| f as f32))
                    .collect();
                if v.is_empty() {
                    return None;
                }
                out.push(v);
            }
            Some(("ollama:nomic-embed-text".into(), out))
        }
        _ => None,
    }
}

async fn embed_texts_resilient(
    rt: &EffectiveModelRuntime,
    texts: &[String],
    is_query: bool,
) -> (String, Vec<Vec<f32>>) {
    if let Some(res) = embed_batch_with_provider(rt, texts, is_query).await {
        return res;
    }
    let vecs = texts.iter().map(|t| local_ngram_embed(t)).collect();
    (LOCAL_EMBEDDER_ID.to_string(), vecs)
}

fn bm25_lexical_score(query_tokens: &[String], chunk: &AiVectorChunkRecord) -> f32 {
    if query_tokens.is_empty() {
        return 0.0;
    }
    let title_l = chunk.title.to_ascii_lowercase();
    let section_l = chunk.section.to_ascii_lowercase();
    let body_l = chunk.content.to_ascii_lowercase();
    let doc_len = (body_l.len().max(80) as f32) / 400.0;
    let len_norm = 1.0 + 0.35 * (doc_len - 1.0).max(0.0);

    let mut score = 0.0_f32;
    let mut matched_terms = 0usize;
    for q in query_tokens {
        let mut term_tf = 0.0_f32;
        if title_l.contains(q.as_str()) {
            term_tf += 3.2;
        }
        if section_l.contains(q.as_str()) {
            term_tf += 2.0;
        }
        let body_hits = body_l.matches(q.as_str()).count().min(6) as f32;
        if body_hits > 0.0 {
            term_tf += 1.0 + body_hits.ln();
        }
        if term_tf > 0.0 {
            matched_terms += 1;
            score += (term_tf * 2.2) / (term_tf + 1.2 * len_norm);
        }
    }
    let coverage = (matched_terms as f32) / (query_tokens.len() as f32);
    score * (0.65 + 0.35 * coverage)
}

fn build_clean_snippet(content: &str, query_tokens: &[String], max_chars: usize) -> String {
    let trimmed = content.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    // Try to center around the first matched query token
    let lower = trimmed.to_ascii_lowercase();
    let best_byte = query_tokens
        .iter()
        .filter_map(|t| lower.find(t.as_str()))
        .min();
    if let Some(pos) = best_byte
        && pos > 120
    {
        let start_char = trimmed[..pos].chars().count().saturating_sub(60);
        let excerpt: String = trimmed.chars().skip(start_char).take(max_chars).collect();
        return format!("…{}…", excerpt.trim());
    }
    let excerpt: String = trimmed.chars().take(max_chars).collect();
    format!("{}…", excerpt.trim())
}

impl AppService {
    /// Returns real-time Gemini / LLM provider rate-limit utilization (RPM, TPM, RPD),
    /// token totals, prefix cache savings, and local semantic/embedding cache hits.
    pub async fn get_ai_usage_snapshot(&self) -> AiUsageSnapshot {
        let rt = self.resolve_runtime(None).await;
        let (rpm_limit, tpm_limit, rpd_limit) = provider_rate_limits(&rt.provider, &rt.chat_model);
        let now = Utc::now();
        let one_min_ago = now - chrono::Duration::seconds(60);
        let one_day_ago = now - chrono::Duration::hours(24);

        let mut rpm_used = 0u32;
        let mut tpm_used = 0u64;
        let mut rpd_used = 0u32;
        let mut today_prompt_tokens = 0u64;
        let mut today_output_tokens = 0u64;
        let mut today_thought_tokens = 0u64;
        let mut today_cached_tokens = 0u64;
        let mut rate_limit_retries_today = 0u32;
        let mut last_prompt_tokens = 0u64;
        let mut last_cached_tokens = 0u64;
        let mut semantic_cache_hits = 0u64;
        let mut embed_cache_hits = 0u64;
        let mut embed_calls_today = 0u64;
        let mut last_rate_limit_at = None;

        if let Ok(mut st) = usage_state().lock() {
            st.events.retain(|e| e.at >= one_day_ago);
            for ev in &st.events {
                if ev.is_rate_limit {
                    rate_limit_retries_today += 1;
                    continue;
                }
                rpd_used += 1;
                today_prompt_tokens += ev.prompt_tokens;
                today_output_tokens += ev.output_tokens;
                today_thought_tokens += ev.thought_tokens;
                today_cached_tokens += ev.cached_tokens;
                if ev.at >= one_min_ago {
                    rpm_used += 1;
                    tpm_used += ev.prompt_tokens + ev.output_tokens + ev.thought_tokens;
                }
            }
            last_prompt_tokens = st.last_prompt_tokens;
            last_cached_tokens = st.last_cached_tokens;
            semantic_cache_hits = st.semantic_cache_hits;
            embed_cache_hits = st.embed_cache_hits;
            embed_calls_today = st.embed_calls_today;
            last_rate_limit_at = st.last_rate_limit_at;
        }

        AiUsageSnapshot {
            provider: rt.provider,
            model: rt.chat_model,
            rpm_used,
            rpm_limit,
            tpm_used,
            tpm_limit,
            rpd_used,
            rpd_limit,
            today_prompt_tokens,
            today_output_tokens,
            today_thought_tokens,
            today_cached_tokens,
            last_prompt_tokens,
            last_cached_tokens,
            semantic_cache_hits,
            embed_cache_hits,
            embed_calls_today,
            rate_limit_retries_today,
            last_rate_limit_at,
        }
    }

    /// Returns live statistics about Sentinel's SQLite Vector Knowledge Store.
    pub async fn get_vector_knowledge_stats(&self) -> DomainResult<VectorIndexStats> {
        self.store()
            .get_ai_vector_stats()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    /// Incrementally chunks, embeds, and indexes all household knowledge sources:
    /// Runbook Wiki pages, Household Memories, Memory Modules, House Assets & Maintenance,
    /// Indexed PDF Manuals, Uptime Monitors, and Past Chat Sessions.
    pub async fn reindex_vector_knowledge(&self, force: bool) -> DomainResult<VectorReindexReport> {
        let started = Instant::now();
        let rt = self.resolve_runtime(None).await;
        let (target_embedder, _target_dim) = desired_embedder_for_runtime(&rt);

        let candidates = self.collect_all_vector_candidates().await;
        let existing = self
            .store()
            .list_ai_vector_chunk_hashes(None)
            .await
            .unwrap_or_default();

        // Partition into unchanged vs needs-embedding
        let mut to_embed: Vec<&CandidateChunk> = Vec::new();
        let mut skipped_unchanged = 0usize;
        let mut keep_by_kind: HashMap<String, HashSet<String>> = HashMap::new();
        for k in [
            "runbook", "memory", "module", "asset", "manual", "uptime", "infra", "chat",
        ] {
            keep_by_kind.insert(k.to_string(), HashSet::new());
        }

        for c in &candidates {
            keep_by_kind
                .entry(c.source_kind.clone())
                .or_default()
                .insert(c.id.clone());

            let unchanged = !force
                && existing
                    .get(&c.id)
                    .is_some_and(|(h, emb)| h == &c.content_hash && emb == &target_embedder);
            if unchanged {
                skipped_unchanged += 1;
            } else {
                to_embed.push(c);
            }
        }

        let mut actual_embedder = target_embedder.clone();
        let mut actual_dim = if actual_embedder == LOCAL_EMBEDDER_ID {
            LOCAL_EMBED_DIM
        } else {
            PROVIDER_EMBED_DIM
        };
        let mut embedded_count = 0usize;

        // Embed in batches of 24 to stay fast and friendly to provider quotas
        for batch in to_embed.chunks(24) {
            let texts: Vec<String> = batch
                .iter()
                .map(|c| {
                    if c.section.is_empty() {
                        format!("{}\n{}", c.title, c.content)
                    } else {
                        format!("{} ({})\n{}", c.title, c.section, c.content)
                    }
                })
                .collect();
            let (emb_id, vecs) = embed_texts_resilient(&rt, &texts, false).await;
            actual_embedder = emb_id.clone();
            for (cand, vec) in batch.iter().zip(vecs) {
                actual_dim = vec.len();
                let blob = pack_f32_embedding(&vec);
                let _ = self
                    .store()
                    .upsert_ai_vector_chunk(UpsertAiVectorChunk {
                        id: cand.id.clone(),
                        source_kind: cand.source_kind.clone(),
                        source_id: cand.source_id.clone(),
                        title: cand.title.clone(),
                        section: cand.section.clone(),
                        content: cand.content.clone(),
                        content_hash: cand.content_hash.clone(),
                        embedder_id: emb_id.clone(),
                        embedding_dim: vec.len() as i32,
                        embedding_blob: blob,
                        metadata: cand.metadata.clone(),
                    })
                    .await;
                embedded_count += 1;
            }
        }

        let mut pruned_stale = 0usize;
        for (kind, keep) in keep_by_kind {
            if let Ok(n) = self
                .store()
                .prune_ai_vector_chunks_for_kind(kind, keep)
                .await
            {
                pruned_stale += n;
            }
        }

        if embedded_count > 0 || pruned_stale > 0 {
            bump_knowledge_cache_epoch();
        }

        let stats = self
            .store()
            .get_ai_vector_stats()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        Ok(VectorReindexReport {
            ok: true,
            embedder_id: stats.dominant_embedder.clone().unwrap_or(actual_embedder),
            embedding_dim: if stats.embedding_dim > 0 {
                stats.embedding_dim as usize
            } else {
                actual_dim
            },
            total_candidates: candidates.len(),
            embedded_new_or_updated: embedded_count,
            skipped_unchanged,
            pruned_stale,
            duration_ms: started.elapsed().as_millis() as u64,
            stats,
        })
    }

    async fn collect_all_vector_candidates(&self) -> Vec<CandidateChunk> {
        let mut out = Vec::new();
        let sys_actor = ActorContext::system("vector-indexer");

        // 1. Live Infrastructure Runbook Wiki pages (chunked by ## / ### heading)
        // Separate ingestion from retrieval authority: tag unpromoted agent patches as `agent_draft`
        // (and quarantined incident annotations as `incident_note`) until an operator promotes / merges in Git.
        let unpromoted_revs = self
            .store()
            .latest_active_unpromoted_revisions_by_slug()
            .await
            .unwrap_or_default();
        if let Ok(rb) = self.runbook_list_pages(&sys_actor, None, None).await {
            for p in rb.pages {
                if let Ok(detail) = self.runbook_get_page(&sys_actor, &p.slug).await {
                    let (trust_tier, provenance, revision_id) =
                        match unpromoted_revs.get(&detail.slug) {
                            Some(rev) if rev.status == "quarantined" => (
                                TRUST_INCIDENT_NOTE,
                                "triage_incident_quarantine",
                                Some(rev.id.as_str()),
                            ),
                            Some(rev) if rev.status == "applied_unpromoted" => (
                                TRUST_AGENT_DRAFT,
                                "agent_unmerged_patch",
                                Some(rev.id.as_str()),
                            ),
                            _ => (TRUST_AUTHORITATIVE_MANUAL, "git_authoritative", None),
                        };
                    let chunks = chunk_markdown_document(&detail.title, &detail.body, 1100);
                    for (idx, (section, content)) in chunks.into_iter().enumerate() {
                        let hash = sha256_hex(&format!(
                            "rb:{}:{}:{}:{}",
                            detail.slug, trust_tier, section, content
                        ));
                        out.push(CandidateChunk {
                            id: format!("runbook:{}:{idx}", detail.slug),
                            source_kind: "runbook".into(),
                            source_id: detail.slug.clone(),
                            title: detail.title.clone(),
                            section,
                            content,
                            content_hash: hash,
                            metadata: json!({
                                "slug": detail.slug,
                                "category": detail.category,
                                "tags": detail.tags,
                                "trust_tier": trust_tier,
                                "provenance": provenance,
                                "revision_id": revision_id,
                                "route": format!("/runbook?page={}", detail.slug),
                            }),
                        });
                    }
                }
            }
        }

        // 2. Persistent Household Memories
        if let Ok(memories) = self.store().list_ai_memories(None, 200).await {
            for m in memories {
                let content = format!(
                    "[{} · {}] {}: {}",
                    m.category, m.source, m.memory_key, m.content
                );
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("memory:{}", m.id),
                    source_kind: "memory".into(),
                    source_id: m.id.clone(),
                    title: m.memory_key.clone(),
                    section: m.category.clone(),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "actor_id": m.actor_id.map(|a| a.to_string()),
                        "category": m.category,
                        "source": m.source,
                        "route": "/assistant",
                    }),
                });
            }
        }

        // 3. Composable Memory Modules ("Brain Cartridges")
        if let Ok(modules) = self.store().list_ai_memory_modules().await {
            for m in modules {
                if !m.enabled || m.content.trim().is_empty() {
                    continue;
                }
                let chunks = chunk_markdown_document(&m.name, &m.content, 1100);
                for (idx, (section, content)) in chunks.into_iter().enumerate() {
                    let hash = sha256_hex(&format!("mod:{}:{}:{}", m.slug, section, content));
                    out.push(CandidateChunk {
                        id: format!("module:{}:{idx}", m.id),
                        source_kind: "module".into(),
                        source_id: m.slug.clone(),
                        title: m.name.clone(),
                        section,
                        content,
                        content_hash: hash,
                        metadata: json!({
                            "slug": m.slug,
                            "activation_mode": m.activation_mode,
                            "route": "/assistant",
                        }),
                    });
                }
            }
        }

        // 4. House Operations Assets & Maintenance History
        if let Ok(assets) = self.store().list_house_assets(None).await {
            let maint = self
                .store()
                .list_house_maintenance_entries(None, 120)
                .await
                .unwrap_or_default();
            let mut maint_by_asset: HashMap<String, Vec<String>> = HashMap::new();
            for entry in maint {
                let line = format!(
                    "{}: {}{}",
                    entry.service_date.as_deref().unwrap_or("undated"),
                    entry.work_performed,
                    entry
                        .notes
                        .as_deref()
                        .filter(|n| !n.trim().is_empty())
                        .map(|n| format!(" ({n})"))
                        .unwrap_or_default()
                );
                maint_by_asset.entry(entry.asset_id).or_default().push(line);
            }

            for a in assets {
                let mut lines = vec![format!("{} [{} / {}]", a.name, a.system_id, a.category)];
                if let Some(mfr) = a.manufacturer.as_deref().filter(|s| !s.is_empty()) {
                    lines.push(format!("Manufacturer: {mfr}"));
                }
                if let Some(mdl) = a.model.as_deref().filter(|s| !s.is_empty()) {
                    lines.push(format!("Model: {mdl}"));
                }
                if let Some(loc) = a.location_text.as_deref().filter(|s| !s.is_empty()) {
                    lines.push(format!("Location: {loc}"));
                }
                if let Some(purp) = a.purpose.as_deref().filter(|s| !s.is_empty()) {
                    lines.push(format!("Purpose: {purp}"));
                }
                if let Some(logs) = maint_by_asset.get(&a.id) {
                    lines.push(format!(
                        "Maintenance history: {}",
                        logs.iter().take(4).cloned().collect::<Vec<_>>().join(" | ")
                    ));
                }
                let content = lines.join("\n");
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("asset:{}", a.id),
                    source_kind: "asset".into(),
                    source_id: a.id.clone(),
                    title: a.name.clone(),
                    section: a.category.clone(),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "system_id": a.system_id,
                        "category": a.category,
                        "route": format!("/house/assets/{}", a.id),
                    }),
                });
            }
        }

        // 5. Indexed House Manuals (PDF extracted text, grouped 2 pages per chunk, capped per doc)
        if let Ok(docs) = self.store().list_house_documents().await {
            for doc in docs.into_iter().take(25) {
                if let Ok(pages) = self
                    .store()
                    .list_house_document_pages(&doc.id, None, None)
                    .await
                {
                    for pair in pages.chunks(2).take(12) {
                        let first_p = pair.first().map(|(p, _)| *p).unwrap_or(1);
                        let last_p = pair.last().map(|(p, _)| *p).unwrap_or(first_p);
                        let combined: String = pair
                            .iter()
                            .map(|(p, txt)| format!("[p.{p}] {}", txt.trim()))
                            .collect::<Vec<_>>()
                            .join("\n")
                            .chars()
                            .take(1200)
                            .collect();
                        if combined.trim().len() < 40 {
                            continue;
                        }
                        let sec = if first_p == last_p {
                            format!("Page {first_p}")
                        } else {
                            format!("Pages {first_p}–{last_p}")
                        };
                        let hash = sha256_hex(&format!("man:{}:{}:{}", doc.id, sec, combined));
                        out.push(CandidateChunk {
                            id: format!("manual:{}:p{first_p}", doc.id),
                            source_kind: "manual".into(),
                            source_id: doc.id.clone(),
                            title: doc.title.clone(),
                            section: sec,
                            content: combined,
                            content_hash: hash,
                            metadata: json!({
                                "document_id": doc.id,
                                "route": "/house/manuals",
                            }),
                        });
                    }
                }
            }
        }

        // 6. Uptime Monitors & Recent Health State
        if let Ok(monitors) = self.store().list_uptime_monitors().await {
            for mon in monitors {
                let recent = self
                    .store()
                    .list_recent_uptime_checks(mon.id.clone(), 3)
                    .await
                    .unwrap_or_default();
                let latest = recent.first();
                let status = latest.map(|c| c.status.as_str()).unwrap_or("pending");
                let msg = latest
                    .and_then(|c| c.message.as_deref())
                    .unwrap_or("No probes recorded yet");
                let content = format!(
                    "Uptime Monitor: {} ({})\nGroup: {}\nKind: {} · Target: {}\nLatest status: {} ({})\nInterval: {}s · Retries: {}",
                    mon.name,
                    mon.slug,
                    mon.group_name,
                    mon.kind,
                    mon.target,
                    status,
                    msg,
                    mon.interval_secs,
                    mon.retries
                );
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("uptime:{}", mon.id),
                    source_kind: "uptime".into(),
                    source_id: mon.slug.clone(),
                    title: mon.name.clone(),
                    section: mon.group_name.clone(),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "slug": mon.slug,
                        "group": mon.group_name,
                        "route": "/telemetry?tab=uptime",
                    }),
                });
            }
        }

        // 7. Cross-Session Past Chat Summaries & Recent Exchanges (strictly scoped by actor_id!)
        if let Ok(sessions) = self.store().list_recent_ai_chat_sessions_all(35).await {
            for s in sessions {
                let actor_str = s.actor_id.to_string();
                if let Ok(Some(summary)) = self.store().get_ai_chat_summary(s.id.clone()).await {
                    let content = format!(
                        "Past Conversation Summary ({}):\n{}",
                        s.title, summary.summary
                    );
                    let hash = sha256_hex(&content);
                    out.push(CandidateChunk {
                        id: format!("chat:{}:summary", s.id),
                        source_kind: "chat".into(),
                        source_id: s.id.clone(),
                        title: s.title.clone(),
                        section: "Conversation Summary".into(),
                        content,
                        content_hash: hash,
                        metadata: json!({
                            "actor_id": actor_str,
                            "session_id": s.id,
                            "route": "/assistant",
                        }),
                    });
                }
                if let Ok(msgs) = self.store().list_ai_chat_messages(s.id.clone(), 12).await {
                    let mut pair_idx = 0usize;
                    let mut i = 0usize;
                    while i < msgs.len() {
                        if msgs[i].role == "user" {
                            let u_txt: String = msgs[i].content.chars().take(360).collect();
                            let a_txt: String = msgs
                                .get(i + 1)
                                .filter(|m| m.role == "assistant")
                                .map(|m| m.content.chars().take(540).collect())
                                .unwrap_or_default();
                            if u_txt.trim().len() >= 12 && !a_txt.trim().is_empty() {
                                let content =
                                    format!("User asked: {u_txt}\nSentinel replied: {a_txt}");
                                let hash = sha256_hex(&content);
                                out.push(CandidateChunk {
                                    id: format!("chat:{}:t{pair_idx}", s.id),
                                    source_kind: "chat".into(),
                                    source_id: s.id.clone(),
                                    title: s.title.clone(),
                                    section: format!("Past exchange {}", pair_idx + 1),
                                    content,
                                    content_hash: hash,
                                    metadata: json!({
                                        "actor_id": actor_str,
                                        "session_id": s.id,
                                        "route": "/assistant",
                                    }),
                                });
                                pair_idx += 1;
                            }
                            i += 2;
                        } else {
                            i += 1;
                        }
                    }
                }
            }
        }

        // 8. Live Infrastructure Topology (UniFi Gateways, Switches + PoE Ports, APs, SSIDs/VLANs, Prometheus Hosts & UPS)
        if let Ok(resources) = self.store().list_resources().await {
            for r in resources {
                if !matches!(
                    r.kind,
                    sentinel_core::ResourceKind::NetworkDevice
                        | sentinel_core::ResourceKind::NetworkInterface
                ) {
                    continue;
                }
                let role = r
                    .state
                    .get("device_role")
                    .and_then(Value::as_str)
                    .unwrap_or("network_device");
                let model = r.state.get("model").and_then(Value::as_str).unwrap_or("");
                let ip = r.state.get("ip").and_then(Value::as_str).unwrap_or("");
                let mac = r.state.get("mac").and_then(Value::as_str).unwrap_or("");
                let poe_w = r
                    .state
                    .get("total_poe_watts")
                    .or_else(|| r.state.get("poe_watts"))
                    .or_else(|| r.state.get("poe_power_w"))
                    .and_then(Value::as_f64);
                let cmds: Vec<String> = r
                    .capabilities
                    .iter()
                    .flat_map(|c| c.supported_commands.iter().cloned())
                    .collect();

                let mut lines = vec![format!(
                    "Infrastructure Device: {} [role: {}]",
                    r.name, role
                )];
                if !model.is_empty() {
                    lines.push(format!("Model: {model}"));
                }
                if !ip.is_empty() || !mac.is_empty() {
                    lines.push(format!("Network: IP={ip} · MAC={mac}"));
                }
                if let Some(w) = poe_w
                    && w > 0.0
                {
                    lines.push(format!("PoE Draw: {w:.1}W"));
                }
                if !cmds.is_empty() {
                    lines.push(format!("Controllable commands: {}", cmds.join(", ")));
                }
                if let Some(ports) = r.state.get("poe_ports").and_then(Value::as_array) {
                    let port_lines: Vec<String> = ports
                        .iter()
                        .filter_map(|p| {
                            let idx = p.get("port_idx").and_then(Value::as_u64)?;
                            let pname = p.get("name").and_then(Value::as_str).unwrap_or("Port");
                            let watts = p
                                .get("poe_power_w")
                                .or_else(|| p.get("watts"))
                                .and_then(Value::as_f64)
                                .unwrap_or(0.0);
                            let up = p.get("up").and_then(Value::as_bool).unwrap_or(false);
                            if up || watts > 0.0 {
                                Some(format!("P{idx} ({pname}, {watts:.1}W)"))
                            } else {
                                None
                            }
                        })
                        .take(28)
                        .collect();
                    if !port_lines.is_empty() {
                        lines.push(format!(
                            "Active PoE/Switch Ports: {}",
                            port_lines.join(" · ")
                        ));
                    }
                }
                if let Some(wlans) = r.state.get("wlans").and_then(Value::as_array) {
                    let ssids: Vec<String> = wlans
                        .iter()
                        .filter_map(|w| {
                            let n = w.get("name").and_then(Value::as_str)?;
                            let en = w.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                            Some(format!("{n} ({})", if en { "enabled" } else { "disabled" }))
                        })
                        .collect();
                    if !ssids.is_empty() {
                        lines.push(format!("Wi-Fi SSIDs: {}", ssids.join(" · ")));
                    }
                }
                if let Some(nets) = r.state.get("networks").and_then(Value::as_array) {
                    let vlans: Vec<String> = nets
                        .iter()
                        .filter_map(|n| {
                            let nm = n.get("name").and_then(Value::as_str)?;
                            let vid = n.get("vlan_id").and_then(Value::as_u64);
                            let sub = n.get("subnet").and_then(Value::as_str).unwrap_or("");
                            Some(match vid {
                                Some(v) if !sub.is_empty() => format!("{nm} (VLAN {v}, {sub})"),
                                Some(v) => format!("{nm} (VLAN {v})"),
                                None if !sub.is_empty() => format!("{nm} ({sub})"),
                                None => nm.to_string(),
                            })
                        })
                        .collect();
                    if !vlans.is_empty() {
                        lines.push(format!("VLANs / Networks: {}", vlans.join(" · ")));
                    }
                }
                let content = lines.join("\n");
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("infra:net:{}", r.id),
                    source_kind: "infra".into(),
                    source_id: r.id.to_string(),
                    title: r.name.clone(),
                    section: format!("Network · {role}"),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "resource_id": r.id,
                        "role": role,
                        "route": "/network",
                    }),
                });
            }
        }

        // Index live Prometheus Compute Hosts & UPS Units (short 3s timeout so indexing never stalls)
        if let Ok(Ok(tel)) = tokio::time::timeout(
            Duration::from_secs(3),
            self.get_telemetry_overview(&sys_actor, Some("1h")),
        )
        .await
            && tel.available
        {
            for h in &tel.hosts {
                let role = h.role.as_deref().unwrap_or("compute");
                let mem_gb = h
                    .mem_total_bytes
                    .map(|b| format!("{:.1} GiB RAM", b / 1_073_741_824.0))
                    .unwrap_or_else(|| "RAM n/a".into());
                let content = format!(
                    "Compute Host: {} [role: {}]\nPrometheus Instance: {}\nCapacity: {}\nKernel: {}\nLogs: Queryable via query_infra_logs(host='{}')\nTelemetry: Queryable via telemetry_summary",
                    h.host,
                    role,
                    h.instance,
                    mem_gb,
                    h.kernel.as_deref().unwrap_or("Linux"),
                    h.host
                );
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("infra:host:{}", h.host),
                    source_kind: "infra".into(),
                    source_id: h.host.clone(),
                    title: h.host.clone(),
                    section: format!("Compute Host · {role}"),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "host": h.host,
                        "role": role,
                        "route": "/telemetry",
                    }),
                });
            }
            for u in &tel.ups_units {
                let loc = u.location.as_deref().unwrap_or("homelab");
                let model = u.model.as_deref().unwrap_or("UPS");
                let content = format!(
                    "Power & UPS Unit: {} ({})\nLocation: {}\nStatus: {}\nInstance: {}\nTelemetry: Battery charge, runtime, load % and line voltage live in telemetry_summary",
                    u.label, model, loc, u.status_label, u.instance
                );
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("infra:ups:{}", u.id),
                    source_kind: "infra".into(),
                    source_id: u.id.clone(),
                    title: u.label.clone(),
                    section: format!("Power & UPS · {loc}"),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "ups_id": u.id,
                        "location": loc,
                        "route": "/telemetry",
                    }),
                });
            }
        }

        // Index live Proxmox VE VMs, LXCs & Storage Pools when Proxmox API token is configured
        if let Ok(pve) = tokio::time::timeout(
            Duration::from_secs(3),
            self.query_proxmox_cluster_status(&sys_actor),
        )
        .await
            && pve.get("available").and_then(Value::as_bool) == Some(true)
            && let Some(workloads) = pve.get("workloads").and_then(Value::as_array)
        {
            for w in workloads {
                let vmid = w.get("vmid").and_then(Value::as_u64).unwrap_or(0);
                let name = w.get("name").and_then(Value::as_str).unwrap_or("workload");
                let kind = w.get("kind").and_then(Value::as_str).unwrap_or("qemu");
                let node = w.get("node").and_then(Value::as_str).unwrap_or("pve");
                let status = w.get("status").and_then(Value::as_str).unwrap_or("unknown");
                let cpus = w.get("cpus").and_then(Value::as_u64).unwrap_or(0);
                let mem_max = w.get("mem_max_gb").and_then(Value::as_f64).unwrap_or(0.0);
                let content = format!(
                    "Proxmox {kind} {vmid}: {name}\nNode: {node} · Status: {status}\nAllocated: {cpus} vCPUs · {mem_max:.1} GiB RAM\nControl: start, shutdown, reboot, or snapshot via control_proxmox_workload(vmid={vmid})"
                );
                let hash = sha256_hex(&content);
                out.push(CandidateChunk {
                    id: format!("infra:pve:{vmid}"),
                    source_kind: "infra".into(),
                    source_id: vmid.to_string(),
                    title: format!("{name} ({kind} {vmid})"),
                    section: format!("Proxmox VE · {node}"),
                    content,
                    content_hash: hash,
                    metadata: json!({
                        "vmid": vmid,
                        "node": node,
                        "kind": kind,
                        "route": "/telemetry",
                    }),
                });
            }
        }

        out
    }

    /// Hybrid Vector Cosine + BM25 Lexical Search fused via Reciprocal Rank Fusion (RRF).
    /// Enforces strict per-actor privacy isolation on `chat` and user-scoped `memory` chunks.
    pub async fn semantic_search_knowledge(
        &self,
        actor_id: ActorId,
        query: &str,
        source_kinds: Option<Vec<String>>,
        exclude_session_id: Option<&str>,
        limit: usize,
    ) -> DomainResult<Vec<VectorSearchHit>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let cap = limit.clamp(1, 20);
        let chunks = self
            .store()
            .list_ai_vector_chunks(source_kinds)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        if chunks.is_empty() {
            return Ok(Vec::new());
        }

        let actor_str = actor_id.to_string();
        let visible: Vec<AiVectorChunkRecord> = chunks
            .into_iter()
            .filter(|c| {
                // Privacy isolation for chat and private memories
                if let Some(owner) = c.metadata.get("actor_id").and_then(Value::as_str)
                    && !owner.is_empty()
                    && owner != actor_str
                {
                    return false;
                }
                if let Some(excl) = exclude_session_id
                    && c.source_kind == "chat"
                    && c.source_id == excl
                {
                    return false;
                }
                true
            })
            .collect();
        if visible.is_empty() {
            return Ok(Vec::new());
        }

        // Determine dominant embedder in visible chunks so query embedding matches stored vectors
        let mut emb_counts: HashMap<&str, usize> = HashMap::new();
        for c in &visible {
            *emb_counts.entry(c.embedder_id.as_str()).or_insert(0) += 1;
        }
        let dominant = emb_counts
            .into_iter()
            .max_by_key(|(_, n)| *n)
            .map(|(k, _)| k.to_string())
            .unwrap_or_else(|| LOCAL_EMBEDDER_ID.to_string());

        let local_q = local_ngram_embed(trimmed);
        let provider_q: Option<(String, Vec<f32>)> = if dominant != LOCAL_EMBEDDER_ID {
            self.embed_query_cached(trimmed, &dominant).await
        } else {
            None
        };

        let query_tokens = tokenize_for_search(trimmed);

        // Score every chunk on both vector cosine similarity and BM25 lexical relevance
        let mut vec_scores: Vec<(usize, f32)> = Vec::with_capacity(visible.len());
        let mut lex_scores: Vec<(usize, f32)> = Vec::with_capacity(visible.len());

        for (idx, chunk) in visible.iter().enumerate() {
            let v_score = if let Some((ref peid, ref pq)) = provider_q
                && &chunk.embedder_id == peid
            {
                cosine_similarity_packed(pq, &chunk.embedding_blob)
            } else if chunk.embedder_id == LOCAL_EMBEDDER_ID {
                cosine_similarity_packed(&local_q, &chunk.embedding_blob)
            } else {
                // Cross-embedder safety: compute on-the-fly local n-gram cosine so zero chunks are blind
                let fallback_vec = pack_f32_embedding(&local_ngram_embed(&chunk.content));
                cosine_similarity_packed(&local_q, &fallback_vec) * 0.85
            };
            let l_score = bm25_lexical_score(&query_tokens, chunk);
            vec_scores.push((idx, v_score));
            lex_scores.push((idx, l_score));
        }

        // Rank by vector similarity descending
        let mut vec_order = vec_scores.clone();
        vec_order.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut vec_rank: HashMap<usize, usize> = HashMap::with_capacity(visible.len());
        for (rank, (idx, score)) in vec_order.iter().enumerate() {
            if *score > 0.08 {
                vec_rank.insert(*idx, rank + 1);
            }
        }

        // Rank by lexical score descending
        let mut lex_order = lex_scores.clone();
        lex_order.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut lex_rank: HashMap<usize, usize> = HashMap::with_capacity(visible.len());
        for (rank, (idx, score)) in lex_order.iter().enumerate() {
            if *score > 0.05 {
                lex_rank.insert(*idx, rank + 1);
            }
        }

        // Reciprocal Rank Fusion + source priority weighting
        let mut fused: Vec<(usize, f64, f32, f32)> = Vec::new();
        for idx in 0..visible.len() {
            let vr = vec_rank.get(&idx).copied();
            let lr = lex_rank.get(&idx).copied();
            if vr.is_none() && lr.is_none() {
                continue;
            }
            let rrf_v = vr.map_or(0.0, |r| 1.0 / (50.0 + r as f64));
            let rrf_l = lr.map_or(0.0, |r| 1.0 / (50.0 + r as f64));
            let vs = vec_scores[idx].1;
            let ls = lex_scores[idx].1;
            // Slight boost for authoritative Runbook & Memories, scaled strictly by provenance trust tier
            // so unpromoted agent drafts or quarantined incident notes never outrank authoritative manuals.
            let chunk_tier = visible[idx]
                .metadata
                .get("trust_tier")
                .and_then(Value::as_str)
                .unwrap_or(match visible[idx].source_kind.as_str() {
                    "chat" => TRUST_AGENT_DRAFT,
                    _ => TRUST_AUTHORITATIVE_MANUAL,
                });
            let trust_weight = trust_tier_weight(chunk_tier);
            let kind_boost = match visible[idx].source_kind.as_str() {
                "runbook" => 1.12,
                "memory" | "module" => 1.08,
                "asset" | "manual" => 1.04,
                "uptime" => 1.02,
                _ => 0.96,
            };
            let combined =
                (rrf_v * 1.15 + rrf_l + (vs.max(0.0) as f64) * 0.015) * kind_boost * trust_weight;
            // Require meaningful signal so unrelated queries don't pollute context
            if vs < 0.22 && ls < 0.45 {
                continue;
            }
            fused.push((idx, combined, vs, ls));
        }

        fused.sort_by(|a, b| b.1.total_cmp(&a.1));
        let top_score = fused.first().map(|x| x.1).unwrap_or(1.0).max(1e-6);

        let hits = fused
            .into_iter()
            .take(cap)
            .map(|(idx, score, vs, ls)| {
                let c = &visible[idx];
                let rel_ratio = (score / top_score).clamp(0.0, 1.0);
                // Blend absolute cosine confidence with relative rank
                let abs_signal =
                    (vs.clamp(0.0, 1.0) as f64 * 0.65) + ((ls / (ls + 2.5)) as f64 * 0.35);
                let pct =
                    ((rel_ratio * 45.0 + abs_signal * 55.0).round() as i32).clamp(35, 99) as u8;
                let trust_tier = c
                    .metadata
                    .get("trust_tier")
                    .and_then(Value::as_str)
                    .unwrap_or(match c.source_kind.as_str() {
                        "chat" => TRUST_AGENT_DRAFT,
                        _ => TRUST_AUTHORITATIVE_MANUAL,
                    })
                    .to_string();
                let provenance = c
                    .metadata
                    .get("provenance")
                    .and_then(Value::as_str)
                    .unwrap_or(match c.source_kind.as_str() {
                        "runbook" => "git_authoritative",
                        "manual" | "asset" => "house_registry",
                        "infra" | "uptime" => "live_system",
                        "chat" => "chat_history",
                        _ => "household_memory",
                    })
                    .to_string();
                VectorSearchHit {
                    id: c.id.clone(),
                    source_kind: c.source_kind.clone(),
                    source_id: c.source_id.clone(),
                    title: c.title.clone(),
                    section: c.section.clone(),
                    snippet: build_clean_snippet(&c.content, &query_tokens, 360),
                    score,
                    relevance_pct: pct,
                    vec_score: vs,
                    lex_score: ls,
                    route: c
                        .metadata
                        .get("route")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    trust_tier,
                    provenance,
                    updated_at: c.updated_at,
                }
            })
            .collect();

        Ok(hits)
    }

    /// Background post-turn pipeline (non-blocking):
    /// 1. Indexes the new chat Q&A exchange into `ai_vector_chunks` for cross-session recall.
    /// 2. Distills durable household preferences/facts into `ai_memories` (with deduplication).
    /// 3. Maintains a rolling conversation summary once a thread exceeds 18 messages.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn spawn_post_turn_knowledge_pipeline(
        &self,
        actor: ActorContext,
        session_id: String,
        session_title: String,
        user_text: String,
        assistant_text: String,
        app_context: Option<AppContextPayload>,
        rt: EffectiveModelRuntime,
    ) {
        let app = self.clone();
        tokio::spawn(async move {
            // 1. Index this exchange into the vector store immediately
            if user_text.trim().len() >= 12 && assistant_text.trim().len() >= 20 {
                let content = format!(
                    "User asked: {}\nSentinel replied: {}",
                    user_text.chars().take(420).collect::<String>(),
                    assistant_text.chars().take(640).collect::<String>()
                );
                let hash = sha256_hex(&content);
                let chunk_id = format!("chat:{}:{}", session_id, &hash[..10]);
                let (emb_id, vecs) =
                    embed_texts_resilient(&rt, std::slice::from_ref(&content), false).await;
                if let Some(vec) = vecs.into_iter().next() {
                    let dim = vec.len() as i32;
                    let blob = pack_f32_embedding(&vec);
                    let _ = app
                        .store()
                        .upsert_ai_vector_chunk(UpsertAiVectorChunk {
                            id: chunk_id,
                            source_kind: "chat".into(),
                            source_id: session_id.clone(),
                            title: session_title.clone(),
                            section: "Recent exchange".into(),
                            content,
                            content_hash: hash,
                            embedder_id: emb_id,
                            embedding_dim: dim,
                            embedding_blob: blob,
                            metadata: json!({
                                "actor_id": actor.actor_id.to_string(),
                                "session_id": session_id,
                                "route": app_context
                                    .as_ref()
                                    .map_or("/assistant", |c| c.route.as_str()),
                            }),
                        })
                        .await;
                }
            }

            // 2. Auto-Memory Distillation (explicit cues + lightweight LLM extraction)
            app.distill_turn_memories(&actor, &rt, &user_text, &assistant_text)
                .await;

            // 2b. Living Memory Bank auto-ingestion (Markdown + graph + sidecar/embedded fallback)
            if !is_trivial_chat_turn(&user_text)
                && let Err(err) = app
                    .memory_bank()
                    .ingest(
                        &actor,
                        &user_text,
                        Some(&assistant_text),
                        app_context.as_ref(),
                        "chat_turn",
                    )
                    .await
            {
                tracing::debug!(error = %err, "post-turn living memory bank ingest skipped");
            }

            // 3. Rolling Thread Compaction for long conversations
            app.maybe_compact_chat_session(&rt, &session_id, &session_title)
                .await;
        });
    }

    async fn distill_turn_memories(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        user_text: &str,
        assistant_text: &str,
    ) {
        let trimmed = user_text.trim();
        if is_trivial_chat_turn(trimmed) {
            return;
        }

        let existing = self
            .store()
            .list_ai_memories(Some(actor.actor_id), 80)
            .await
            .unwrap_or_default();

        // Learn continuously from natural conversation via fast LLM extraction (or deterministic cues offline)
        let extracted = if rt.provider != "local" {
            extract_durable_facts_via_llm(rt, trimmed, assistant_text)
                .await
                .unwrap_or_default()
        } else {
            extract_durable_facts_deterministic(trimmed)
        };

        for (category, key, content, household_wide) in extracted.into_iter().take(2) {
            let content_clean = content.trim();
            if content_clean.len() < 8 {
                continue;
            }
            // Semantic dedupe & reinforcement against existing memories
            let new_vec = local_ngram_embed(content_clean);
            let existing_match = existing.iter().find(|m| {
                if m.memory_key.eq_ignore_ascii_case(&key) {
                    return true;
                }
                let prev_blob = pack_f32_embedding(&local_ngram_embed(&m.content));
                cosine_similarity_packed(&new_vec, &prev_blob) > 0.82
            });

            let (resolved_key, next_conf, next_evidence) = if let Some(prev) = existing_match {
                // Reinforce confirmed habits/preferences instead of duplicating
                (
                    prev.memory_key.clone(),
                    (prev.confidence + 0.06).min(0.96),
                    prev.evidence_count.saturating_add(1),
                )
            } else {
                (key, 0.78, 1)
            };

            let _ = self
                .store()
                .upsert_ai_memory(UpsertAiMemory {
                    actor_id: if household_wide {
                        None
                    } else {
                        Some(actor.actor_id)
                    },
                    category,
                    memory_key: resolved_key,
                    content: content_clean.to_string(),
                    confidence: next_conf,
                    source: "auto_distilled".into(),
                    evidence_count: next_evidence,
                })
                .await;
            bump_knowledge_cache_epoch();
        }
    }

    /// Cached query vector lookup (512-entry LRU/TTL) so repeat/similar queries cost 0ms and zero API calls.
    pub(crate) async fn embed_query_cached(
        &self,
        query: &str,
        preferred_embedder: &str,
    ) -> Option<(String, Vec<f32>)> {
        let norm = normalize_cache_query(query);
        if norm.is_empty() {
            return None;
        }
        let cache_key = format!("{preferred_embedder}::{norm}");
        if let Ok(guard) = query_embed_cache().lock()
            && let Some(hit) = guard.get(&cache_key)
            && hit.cached_at.elapsed() < Duration::from_secs(QUERY_EMBED_CACHE_TTL_SECS)
        {
            record_embed_cache_event(true);
            return Some((hit.embedder_id.clone(), hit.unit_vec.clone()));
        }

        record_embed_cache_event(false);
        let rt = self.resolve_runtime(None).await;
        let computed = tokio::time::timeout(
            Duration::from_millis(1200),
            embed_batch_with_provider(&rt, &[query.to_string()], true),
        )
        .await
        .ok()
        .flatten()
        .and_then(|(eid, mut vs)| {
            vs.pop().map(|v| {
                let unit = unpack_f32_embedding(&pack_f32_embedding(&v));
                (eid, unit)
            })
        })?;

        if let Ok(mut guard) = query_embed_cache().lock() {
            if guard.len() >= QUERY_EMBED_CACHE_MAX {
                guard.retain(|_, v| {
                    v.cached_at.elapsed() < Duration::from_secs(QUERY_EMBED_CACHE_TTL_SECS)
                });
                if guard.len() >= QUERY_EMBED_CACHE_MAX
                    && let Some(oldest_k) = guard
                        .iter()
                        .min_by_key(|(_, v)| v.cached_at)
                        .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest_k);
                }
            }
            guard.insert(
                cache_key,
                CachedQueryEmbedding {
                    embedder_id: computed.0.clone(),
                    unit_vec: computed.1.clone(),
                    cached_at: Instant::now(),
                },
            );
        }
        Some(computed)
    }

    /// Checks the vectorized semantic response cache for an equivalent static-knowledge question
    /// (cosine similarity >= 0.94, same actor, unchanged knowledge epoch, TTL <= 15 min).
    pub(crate) async fn lookup_semantic_response_cache(
        &self,
        actor_id: ActorId,
        model_key: &str,
        query: &str,
    ) -> Option<(String, Vec<Value>, u8)> {
        if !is_turn_eligible_for_semantic_cache(query, &[]) {
            return None;
        }
        let epoch = current_knowledge_epoch();
        let local_q = local_ngram_embed(query);

        let candidates: Vec<SemanticResponseCacheEntry> = {
            let guard = semantic_response_cache().lock().ok()?;
            guard
                .iter()
                .filter(|e| {
                    e.actor_id == actor_id
                        && e.model_key == model_key
                        && e.knowledge_epoch == epoch
                        && e.cached_at.elapsed() < Duration::from_secs(SEMANTIC_CACHE_TTL_SECS)
                })
                .cloned()
                .collect()
        };
        if candidates.is_empty() {
            return None;
        }

        let dominant_emb = candidates
            .first()
            .map(|c| c.embedder_id.as_str())
            .unwrap_or(LOCAL_EMBEDDER_ID);
        let provider_q = if dominant_emb != LOCAL_EMBEDDER_ID {
            self.embed_query_cached(query, dominant_emb).await
        } else {
            None
        };

        let mut best: Option<(&SemanticResponseCacheEntry, f32)> = None;
        for entry in &candidates {
            let sim = if let Some((ref peid, ref pq)) = provider_q
                && &entry.embedder_id == peid
            {
                cosine_similarity_packed(pq, &entry.query_blob)
            } else if entry.embedder_id == LOCAL_EMBEDDER_ID {
                cosine_similarity_packed(&local_q, &entry.query_blob)
            } else {
                0.0
            };
            if sim >= SEMANTIC_CACHE_COSINE_THRESHOLD && best.is_none_or(|(_, s)| sim > s) {
                best = Some((entry, sim));
            }
        }

        best.map(|(e, sim)| {
            record_semantic_cache_hit();
            let pct = (sim.clamp(0.0, 1.0) * 100.0).round() as u8;
            (e.reply_text.clone(), e.tool_traces.clone(), pct)
        })
    }

    /// Stores a verified static-knowledge answer into the vectorized semantic response cache.
    pub(crate) async fn store_semantic_response_cache(
        &self,
        actor_id: ActorId,
        model_key: &str,
        query: &str,
        reply_text: &str,
        tool_traces: &[Value],
    ) {
        if reply_text.trim().is_empty() || !is_turn_eligible_for_semantic_cache(query, tool_traces)
        {
            return;
        }
        let stats = self.store().get_ai_vector_stats().await.ok();
        let dominant = stats
            .and_then(|s| s.dominant_embedder)
            .unwrap_or_else(|| LOCAL_EMBEDDER_ID.to_string());
        let (embedder_id, unit_vec) = if dominant != LOCAL_EMBEDDER_ID {
            match self.embed_query_cached(query, &dominant).await {
                Some(pair) => pair,
                None => (LOCAL_EMBEDDER_ID.to_string(), local_ngram_embed(query)),
            }
        } else {
            (LOCAL_EMBEDDER_ID.to_string(), local_ngram_embed(query))
        };

        let entry = SemanticResponseCacheEntry {
            actor_id,
            model_key: model_key.to_string(),
            knowledge_epoch: current_knowledge_epoch(),
            embedder_id,
            query_blob: pack_f32_embedding(&unit_vec),
            reply_text: reply_text.to_string(),
            tool_traces: tool_traces.to_vec(),
            cached_at: Instant::now(),
        };

        if let Ok(mut guard) = semantic_response_cache().lock() {
            guard.retain(|e| e.cached_at.elapsed() < Duration::from_secs(SEMANTIC_CACHE_TTL_SECS));
            if guard.len() >= SEMANTIC_CACHE_MAX {
                guard.remove(0);
            }
            guard.push(entry);
        }
    }

    async fn maybe_compact_chat_session(
        &self,
        rt: &EffectiveModelRuntime,
        session_id: &str,
        session_title: &str,
    ) {
        let msgs = match self
            .store()
            .list_ai_chat_messages(session_id.to_string(), 100)
            .await
        {
            Ok(m) => m,
            Err(_) => return,
        };
        // Only summarize once thread passes 18 messages (keep latest 12 verbatim)
        if msgs.len() < 18 {
            return;
        }
        let to_summarize_count = msgs.len().saturating_sub(12) as i32;
        let existing = self
            .store()
            .get_ai_chat_summary(session_id.to_string())
            .await
            .ok()
            .flatten();
        if let Some(ref prev) = existing
            && to_summarize_count - prev.summarized_message_count < 6
        {
            return;
        }

        let older_slice = &msgs[..to_summarize_count as usize];
        let mut transcript = String::new();
        if let Some(ref prev) = existing {
            transcript.push_str("Previous summary:\n");
            transcript.push_str(&prev.summary);
            transcript.push_str("\n\nAdditional older messages:\n");
        }
        for m in older_slice.iter().rev().take(16).rev() {
            let role = if m.role == "user" {
                "Homeowner"
            } else {
                "Sentinel"
            };
            let snippet: String = m.content.chars().take(260).collect();
            transcript.push_str(&format!("- {role}: {snippet}\n"));
        }

        let summary_text = if rt.provider != "local" {
            summarize_thread_via_llm(rt, session_title, &transcript)
                .await
                .unwrap_or_else(|| deterministic_thread_summary(older_slice))
        } else {
            deterministic_thread_summary(older_slice)
        };

        if !summary_text.trim().is_empty() {
            let _ = self
                .store()
                .upsert_ai_chat_summary(
                    session_id.to_string(),
                    summary_text.trim().chars().take(1800).collect(),
                    to_summarize_count,
                )
                .await;
        }
    }

    /// On-demand context compaction triggered from the Usage Ring drawer:
    /// rolls older turns of an actor-owned session into `ai_chat_summaries` to
    /// shrink prompt token footprint while keeping recent turns intact.
    pub async fn compact_chat_session_now(
        &self,
        actor: &ActorContext,
        session_id: &str,
    ) -> DomainResult<Value> {
        let Some(session) = self
            .store()
            .get_ai_chat_session(session_id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
        else {
            return Err(DomainError::NotFound("chat session not found".into()));
        };
        if session.actor_id != actor.actor_id {
            return Err(DomainError::Forbidden(
                "chat session belongs to another user".into(),
            ));
        }

        let msgs = self
            .store()
            .list_ai_chat_messages(session_id.to_string(), 120)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        if msgs.len() < 4 {
            return Ok(json!({
                "ok": true,
                "compacted_messages": 0,
                "estimated_tokens_saved": 0,
                "summary": "This chat is already compact (fewer than 4 messages).",
            }));
        }

        let keep_recent = if msgs.len() > 10 { 6 } else { 2 };
        let compact_count = msgs.len().saturating_sub(keep_recent);
        let older_slice = &msgs[..compact_count];
        let raw_chars: usize = older_slice.iter().map(|m| m.content.len()).sum();

        let existing = self
            .store()
            .get_ai_chat_summary(session_id.to_string())
            .await
            .ok()
            .flatten();
        let mut transcript = String::new();
        if let Some(ref prev) = existing {
            transcript.push_str("Previous summary:\n");
            transcript.push_str(&prev.summary);
            transcript.push_str("\n\nMessages to compact:\n");
        }
        for m in older_slice.iter().rev().take(24).rev() {
            let role = if m.role == "user" {
                "Homeowner"
            } else {
                "Sentinel"
            };
            let snippet: String = m.content.chars().take(280).collect();
            transcript.push_str(&format!("- {role}: {snippet}\n"));
        }

        let rt = self.resolve_runtime(None).await;
        let summary_text = if rt.provider != "local" {
            summarize_thread_via_llm(&rt, &session.title, &transcript)
                .await
                .unwrap_or_else(|| deterministic_thread_summary(older_slice))
        } else {
            deterministic_thread_summary(older_slice)
        };
        let cleaned: String = summary_text.trim().chars().take(1800).collect();
        let saved_tokens = (raw_chars.saturating_sub(cleaned.len())) / 4;

        self.store()
            .upsert_ai_chat_summary(
                session_id.to_string(),
                cleaned.clone(),
                compact_count as i32,
            )
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        Ok(json!({
            "ok": true,
            "compacted_messages": compact_count,
            "estimated_tokens_saved": saved_tokens,
            "summary": cleaned,
        }))
    }

    /// Background Tokio task that warms and periodically refreshes the SQLite Vector Knowledge Store.
    pub fn spawn_vector_indexer(app: Arc<AppService>) {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(18)).await;
            let mut ticker = tokio::time::interval(Duration::from_secs(600));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                match app.reindex_vector_knowledge(false).await {
                    Ok(rep) => {
                        if rep.embedded_new_or_updated > 0 || rep.pruned_stale > 0 {
                            tracing::info!(
                                embedder = %rep.embedder_id,
                                total = rep.stats.total_chunks,
                                updated = rep.embedded_new_or_updated,
                                pruned = rep.pruned_stale,
                                ms = rep.duration_ms,
                                "Vector knowledge store synchronized"
                            );
                        }
                    }
                    Err(e) => {
                        tracing::warn!(error = %e, "Background vector knowledge sync failed");
                    }
                }
            }
        });
    }
}

fn is_trivial_chat_turn(user_text: &str) -> bool {
    let trimmed = user_text.trim();
    if trimmed.len() < 14 {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    let word_count = trimmed.split_whitespace().count();
    word_count <= 2
        || matches!(
            lower.trim_end_matches(['!', '.', '?']),
            "hi" | "hello"
                | "hey"
                | "thanks"
                | "thank you"
                | "ok"
                | "okay"
                | "cool"
                | "got it"
                | "yes"
                | "no"
                | "sure"
        )
}

fn extract_durable_facts_deterministic(user_text: &str) -> Vec<(String, String, String, bool)> {
    let lower = user_text.to_ascii_lowercase();
    for cue in ["remember that ", "remember: ", "note that "] {
        if let Some(idx) = lower.find(cue) {
            let fact = user_text[idx + cue.len()..]
                .trim()
                .trim_end_matches('.')
                .to_string();
            if fact.len() >= 8 {
                let key: String = fact
                    .to_ascii_lowercase()
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                    .take(36)
                    .collect();
                return vec![("fact".into(), key.trim_matches('_').to_string(), fact, true)];
            }
        }
    }
    Vec::new()
}

fn deterministic_thread_summary(messages: &[sentinel_storage::AiChatMessageRecord]) -> String {
    let mut bullets = Vec::new();
    let recent_user: Vec<&sentinel_storage::AiChatMessageRecord> = messages
        .iter()
        .filter(|m| m.role == "user")
        .rev()
        .take(6)
        .collect();
    for m in recent_user.into_iter().rev() {
        let line: String = m.content.trim().chars().take(140).collect();
        if !line.is_empty() {
            bullets.push(format!("- Discussed: {line}"));
        }
    }
    bullets.join("\n")
}

async fn call_fast_json_helper(rt: &EffectiveModelRuntime, prompt: &str) -> Option<String> {
    let client = ai_http_client();
    match rt.provider.as_str() {
        "gemini" => {
            let key = rt.api_key.as_deref().filter(|k| !k.is_empty())?;
            let url = format!(
                "{}/models/{}:generateContent?key={}",
                rt.base_url.trim_end_matches('/'),
                rt.chat_model,
                key
            );
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(15))
                .json(&json!({
                    "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
                    "generationConfig": { "temperature": 0.0, "maxOutputTokens": 450 }
                }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            val.pointer("/candidates/0/content/parts/0/text")
                .and_then(Value::as_str)
                .map(str::to_string)
        }
        "openai" => {
            let key = rt.api_key.as_deref().filter(|k| !k.is_empty())?;
            let url = format!("{}/chat/completions", rt.base_url.trim_end_matches('/'));
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(15))
                .bearer_auth(key)
                .json(&json!({
                    "model": rt.chat_model,
                    "temperature": 0.0,
                    "max_tokens": 450,
                    "messages": [{ "role": "user", "content": prompt }]
                }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            val.pointer("/choices/0/message/content")
                .and_then(Value::as_str)
                .map(str::to_string)
        }
        "anthropic" => {
            let key = rt.api_key.as_deref().filter(|k| !k.is_empty())?;
            let url = format!("{}/v1/messages", rt.base_url.trim_end_matches('/'));
            let resp = client
                .post(&url)
                .timeout(Duration::from_secs(15))
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": rt.chat_model,
                    "temperature": 0.0,
                    "max_tokens": 450,
                    "messages": [{ "role": "user", "content": prompt }]
                }))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            val.pointer("/content/0/text")
                .and_then(Value::as_str)
                .map(str::to_string)
        }
        _ => None,
    }
}

async fn extract_durable_facts_via_llm(
    rt: &EffectiveModelRuntime,
    user_text: &str,
    assistant_text: &str,
) -> Option<Vec<(String, String, String, bool)>> {
    let prompt = format!(
        "You are Sentinel's background memory learner. From this exchange, extract at most 2 DURABLE personal or household preferences, lighting/climate style choices, room/device nicknames, schedules, habits, or corrections that will help Sentinel personalize future conversations.\n\
        Examples worth saving: favorite room color temperature (e.g. 'Homeowner likes Living Room and Master lights warm white 2700K'), room aliases ('My lights means Master bedroom'), sleep temperatures, pet/family details, infrastructure preferences.\n\
        Do NOT save one-off status questions ('are lights on?', 'what can you do?').\n\
        Return ONLY valid JSON array: [{{\"category\":\"preference|fact|alias|habit\",\"key\":\"short_snake_key\",\"content\":\"concise factual sentence\",\"household_wide\":true|false}}]. Return [] if nothing durable.\n\n\
        Homeowner: {}\n\
        Sentinel: {}",
        user_text.chars().take(600).collect::<String>(),
        assistant_text.chars().take(400).collect::<String>()
    );
    let raw = call_fast_json_helper(rt, &prompt).await?;
    let trimmed = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let arr: Vec<Value> = serde_json::from_str(trimmed).ok()?;
    let mut out = Vec::new();
    for item in arr.into_iter().take(2) {
        let cat = item
            .get("category")
            .and_then(Value::as_str)
            .unwrap_or("fact")
            .to_string();
        let key = item
            .get("key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let content = item
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let hw = item
            .get("household_wide")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if !key.is_empty() && content.len() >= 8 {
            out.push((cat, key, content, hw));
        }
    }
    Some(out)
}

async fn summarize_thread_via_llm(
    rt: &EffectiveModelRuntime,
    title: &str,
    transcript: &str,
) -> Option<String> {
    let prompt = format!(
        "Produce a crisp, factual 4-6 bullet summary of the key decisions, findings, devices, and open context from this earlier part of the Sentinel conversation titled \"{title}\". Keep exact device/page names and values. Under 180 words.\n\n{transcript}"
    );
    call_fast_json_helper(rt, &prompt).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_markdown_by_headings_and_preserves_code_fences() {
        let md = "Intro text here.\n\n## Networking\nVLAN 40 holds cameras.\n```bash\n## not a heading\necho hi\n```\n\n### Storage\nNAS mounts via NFS.\n";
        let chunks = chunk_markdown_document("Architecture", md, 800);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0].0, "Overview");
        assert_eq!(chunks[1].0, "Networking");
        assert!(chunks[1].1.contains("## not a heading"));
        assert_eq!(chunks[2].0, "Storage");
    }

    #[test]
    fn local_ngram_embeddings_rank_semantic_overlap_higher() {
        let q = local_ngram_embed("camera vlan isolation firewall rules");
        let relevant = pack_f32_embedding(&local_ngram_embed(
            "Security cameras sit on isolated VLAN 40 with strict firewall rules blocking LAN.",
        ));
        let unrelated = pack_f32_embedding(&local_ngram_embed(
            "Bedroom thermostat schedule keeps temperature at 68 degrees overnight.",
        ));
        let s_rel = cosine_similarity_packed(&q, &relevant);
        let s_unrel = cosine_similarity_packed(&q, &unrelated);
        assert!(
            s_rel > s_unrel + 0.15,
            "expected relevant ({s_rel}) > unrelated ({s_unrel})"
        );
    }

    #[test]
    fn semantic_cache_gate_allows_static_docs_and_blocks_live_or_mutating_turns() {
        assert!(is_turn_eligible_for_semantic_cache(
            "how is vlan 40 isolated in our runbook?",
            &[json!({ "tool": "runbook_read", "status": "ok" })]
        ));
        assert!(!is_turn_eligible_for_semantic_cache(
            "are the bedroom lights on right now?",
            &[]
        ));
        assert!(!is_turn_eligible_for_semantic_cache(
            "check home architecture",
            &[json!({ "tool": "control_lights", "status": "ok" })]
        ));
        assert!(!is_turn_eligible_for_semantic_cache(
            "check home architecture",
            &[json!({ "tool": "get_uptime_status", "status": "ok" })]
        ));
    }
}
