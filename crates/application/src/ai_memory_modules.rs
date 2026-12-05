//! Sentinel Memory Modules ("Brain Cartridges"):
//! Composable, toggleable, token-budgeted knowledge & live-context modules
//! supporting always-on, topic auto-load, schedule windows, manual pinning,
//! `@slug` mentions, Markdown file/folder vault sync, and portable `.md` import/export.

use std::collections::HashSet;
use std::path::Path;

use chrono::{Local, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use sentinel_core::{ActorContext, DomainError, DomainResult};
use sentinel_storage::{AiMemoryModuleRecord, UpsertAiMemoryModule};

use crate::service::AppService;

const DEFAULT_TOKEN_BUDGET: i32 = 2400;
const MAX_MARKDOWN_VAULT_BYTES: usize = 24 * 1024;
const MAX_MARKDOWN_VAULT_FILES: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedModuleBadge {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub icon: String,
    /// e.g. `"always"`, `"pinned"`, `"@mention"`, `"topic: camera"`, `"schedule: 21:00-06:00"`
    pub reason: String,
    pub token_estimate: i32,
}

#[derive(Debug, Clone)]
pub struct ResolvedMemoryModules {
    pub loaded: Vec<LoadedModuleBadge>,
    pub prompt_block: String,
    pub total_tokens: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveMemoryModuleRequest {
    pub id: Option<String>,
    pub slug: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default = "default_activation")]
    pub activation_mode: String,
    #[serde(default)]
    pub trigger_keywords: Vec<String>,
    pub schedule_window: Option<String>,
    pub source_path: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_priority")]
    pub priority: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ImportMarkdownModuleRequest {
    pub markdown: String,
    pub filename: Option<String>,
}

fn default_icon() -> String {
    "brain".to_string()
}
fn default_kind() -> String {
    "custom".to_string()
}
fn default_activation() -> String {
    "auto".to_string()
}
fn default_true() -> bool {
    true
}
fn default_priority() -> i32 {
    50
}

pub fn slugify_module(input: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in input.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("module-{}", Utc::now().timestamp() % 100_000)
    } else {
        trimmed.chars().take(40).collect()
    }
}

fn normalize_kind(kind: &str) -> String {
    match kind.trim().to_ascii_lowercase().as_str() {
        "builtin_live" | "live" => "builtin_live".to_string(),
        "markdown_file" | "markdown" | "vault" => "markdown_file".to_string(),
        _ => "custom".to_string(),
    }
}

fn normalize_activation_mode(mode: &str) -> String {
    match mode.trim().to_ascii_lowercase().as_str() {
        "always" => "always".to_string(),
        "schedule" | "time" => "schedule".to_string(),
        "manual" => "manual".to_string(),
        _ => "auto".to_string(),
    }
}

/// Checks if `now_minutes` (0..1440) is inside `"HH:MM-HH:MM"`, supporting midnight wrap like `"21:00-06:00"`.
pub fn is_in_schedule_window(window: &str, now_minutes: u32) -> bool {
    let parts: Vec<&str> = window.split('-').map(str::trim).collect();
    if parts.len() != 2 {
        return false;
    }
    let parse_hhmm = |s: &str| -> Option<u32> {
        let mut it = s.split(':');
        let h: u32 = it.next()?.trim().parse().ok()?;
        let m: u32 = it.next()?.trim().parse().ok()?;
        if h > 23 || m > 59 {
            return None;
        }
        Some(h * 60 + m)
    };
    let (Some(start), Some(end)) = (parse_hhmm(parts[0]), parse_hhmm(parts[1])) else {
        return false;
    };
    if start == end {
        return true;
    }
    if start < end {
        now_minutes >= start && now_minutes < end
    } else {
        // Overnight wrap (e.g. 21:00-06:00)
        now_minutes >= start || now_minutes < end
    }
}

/// Extracts `@module-slug` mentions from a chat prompt.
pub fn extract_at_mentions(text: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    for tok in text.split_whitespace() {
        if let Some(rest) = tok.strip_prefix('@') {
            let slug: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect::<String>()
                .to_ascii_lowercase();
            if slug.len() >= 2 {
                set.insert(slug);
            }
        }
    }
    set
}

/// Renders a Memory Module into portable Markdown with YAML frontmatter.
pub fn export_memory_module_markdown(m: &AiMemoryModuleRecord) -> String {
    let mut out = String::new();
    out.push_str("---\n");
    out.push_str(&format!("slug: {}\n", m.slug));
    out.push_str(&format!("name: {}\n", m.name.replace('\n', " ")));
    if !m.description.trim().is_empty() {
        out.push_str(&format!(
            "description: {}\n",
            m.description.replace('\n', " ")
        ));
    }
    out.push_str(&format!("icon: {}\n", m.icon));
    out.push_str(&format!("kind: {}\n", m.kind));
    out.push_str(&format!("activation_mode: {}\n", m.activation_mode));
    if !m.trigger_keywords.is_empty() {
        out.push_str(&format!(
            "trigger_keywords: {}\n",
            m.trigger_keywords.join(", ")
        ));
    }
    if let Some(ref win) = m.schedule_window {
        out.push_str(&format!("schedule_window: {win}\n"));
    }
    if let Some(ref src) = m.source_path {
        out.push_str(&format!("source_path: {src}\n"));
    }
    out.push_str(&format!("priority: {}\n", m.priority));
    out.push_str("---\n\n");
    out.push_str(m.content.trim());
    out.push('\n');
    out
}

/// Parses a Markdown file (optionally with `---` YAML frontmatter) into a `SaveMemoryModuleRequest`.
pub fn parse_markdown_module(markdown: &str, filename: Option<&str>) -> SaveMemoryModuleRequest {
    let trimmed = markdown.trim();
    let mut slug: Option<String> = None;
    let mut name: Option<String> = None;
    let mut description = String::new();
    let mut icon = "file-text".to_string();
    let mut kind = "custom".to_string();
    let mut activation_mode = "auto".to_string();
    let mut trigger_keywords: Vec<String> = Vec::new();
    let mut schedule_window: Option<String> = None;
    let mut source_path: Option<String> = None;
    let mut priority = 55;
    let body: String;

    if let Some(rest) = trimmed.strip_prefix("---")
        && let Some(end_idx) = rest.find("\n---")
    {
        let fm = &rest[..end_idx];
        body = rest[end_idx + 4..].trim().to_string();
        for line in fm.lines() {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                if val.is_empty() {
                    continue;
                }
                match key.as_str() {
                    "slug" => slug = Some(slugify_module(&val)),
                    "name" | "title" => name = Some(val),
                    "description" => description = val,
                    "icon" => icon = val,
                    "kind" => kind = normalize_kind(&val),
                    "activation_mode" | "activation" | "mode" => {
                        activation_mode = normalize_activation_mode(&val)
                    }
                    "trigger_keywords" | "keywords" | "triggers" => {
                        trigger_keywords = val
                            .trim_matches(|c| c == '[' || c == ']')
                            .split(',')
                            .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                    "schedule_window" | "schedule" => schedule_window = Some(val),
                    "source_path" => source_path = Some(val),
                    "priority" => {
                        if let Ok(p) = val.parse::<i32>() {
                            priority = p.clamp(0, 100);
                        }
                    }
                    _ => {}
                }
            }
        }
    } else {
        body = trimmed.to_string();
    }

    // Infer title from first `# Heading` or filename if frontmatter didn't specify one
    let inferred_name = name
        .or_else(|| {
            body.lines()
                .find_map(|l| l.trim().strip_prefix("# ").map(str::trim))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| {
            filename.map(|f| {
                Path::new(f)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Imported Module")
                    .replace(['-', '_'], " ")
            })
        })
        .unwrap_or_else(|| "Imported Memory Module".to_string());

    let final_slug = slug.unwrap_or_else(|| slugify_module(&inferred_name));

    SaveMemoryModuleRequest {
        id: None,
        slug: Some(final_slug),
        name: inferred_name,
        description,
        icon,
        kind,
        activation_mode,
        trigger_keywords,
        schedule_window,
        source_path,
        content: body,
        enabled: true,
        priority,
    }
}

/// Safely loads a local `.md`/`.txt` file or directory of `.md` files (capped at 24KB / 20 files).
fn read_markdown_vault_path(path_str: &str) -> Result<String, String> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return Err("source_path is empty".into());
    }
    let path = Path::new(trimmed);
    if !path.exists() {
        return Err(format!("Path does not exist: {trimmed}"));
    }
    if path.is_file() {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("Failed reading file: {e}"))?;
        let clipped: String = raw.chars().take(MAX_MARKDOWN_VAULT_BYTES).collect();
        return Ok(clipped.trim().to_string());
    }
    if path.is_dir() {
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(path)
            .map_err(|e| format!("Failed reading directory: {e}"))?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .starts_with('.')
                    && matches!(
                        p.extension()
                            .and_then(|e| e.to_str())
                            .map(|s| s.to_ascii_lowercase())
                            .as_deref(),
                        Some("md" | "markdown" | "txt")
                    )
            })
            .collect();
        files.sort();
        if files.is_empty() {
            return Ok("_(No .md or .txt files found in directory yet)_".to_string());
        }
        let mut combined = String::new();
        for f in files.into_iter().take(MAX_MARKDOWN_VAULT_FILES) {
            if combined.len() >= MAX_MARKDOWN_VAULT_BYTES {
                break;
            }
            if let Ok(raw) = std::fs::read_to_string(&f) {
                let title = f.file_stem().and_then(|s| s.to_str()).unwrap_or("note");
                let remaining = MAX_MARKDOWN_VAULT_BYTES.saturating_sub(combined.len());
                let snippet: String = raw.trim().chars().take(remaining.min(4096)).collect();
                if !snippet.is_empty() {
                    combined.push_str(&format!("### {title}\n{snippet}\n\n"));
                }
            }
        }
        return Ok(combined.trim().to_string());
    }
    Err(format!("Unsupported path type: {trimmed}"))
}

impl AppService {
    /// Ensures the 5 starter Brain Cartridges exist in SQLite (idempotent, never overwrites user edits).
    pub async fn ensure_default_memory_modules(&self) -> DomainResult<Vec<AiMemoryModuleRecord>> {
        let existing = self
            .store()
            .list_ai_memory_modules()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if !existing.is_empty() {
            return Ok(existing);
        }

        let defaults = vec![
            UpsertAiMemoryModule {
                id: None,
                slug: "core-household".into(),
                name: "Core Shorthands & Habits".into(),
                description: "Always-on household aliases, learned room preferences, and exterior light guardrails.".into(),
                icon: "sparkles".into(),
                kind: "builtin_live".into(),
                activation_mode: "always".into(),
                trigger_keywords: vec![],
                schedule_window: None,
                source_path: None,
                content: "- Respect explicit room shorthands and learned lighting habits.\n- Never toggle Porch, Driveway, or exterior lights unless explicitly named.".into(),
                enabled: true,
                priority: 100,
                last_synced_at: None,
            },
            UpsertAiMemoryModule {
                id: None,
                slug: "house-binder".into(),
                name: "House Registry & Manuals".into(),
                description: "Live digest of your home equipment, breaker panels, maintenance schedule, and indexed PDF manuals.".into(),
                icon: "home".into(),
                kind: "builtin_live".into(),
                activation_mode: "auto".into(),
                trigger_keywords: vec![
                    "filter", "hvac", "furnace", "breaker", "panel", "water", "septic",
                    "manual", "repair", "maintenance", "warranty", "shutoff", "heater",
                    "plumbing", "electrical",
                ]
                .into_iter()
                .map(str::to_string)
                .collect(),
                schedule_window: None,
                source_path: None,
                content: "- Tap Sync to compile a live digest of your House Operations Registry & manuals.".into(),
                enabled: true,
                priority: 85,
                last_synced_at: None,
            },
            UpsertAiMemoryModule {
                id: None,
                slug: "security-analyst".into(),
                name: "Security, Cameras & Deliveries".into(),
                description: "Context for camera triage, family vehicles, trusted visitors, and delivery routines.".into(),
                icon: "shield".into(),
                kind: "custom".into(),
                activation_mode: "auto".into(),
                trigger_keywords: vec![
                    "camera", "door", "doorbell", "motion", "package", "delivery",
                    "car", "vehicle", "person", "driveway", "alert", "porch", "ring",
                ]
                .into_iter()
                .map(str::to_string)
                .collect(),
                schedule_window: None,
                source_path: None,
                content: "- When asked about recent camera activity, surface real Protect clips and thumbnails immediately.\n- Add your family cars, expected delivery windows, or visitor notes here so Sentinel recognizes them.".into(),
                enabled: true,
                priority: 80,
                last_synced_at: None,
            },
            UpsertAiMemoryModule {
                id: None,
                slug: "night-routine".into(),
                name: "Night Routine & Sleep Hygiene".into(),
                description: "Automatically loads overnight (9 PM–6 AM) for warm dim lighting and quiet-hour awareness.".into(),
                icon: "moon".into(),
                kind: "custom".into(),
                activation_mode: "schedule".into(),
                trigger_keywords: vec!["bedtime", "sleep", "night", "goodnight"]
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
                schedule_window: Some("21:00-06:00".into()),
                source_path: None,
                content: "- After 9 PM, prefer dim warm color temperatures (2200K–2700K) when turning on interior lights.\n- Keep porch and exterior security lights undisturbed unless explicitly asked.\n- Keep replies crisp and low-friction during late-night hours.".into(),
                enabled: true,
                priority: 75,
                last_synced_at: None,
            },
            UpsertAiMemoryModule {
                id: None,
                slug: "energy-homelab".into(),
                name: "Energy, Rack PoE & Homelab".into(),
                description: "Live baseline of rack PoE wattage, utility kWh rate, and monthly power projections.".into(),
                icon: "zap".into(),
                kind: "builtin_live".into(),
                activation_mode: "auto".into(),
                trigger_keywords: vec![
                    "energy", "power", "bill", "cost", "watts", "poe", "kwh",
                    "switch", "unifi", "network", "rack", "ups",
                ]
                .into_iter()
                .map(str::to_string)
                .collect(),
                schedule_window: None,
                source_path: None,
                content: "- Live rack PoE & utility rate baseline (auto-synced from Sentinel telemetry).".into(),
                enabled: true,
                priority: 70,
                last_synced_at: None,
            },
        ];

        for item in defaults {
            let _ = self.store().upsert_ai_memory_module(item).await;
        }

        // Sync live built-ins right on first seed
        let _ = self.sync_all_live_memory_modules(None).await;

        self.store()
            .list_ai_memory_modules()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn list_ai_memory_modules(&self) -> DomainResult<Vec<AiMemoryModuleRecord>> {
        self.ensure_default_memory_modules().await
    }

    pub async fn save_ai_memory_module(
        &self,
        actor: &ActorContext,
        req: SaveMemoryModuleRequest,
    ) -> DomainResult<AiMemoryModuleRecord> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            return Err(DomainError::Validation("Module name is required".into()));
        }
        let slug = req
            .slug
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(slugify_module)
            .unwrap_or_else(|| slugify_module(&name));
        let kind = normalize_kind(&req.kind);
        let activation_mode = normalize_activation_mode(&req.activation_mode);
        let mut content = req.content;
        let mut synced_at = None;

        // If markdown_file with a source_path, load immediately so user sees live content & token count
        if kind == "markdown_file"
            && let Some(ref sp) = req.source_path
            && !sp.trim().is_empty()
        {
            match read_markdown_vault_path(sp) {
                Ok(loaded) => {
                    content = loaded;
                    synced_at = Some(Utc::now());
                }
                Err(e) => return Err(DomainError::Validation(e)),
            }
        }

        let saved = self
            .store()
            .upsert_ai_memory_module(UpsertAiMemoryModule {
                id: req.id,
                slug,
                name,
                description: req.description.trim().to_string(),
                icon: if req.icon.trim().is_empty() {
                    "brain".into()
                } else {
                    req.icon.trim().to_string()
                },
                kind: kind.clone(),
                activation_mode,
                trigger_keywords: req.trigger_keywords,
                schedule_window: req.schedule_window.filter(|s| !s.trim().is_empty()),
                source_path: req.source_path.filter(|s| !s.trim().is_empty()),
                content,
                enabled: req.enabled,
                priority: req.priority,
                last_synced_at: synced_at,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if kind == "builtin_live"
            && let Ok(refreshed) = self.sync_memory_module(Some(actor), &saved.id).await
        {
            return Ok(refreshed);
        }
        Ok(saved)
    }

    pub async fn toggle_ai_memory_module(
        &self,
        id: &str,
        enabled: bool,
    ) -> DomainResult<AiMemoryModuleRecord> {
        self.store()
            .set_ai_memory_module_enabled(id.to_string(), enabled)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound(format!("memory module {id}")))
    }

    pub async fn delete_ai_memory_module(&self, id: &str) -> DomainResult<bool> {
        self.store()
            .delete_ai_memory_module(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn import_ai_memory_module_markdown(
        &self,
        actor: &ActorContext,
        req: ImportMarkdownModuleRequest,
    ) -> DomainResult<AiMemoryModuleRecord> {
        if req.markdown.trim().is_empty() {
            return Err(DomainError::Validation(
                "Markdown content cannot be empty".into(),
            ));
        }
        let parsed = parse_markdown_module(&req.markdown, req.filename.as_deref());
        self.save_ai_memory_module(actor, parsed).await
    }

    pub async fn export_ai_memory_module_markdown(
        &self,
        id_or_slug: &str,
    ) -> DomainResult<(String, String)> {
        let m = self
            .store()
            .get_ai_memory_module(id_or_slug.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound(format!("memory module {id_or_slug}")))?;
        Ok((format!("{}.md", m.slug), export_memory_module_markdown(&m)))
    }

    /// Re-synthesizes a `builtin_live` or `markdown_file` module from real Sentinel data or disk.
    pub async fn sync_memory_module(
        &self,
        actor: Option<&ActorContext>,
        id_or_slug: &str,
    ) -> DomainResult<AiMemoryModuleRecord> {
        let module = self
            .store()
            .get_ai_memory_module(id_or_slug.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound(format!("memory module {id_or_slug}")))?;

        let new_content = match module.kind.as_str() {
            "markdown_file" => {
                let Some(ref path) = module.source_path else {
                    return Err(DomainError::Validation(
                        "Markdown module has no source_path configured".into(),
                    ));
                };
                read_markdown_vault_path(path).map_err(DomainError::Validation)?
            }
            "builtin_live" => match module.slug.as_str() {
                "core-household" => self.synthesize_core_household_module(actor).await,
                "house-binder" => self.synthesize_house_binder_module().await,
                "energy-homelab" => self.synthesize_energy_homelab_module().await,
                _ => module.content.clone(),
            },
            _ => return Ok(module),
        };

        self.store()
            .update_ai_memory_module_content(module.id, new_content, Utc::now())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound(format!("memory module {id_or_slug}")))
    }

    pub async fn sync_all_live_memory_modules(
        &self,
        actor: Option<&ActorContext>,
    ) -> DomainResult<Vec<AiMemoryModuleRecord>> {
        let modules = self
            .store()
            .list_ai_memory_modules()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        for m in &modules {
            if matches!(m.kind.as_str(), "builtin_live" | "markdown_file") && m.enabled {
                let _ = self.sync_memory_module(actor, &m.id).await;
            }
        }
        self.store()
            .list_ai_memory_modules()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    async fn synthesize_core_household_module(&self, actor: Option<&ActorContext>) -> String {
        if let Some(act) = actor {
            let _ = self.learn_household_habits(act).await;
        }
        let memories = self
            .store()
            .list_ai_memories(actor.map(|a| a.actor_id), 40)
            .await
            .unwrap_or_default();
        if memories.is_empty() {
            return "- No explicit shorthands or learned habits recorded yet.\n- Never toggle Porch, Driveway, or exterior lights unless explicitly requested.".into();
        }
        let mut lines = Vec::new();
        for m in memories.iter().take(20) {
            let tag = if m.source == "explicit" {
                "Rule"
            } else {
                "Habit"
            };
            lines.push(format!("- [{tag}] {}: {}", m.memory_key, m.content));
        }
        lines.join("\n")
    }

    async fn synthesize_house_binder_module(&self) -> String {
        let assets = self
            .store()
            .list_house_assets(None)
            .await
            .unwrap_or_default();
        let tasks = self
            .store()
            .list_house_maintenance_tasks(None)
            .await
            .unwrap_or_default();
        let docs = self
            .store()
            .list_house_documents()
            .await
            .unwrap_or_default();
        let circuits = self
            .store()
            .list_house_circuits(None)
            .await
            .unwrap_or_default();

        let mut lines = Vec::new();
        if !assets.is_empty() {
            lines.push(format!(
                "### Registered Equipment ({} assets)",
                assets.len()
            ));
            for a in assets.iter().take(12) {
                let make_model = [a.manufacturer.as_deref(), a.model.as_deref()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" ");
                if make_model.is_empty() {
                    lines.push(format!("- {}", a.name));
                } else {
                    lines.push(format!("- {} ({})", a.name, make_model));
                }
            }
        }
        if !tasks.is_empty() {
            lines.push("### Maintenance Schedule".into());
            for t in tasks.iter().take(8) {
                let due = t
                    .next_due_at
                    .map(|d| d.format("%Y-%m-%d").to_string())
                    .unwrap_or_else(|| "unscheduled".into());
                lines.push(format!("- {} [{}] (due: {})", t.title, t.status, due));
            }
        }
        if !circuits.is_empty() {
            lines.push(format!(
                "### Electrical Panel ({} circuits mapped — use search_house_registry for full breaker details)",
                circuits.len()
            ));
        }
        if !docs.is_empty() {
            let titles: Vec<String> = docs.iter().take(8).map(|d| d.title.clone()).collect();
            lines.push(format!(
                "### Indexed Manuals ({} PDFs): {}",
                docs.len(),
                titles.join("; ")
            ));
        }
        if lines.is_empty() {
            "- House Operations Registry has no equipment logged yet.".into()
        } else {
            lines.join("\n")
        }
    }

    async fn synthesize_energy_homelab_module(&self) -> String {
        let settings = self
            .store()
            .get_preference("energy.settings_v1")
            .await
            .ok()
            .flatten()
            .unwrap_or_else(|| serde_json::json!({ "rate_per_kwh": 0.16, "currency": "$" }));
        let rate = settings
            .get("rate_per_kwh")
            .and_then(Value::as_f64)
            .unwrap_or(0.16);
        let currency = settings
            .get("currency")
            .and_then(Value::as_str)
            .unwrap_or("$");
        let resources = self.store().list_resources().await.unwrap_or_default();
        let mut poe = 0.0;
        let mut plugs = 0.0;
        let mut switch_lines = Vec::new();
        for r in &resources {
            if let Some(w) = r
                .state
                .get("poe_watts")
                .or_else(|| r.state.get("total_poe_watts"))
                .and_then(Value::as_f64)
            {
                poe += w;
                switch_lines.push(format!("{} ({w:.1}W PoE)", r.name));
            } else if let Some(w) = r
                .state
                .get("power_watts")
                .or_else(|| r.state.get("current_power_w"))
                .and_then(Value::as_f64)
            {
                plugs += w;
            }
        }
        let total_w = poe + plugs;
        let est_kwh = (total_w * 24.0 * 30.0) / 1000.0;
        let est_cost = est_kwh * rate;
        let mut lines = vec![
            format!("- Utility rate: {currency}{rate:.3}/kWh"),
            format!(
                "- Live baseline: {total_w:.1}W (Rack PoE: {poe:.1}W, Smart Plugs: {plugs:.1}W)"
            ),
            format!(
                "- Projected continuous load: ~{est_kwh:.0} kWh/mo (~{currency}{est_cost:.2}/mo)"
            ),
        ];
        if !switch_lines.is_empty() {
            lines.push(format!("- PoE devices: {}", switch_lines.join(", ")));
        }
        lines.join("\n")
    }

    /// Evaluates enabled modules against the user's message, local time, and pinned cartridges,
    /// enforcing a clean token budget so prompts stay fast even on small local models.
    pub async fn resolve_active_memory_modules(
        &self,
        actor: &ActorContext,
        user_text: &str,
        pinned_slugs: &[String],
    ) -> ResolvedMemoryModules {
        let mut modules = match self.ensure_default_memory_modules().await {
            Ok(m) => m,
            Err(_) => {
                return ResolvedMemoryModules {
                    loaded: Vec::new(),
                    prompt_block: String::new(),
                    total_tokens: 0,
                };
            }
        };

        // Lightly refresh stale builtin_live modules (>30m old) without blocking slow disk ops
        let stale_cutoff = Utc::now() - chrono::Duration::minutes(30);
        for m in &mut modules {
            if m.enabled
                && m.kind == "builtin_live"
                && m.last_synced_at.is_none_or(|t| t < stale_cutoff)
                && let Ok(updated) = self.sync_memory_module(Some(actor), &m.id).await
            {
                *m = updated;
            }
        }

        let lower = user_text.to_ascii_lowercase();
        let at_mentions = extract_at_mentions(user_text);
        let pinned_set: HashSet<String> = pinned_slugs
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let local_now = Local::now();
        let now_minutes = local_now.hour() * 60 + local_now.minute();

        let mut loaded = Vec::new();
        let mut sections = Vec::new();
        let mut used_tokens = 0_i32;

        for m in modules {
            if !m.enabled || m.content.trim().is_empty() {
                continue;
            }
            let slug_l = m.slug.to_ascii_lowercase();
            let reason = if at_mentions.contains(&slug_l) {
                Some(format!("@{}", m.slug))
            } else if pinned_set.contains(&slug_l) {
                Some("pinned".to_string())
            } else {
                match m.activation_mode.as_str() {
                    "always" => Some("always".to_string()),
                    "schedule" => {
                        if let Some(ref win) = m.schedule_window
                            && is_in_schedule_window(win, now_minutes)
                        {
                            Some(format!("schedule: {win}"))
                        } else {
                            m.trigger_keywords
                                .iter()
                                .find(|k| !k.is_empty() && lower.contains(k.as_str()))
                                .map(|kw| format!("topic: {kw}"))
                        }
                    }
                    "auto" => m
                        .trigger_keywords
                        .iter()
                        .find(|k| !k.is_empty() && lower.contains(k.as_str()))
                        .map(|kw| format!("topic: {kw}")),
                    _ => None, // "manual" only loads when pinned or @mentioned
                }
            };

            let Some(reason) = reason else {
                continue;
            };

            let cost = m.token_estimate.max(1);
            // Always allow priority >= 90 or pinned/@mention; enforce budget on lower-priority auto modules
            let forced = m.priority >= 90 || reason == "pinned" || reason.starts_with('@');
            if !forced && used_tokens + cost > DEFAULT_TOKEN_BUDGET {
                continue;
            }
            used_tokens += cost;
            sections.push(format!(
                "### Module: {} [{} · {}]\n{}",
                m.name,
                m.slug,
                reason,
                m.content.trim()
            ));
            loaded.push(LoadedModuleBadge {
                id: m.id,
                slug: m.slug,
                name: m.name,
                icon: m.icon,
                reason,
                token_estimate: cost,
            });
        }

        let prompt_block = if sections.is_empty() {
            String::new()
        } else {
            format!(
                "\n\n## Active Memory Modules ({} loaded, ~{} tokens)\n{}",
                loaded.len(),
                used_tokens,
                sections.join("\n\n")
            )
        };

        ResolvedMemoryModules {
            loaded,
            prompt_block,
            total_tokens: used_tokens,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_window_handles_daytime_and_overnight_wrap() {
        assert!(is_in_schedule_window("09:00-17:00", 12 * 60));
        assert!(!is_in_schedule_window("09:00-17:00", 20 * 60));
        // Overnight wrap: 21:00 to 06:00
        assert!(is_in_schedule_window("21:00-06:00", 23 * 60 + 30));
        assert!(is_in_schedule_window("21:00-06:00", 2 * 60));
        assert!(!is_in_schedule_window("21:00-06:00", 14 * 60));
    }

    #[test]
    fn markdown_frontmatter_roundtrip_preserves_fields() {
        let md = r#"---
slug: pet-care
name: Pet & Sitter Care
description: Feeding and walk notes
icon: heart
activation_mode: auto
trigger_keywords: dog, walk, food, sitter
priority: 65
---

- Feed Max 1 cup at 7 AM and 6 PM.
- Extra leash hangs by the mudroom door.
"#;
        let parsed = parse_markdown_module(md, Some("pet-care.md"));
        assert_eq!(parsed.slug.as_deref(), Some("pet-care"));
        assert_eq!(parsed.name, "Pet & Sitter Care");
        assert_eq!(parsed.activation_mode, "auto");
        assert_eq!(
            parsed.trigger_keywords,
            vec!["dog", "walk", "food", "sitter"]
        );
        assert_eq!(parsed.priority, 65);
        assert!(parsed.content.contains("Feed Max"));
    }

    #[test]
    fn at_mention_extractor_finds_module_slugs() {
        let mentions = extract_at_mentions("Hey @house-binder what filter does @HVAC-1 use?");
        assert!(mentions.contains("house-binder"));
        assert!(mentions.contains("hvac-1"));
    }
}
