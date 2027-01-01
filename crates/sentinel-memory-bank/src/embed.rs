//! Deterministic 256-dimensional local n-gram + token hybrid embedder and optional
//! HTTP OpenAI-compatible / Ollama embedding and LLM distillation client with offline fallback.

use std::collections::BTreeSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::markdown::sanitize_slug;
use crate::types::{
    AppContextHint, EdgeRelation, IngestCandidate, MemoryKind, NoteLink, TrustTier, truncate_chars,
};

/// Dimensionality of the deterministic local hybrid vector.
pub const LOCAL_EMBED_DIM: usize = 256;
/// Identifier recorded for deterministic local embeddings.
pub const LOCAL_EMBEDDER_ID: &str = "local-hybrid-ngram-256";
/// Maximum network timeout for optional remote embedding / LLM requests.
const REMOTE_TIMEOUT: Duration = Duration::from_secs(4);

/// Embedding result containing both the always-populated 256d local vector and optional remote vector.
#[derive(Debug, Clone)]
pub struct EmbeddingBundle {
    /// Identifier of the primary embedder (`LOCAL_EMBEDDER_ID` or remote model ID).
    pub embedder_id: String,
    /// Dimension of `remote_vec` if present, otherwise `LOCAL_EMBED_DIM`.
    pub embedding_dim: usize,
    /// Optional remote vector when `SENTINEL_MEMORY_EMBED_URL` succeeded.
    pub remote_vec: Option<Vec<f32>>,
    /// Always-populated deterministic 256d local vector.
    pub local_vec: Vec<f32>,
}

/// Optional HTTP client for remote embedding generation and LLM memory distillation.
#[derive(Debug, Clone)]
pub struct MemoryModelClient {
    http: Option<reqwest::Client>,
    embed_url: Option<String>,
    embed_model: String,
    embed_api_key: Option<String>,
    llm_url: Option<String>,
    llm_model: String,
    llm_api_key: Option<String>,
}

impl MemoryModelClient {
    /// Creates a new model client from optional endpoint configurations.
    #[must_use]
    pub fn new(
        embed_url: Option<String>,
        embed_model: Option<String>,
        embed_api_key: Option<String>,
        llm_url: Option<String>,
        llm_model: Option<String>,
        llm_api_key: Option<String>,
    ) -> Self {
        let has_remote = embed_url.is_some() || llm_url.is_some();
        let http = if has_remote {
            reqwest::Client::builder()
                .connect_timeout(REMOTE_TIMEOUT)
                .timeout(REMOTE_TIMEOUT)
                .build()
                .ok()
        } else {
            None
        };
        Self {
            http,
            embed_url,
            embed_model: embed_model.unwrap_or_else(|| "text-embedding-3-small".to_string()),
            embed_api_key,
            llm_url,
            llm_model: llm_model.unwrap_or_else(|| "gpt-4o-mini".to_string()),
            llm_api_key,
        }
    }

    /// Returns the active query embedder identifier and dimension.
    #[must_use]
    pub fn active_embedder_label(&self) -> String {
        match &self.embed_url {
            Some(_) => format!("remote:{}", self.embed_model),
            None => LOCAL_EMBEDDER_ID.to_string(),
        }
    }

    /// Computes both the deterministic 256d local embedding and (if configured & reachable) the remote embedding.
    pub async fn embed(&self, text: &str) -> EmbeddingBundle {
        let local_vec = embed_local(text);
        if let (Some(client), Some(url)) = (&self.http, &self.embed_url) {
            match fetch_remote_embedding(
                client,
                url,
                &self.embed_model,
                self.embed_api_key.as_deref(),
                text,
            )
            .await
            {
                Ok(vec) if !vec.is_empty() => {
                    let dim = vec.len();
                    return EmbeddingBundle {
                        embedder_id: format!("remote:{}", self.embed_model),
                        embedding_dim: dim,
                        remote_vec: Some(l2_normalize(vec)),
                        local_vec,
                    };
                }
                Ok(_) => {
                    tracing::debug!("remote embedding response was empty; using local fallback");
                }
                Err(err) => {
                    tracing::debug!(error = %err, "remote embedding failed; using local fallback");
                }
            }
        }

        EmbeddingBundle {
            embedder_id: LOCAL_EMBEDDER_ID.to_string(),
            embedding_dim: LOCAL_EMBED_DIM,
            remote_vec: None,
            local_vec,
        }
    }

    /// Distills durable memory candidates from a turn via configured LLM or deterministic local fallback.
    pub async fn distill(
        &self,
        user_text: &str,
        assistant_text: Option<&str>,
        app_context: Option<&AppContextHint>,
        scope: &str,
    ) -> Vec<IngestCandidate> {
        if let (Some(client), Some(url)) = (&self.http, &self.llm_url) {
            match fetch_remote_distillation(
                client,
                url,
                &self.llm_model,
                self.llm_api_key.as_deref(),
                user_text,
                assistant_text,
                app_context,
                scope,
            )
            .await
            {
                Ok(items) if !items.is_empty() => return items,
                Ok(_) => {}
                Err(err) => {
                    tracing::debug!(error = %err, "remote LLM distillation failed; using deterministic local fallback");
                }
            }
        }

        distill_local(user_text, assistant_text, app_context, scope)
    }
}

/// Computes a deterministic L2-normalized 256-dimensional hybrid token + character n-gram vector.
#[must_use]
pub fn embed_local(text: &str) -> Vec<f32> {
    let mut vec = vec![0.0f32; LOCAL_EMBED_DIM];
    let normalized = text.to_ascii_lowercase();
    let tokens: Vec<&str> = normalized
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
        .filter(|t| t.len() >= 2)
        .collect();

    if tokens.is_empty() {
        return vec;
    }

    for token in &tokens {
        // Whole-token feature (strong weight)
        add_hashed_feature(&mut vec, token.as_bytes(), 2.0);
        // Sub-word splits on '-' / '_'
        if token.contains('-') || token.contains('_') {
            for sub in token.split(['-', '_']).filter(|s| s.len() >= 2) {
                add_hashed_feature(&mut vec, sub.as_bytes(), 1.25);
            }
        }
        // Character 3-grams and 4-grams for typo/morphology resilience
        let bytes = token.as_bytes();
        if bytes.len() >= 3 {
            for win in bytes.windows(3) {
                add_hashed_feature(&mut vec, win, 0.7);
            }
        }
        if bytes.len() >= 4 {
            for win in bytes.windows(4) {
                add_hashed_feature(&mut vec, win, 0.55);
            }
        }
    }

    // Token bigrams for phrase affinity
    for pair in tokens.windows(2) {
        let bigram = format!("{} {}", pair[0], pair[1]);
        add_hashed_feature(&mut vec, bigram.as_bytes(), 1.1);
    }

    l2_normalize(vec)
}

fn add_hashed_feature(vec: &mut [f32], bytes: &[u8], weight: f32) {
    let h = fnv1a_64(bytes);
    let idx = (h as usize) % LOCAL_EMBED_DIM;
    let sign = if ((h >> 32) & 1) == 0 { 1.0 } else { -1.0 };
    vec[idx] += sign * weight;
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn l2_normalize(mut vec: Vec<f32>) -> Vec<f32> {
    let norm_sq: f32 = vec.iter().map(|v| v * v).sum();
    if norm_sq <= f32::EPSILON {
        return vec;
    }
    let inv = 1.0 / norm_sq.sqrt();
    for v in &mut vec {
        *v *= inv;
    }
    vec
}

/// Encodes an `f32` embedding slice into compact little-endian bytes for SQLite BLOB storage.
#[must_use]
pub fn encode_f32_le(vec: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vec.len() * 4);
    for v in vec {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    bytes
}

/// Decodes little-endian SQLite BLOB bytes back into an `f32` vector.
#[must_use]
pub fn decode_f32_le(bytes: &[u8]) -> Vec<f32> {
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.as_chunks::<4>().0 {
        out.push(f32::from_le_bytes(*chunk));
    }
    out
}

/// Computes cosine similarity clamped to `[0.0, 1.0]`.
#[must_use]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = f64::from(x);
        let yf = f64::from(y);
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        (dot / denom).clamp(0.0, 1.0)
    }
}

/// Deterministic offline distillation extracting durable facts, preferences, procedures, and entity links.
#[must_use]
pub fn distill_local(
    user_text: &str,
    assistant_text: Option<&str>,
    app_context: Option<&AppContextHint>,
    scope: &str,
) -> Vec<IngestCandidate> {
    let mut candidates = Vec::new();
    let mut seen_titles = BTreeSet::new();

    let combined_sources = [Some(user_text), assistant_text];
    let mut base_entities: Vec<String> = Vec::new();
    let mut base_routes: Vec<String> = Vec::new();
    let mut base_links: Vec<NoteLink> = Vec::new();

    if let Some(ctx) = app_context {
        if !ctx.route.trim().is_empty() {
            base_routes.push(ctx.route.trim().to_string());
        }
        if let Some(ent) = &ctx.entity {
            if !ent.id.trim().is_empty() {
                base_entities.push(ent.id.trim().to_string());
                base_links.push(NoteLink {
                    target: format!("entity:{}", sanitize_slug(&ent.id)),
                    rel: EdgeRelation::BelongsTo,
                    weight: 1.0,
                });
            }
            if !ent.label.trim().is_empty() && !base_entities.contains(&ent.label) {
                base_entities.push(ent.label.trim().to_string());
            }
        }
    }

    for source_opt in combined_sources.into_iter().flatten() {
        for raw_sentence in source_opt.split(['\n', '.', ';']) {
            let sentence = raw_sentence.trim();
            if sentence.len() < 14 {
                continue;
            }
            let lower = sentence.to_ascii_lowercase();
            let detected = detect_cue_kind(&lower);
            let Some((kind, cue_trust, base_salience)) = detected else {
                continue;
            };

            let cleaned = strip_leading_cue(sentence);
            if cleaned.len() < 8 {
                continue;
            }

            let title = derive_candidate_title(&cleaned);
            let slug = sanitize_slug(&title);
            if !seen_titles.insert(slug) {
                continue;
            }

            let mut tags = Vec::new();
            if lower.contains("filter") || lower.contains("hvac") || lower.contains("furnace") {
                tags.push("hvac".to_string());
            }
            if lower.contains("thermostat")
                || lower.contains("temperature")
                || lower.contains("setpoint")
            {
                tags.push("climate".to_string());
            }
            if lower.contains("prefer") || lower.contains("always") || lower.contains("never") {
                tags.push("preference".to_string());
            }
            if lower.contains("fixed by") || lower.contains("reset") || lower.contains("procedure")
            {
                tags.push("runbook".to_string());
            }

            let mut links = base_links.clone();
            if lower.contains("prefer") {
                for ent in &base_entities {
                    links.push(NoteLink {
                        target: format!("entity:{}", sanitize_slug(ent)),
                        rel: EdgeRelation::Prefers,
                        weight: 1.0,
                    });
                }
            } else if lower.contains("fixed by") {
                for ent in &base_entities {
                    links.push(NoteLink {
                        target: format!("entity:{}", sanitize_slug(ent)),
                        rel: EdgeRelation::FixedBy,
                        weight: 1.1,
                    });
                }
            }

            candidates.push(IngestCandidate {
                id: None,
                title,
                content: cleaned,
                kind,
                trust_tier: Some(cue_trust),
                salience: Some(base_salience),
                confidence: Some(0.84),
                pinned: Some(false),
                authoritative: Some(false),
                scope: Some(scope.to_string()),
                tags,
                entities: base_entities.clone(),
                routes: base_routes.clone(),
                pointer_uri: None,
                links,
            });

            if candidates.len() >= 6 {
                return candidates;
            }
        }
    }

    candidates
}

fn detect_cue_kind(lower: &str) -> Option<(MemoryKind, TrustTier, f64)> {
    if lower.starts_with("remember that")
        || lower.starts_with("remember:")
        || lower.starts_with("note that")
        || lower.starts_with("note:")
        || lower.contains("actually ")
        || lower.contains("changed to ")
        || lower.contains("replaced with ")
    {
        return Some((MemoryKind::Fact, TrustTier::Verified, 0.78));
    }
    if lower.contains("fixed by") || lower.contains("resolved by") || lower.contains("runbook") {
        return Some((MemoryKind::Procedure, TrustTier::Verified, 0.76));
    }
    if lower.contains("prefer ")
        || lower.contains("always ")
        || lower.contains("never ")
        || lower.contains("favorite ")
    {
        return Some((MemoryKind::Fact, TrustTier::Verified, 0.75));
    }
    if lower.contains("filter size")
        || lower.contains("model is")
        || lower.contains("serial is")
        || lower.contains("setpoint")
        || lower.contains("port is")
        || lower.contains("spec is")
        || lower.contains("uses ")
        || lower.contains("installed ")
    {
        return Some((MemoryKind::Fact, TrustTier::Observed, 0.72));
    }
    None
}

fn strip_leading_cue(sentence: &str) -> String {
    let prefixes = [
        "remember that ",
        "remember: ",
        "note that ",
        "note: ",
        "please remember that ",
        "please note that ",
    ];
    let lower = sentence.to_ascii_lowercase();
    for p in prefixes {
        if lower.starts_with(p) {
            return sentence[p.len()..].trim().to_string();
        }
    }
    sentence.trim().to_string()
}

fn derive_candidate_title(content: &str) -> String {
    // If "X is Y" or "X uses Y", prefer compact subject + descriptor.
    let stripped = content.trim();
    if let Some((lhs, _)) = stripped.split_once(':')
        && lhs.len() >= 3
        && lhs.len() <= 56
    {
        return truncate_chars(lhs.trim(), 60);
    }
    truncate_chars(stripped, 64)
}

#[derive(Debug, Serialize)]
struct OpenAiEmbedReq<'a> {
    input: &'a str,
    model: &'a str,
}

#[derive(Debug, Deserialize)]
struct OpenAiEmbedResp {
    #[serde(default)]
    data: Vec<OpenAiEmbedItem>,
    #[serde(default)]
    embedding: Vec<f32>,
}

#[derive(Debug, Deserialize)]
struct OpenAiEmbedItem {
    embedding: Vec<f32>,
}

#[derive(Debug, Serialize)]
struct OllamaEmbedReq<'a> {
    model: &'a str,
    prompt: &'a str,
}

async fn fetch_remote_embedding(
    client: &reqwest::Client,
    url: &str,
    model: &str,
    api_key: Option<&str>,
    text: &str,
) -> Result<Vec<f32>, String> {
    let is_ollama = url.contains("/api/embeddings");
    let mut req = client.post(url);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let resp = if is_ollama {
        req.json(&OllamaEmbedReq {
            model,
            prompt: text,
        })
        .send()
        .await
    } else {
        req.json(&OpenAiEmbedReq { input: text, model })
            .send()
            .await
    }
    .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("embedding HTTP {}", resp.status()));
    }

    let parsed: OpenAiEmbedResp = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(first) = parsed.data.into_iter().next() {
        return Ok(first.embedding);
    }
    Ok(parsed.embedding)
}

#[derive(Debug, Serialize)]
struct ChatCompletionsReq<'a> {
    model: &'a str,
    temperature: f32,
    messages: Vec<ChatMessage<'a>>,
}

#[derive(Debug, Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: String,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionsResp {
    #[serde(default)]
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatChoiceMessage,
}

#[derive(Debug, Deserialize)]
struct ChatChoiceMessage {
    content: String,
}

#[derive(Debug, Deserialize)]
struct LlmDistilledPayload {
    #[serde(default)]
    items: Vec<IngestCandidate>,
}

#[allow(clippy::too_many_arguments)]
async fn fetch_remote_distillation(
    client: &reqwest::Client,
    url: &str,
    model: &str,
    api_key: Option<&str>,
    user_text: &str,
    assistant_text: Option<&str>,
    app_context: Option<&AppContextHint>,
    scope: &str,
) -> Result<Vec<IngestCandidate>, String> {
    let ctx_summary = app_context
        .map(|c| {
            format!(
                "Route: {} ({}), Entity: {}",
                c.route,
                c.page_label,
                c.entity
                    .as_ref()
                    .map(|e| format!("{}:{} ({})", e.kind, e.id, e.label))
                    .unwrap_or_else(|| "none".to_string())
            )
        })
        .unwrap_or_else(|| "none".to_string());

    let prompt = format!(
        "Extract durable facts, preferences, entities, or procedures as strict JSON: \
         {{\"items\": [{{\"title\": \"...\", \"content\": \"...\", \"kind\": \"fact|entity|procedure|episode|pointer\", \
         \"tags\": [\"...\"], \"entities\": [\"...\"], \"routes\": [\"...\"]}}]}}. \
         Return {{\"items\": []}} if nothing durable should be remembered.\n\
         Spatial Context: {ctx_summary}\n\
         User: {user_text}\n\
         Assistant: {}",
        assistant_text.unwrap_or("")
    );

    let mut req = client.post(url);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let resp = req
        .json(&ChatCompletionsReq {
            model,
            temperature: 0.1,
            messages: vec![
                ChatMessage {
                    role: "system",
                    content:
                        "You distill concise structured household memory notes as valid JSON only."
                            .to_string(),
                },
                ChatMessage {
                    role: "user",
                    content: prompt,
                },
            ],
        })
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("distill HTTP {}", resp.status()));
    }

    let parsed: ChatCompletionsResp = resp.json().await.map_err(|e| e.to_string())?;
    let raw = parsed
        .choices
        .into_iter()
        .next()
        .map(|c| c.message.content)
        .unwrap_or_default();
    let json_slice = extract_json_object(&raw).unwrap_or(&raw);
    let mut payload: LlmDistilledPayload =
        serde_json::from_str(json_slice).map_err(|e| e.to_string())?;

    for item in &mut payload.items {
        if item.scope.is_none() {
            item.scope = Some(scope.to_string());
        }
        if item.trust_tier.is_none() {
            item.trust_tier = Some(TrustTier::AgentDraft);
        }
    }
    Ok(payload.items)
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    (end >= start).then(|| &raw[start..=end])
}
