//! Configuration and vault path resolution (with NAS-to-local fallback) for `sentinel-memory-bank`.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use crate::types::{MemoryBankError, MemoryBankResult};

/// Default bind address for `sentinel-memoryd`.
pub const DEFAULT_BIND_ADDR: &str = "127.0.0.1:8787";

/// Default local daily sleep-cycle time (`HH:MM`, 24-hour local clock).
pub const DEFAULT_SLEEP_TIME: &str = "03:15";

/// Configuration for [`crate::MemoryBankEngine`] and the `sentinel-memoryd` daemon.
#[derive(Debug, Clone)]
pub struct MemoryBankConfig {
    /// Primary vault directory (`SENTINEL_MEMORY_BANK_DIR`).
    pub vault_dir: PathBuf,
    /// Fallback local vault directory when `vault_dir` is unavailable (`SENTINEL_MEMORY_FALLBACK_DIR`).
    pub fallback_vault_dir: Option<PathBuf>,
    /// Optional explicit SQLite index path (`SENTINEL_MEMORY_DB_PATH`). Defaults to `<resolved_vault>/.sentinel-memory/index.sqlite`.
    pub db_path: Option<PathBuf>,
    /// HTTP bind address (`SENTINEL_MEMORY_BIND`).
    pub bind_addr: SocketAddr,
    /// Optional Bearer authentication token (`SENTINEL_MEMORY_TOKEN`).
    pub auth_token: Option<String>,
    /// Optional OpenAI-compatible or Ollama embedding endpoint URL (`SENTINEL_MEMORY_EMBED_URL`).
    pub embed_url: Option<String>,
    /// Embedding model name (`SENTINEL_MEMORY_EMBED_MODEL`).
    pub embed_model: Option<String>,
    /// Embedding endpoint bearer API key (`SENTINEL_MEMORY_EMBED_API_KEY`).
    pub embed_api_key: Option<String>,
    /// Optional OpenAI-compatible LLM chat completions URL (`SENTINEL_MEMORY_LLM_URL`).
    pub llm_url: Option<String>,
    /// LLM model name (`SENTINEL_MEMORY_LLM_MODEL`).
    pub llm_model: Option<String>,
    /// LLM endpoint bearer API key (`SENTINEL_MEMORY_LLM_API_KEY`).
    pub llm_api_key: Option<String>,
    /// Local 24h `HH:MM` schedule for automatic nightly sleep cycle (`SENTINEL_MEMORY_SLEEP_TIME`).
    pub sleep_time: String,
    /// Maximum SQLite r2d2 pool size.
    pub max_pool_size: u32,
}

impl Default for MemoryBankConfig {
    fn default() -> Self {
        Self {
            vault_dir: default_local_vault_dir(),
            fallback_vault_dir: None,
            db_path: None,
            bind_addr: SocketAddr::from(([127, 0, 0, 1], 8787)),
            auth_token: None,
            embed_url: None,
            embed_model: None,
            embed_api_key: None,
            llm_url: None,
            llm_model: None,
            llm_api_key: None,
            sleep_time: DEFAULT_SLEEP_TIME.to_string(),
            max_pool_size: 6,
        }
    }
}

impl MemoryBankConfig {
    /// Creates a configuration rooted at an explicit vault directory.
    #[must_use]
    pub fn for_vault(vault_dir: impl Into<PathBuf>) -> Self {
        Self {
            vault_dir: vault_dir.into(),
            ..Self::default()
        }
    }

    /// Loads configuration from environment variables using standard `SENTINEL_MEMORY_*` names.
    pub fn from_env() -> MemoryBankResult<Self> {
        let bind_raw =
            env_non_empty("SENTINEL_MEMORY_BIND").unwrap_or_else(|| DEFAULT_BIND_ADDR.to_string());
        let bind_addr: SocketAddr = bind_raw.parse().map_err(|e| {
            MemoryBankError::InvalidInput(format!("invalid SENTINEL_MEMORY_BIND '{bind_raw}': {e}"))
        })?;

        let vault_dir = env_non_empty("SENTINEL_MEMORY_BANK_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(default_local_vault_dir);

        let fallback_vault_dir = env_non_empty("SENTINEL_MEMORY_FALLBACK_DIR").map(PathBuf::from);
        let db_path = env_non_empty("SENTINEL_MEMORY_DB_PATH").map(PathBuf::from);
        let auth_token = env_non_empty("SENTINEL_MEMORY_TOKEN");

        let embed_url = env_non_empty("SENTINEL_MEMORY_EMBED_URL");
        let embed_model = env_non_empty("SENTINEL_MEMORY_EMBED_MODEL");
        let embed_api_key = env_non_empty("SENTINEL_MEMORY_EMBED_API_KEY");

        let llm_url = env_non_empty("SENTINEL_MEMORY_LLM_URL");
        let llm_model = env_non_empty("SENTINEL_MEMORY_LLM_MODEL");
        let llm_api_key = env_non_empty("SENTINEL_MEMORY_LLM_API_KEY");

        let sleep_time = env_non_empty("SENTINEL_MEMORY_SLEEP_TIME")
            .unwrap_or_else(|| DEFAULT_SLEEP_TIME.to_string());
        validate_hh_mm(&sleep_time)?;

        Ok(Self {
            vault_dir,
            fallback_vault_dir,
            db_path,
            bind_addr,
            auth_token,
            embed_url,
            embed_model,
            embed_api_key,
            llm_url,
            llm_model,
            llm_api_key,
            sleep_time,
            max_pool_size: 6,
        })
    }
}

/// Validates a `HH:MM` 24-hour clock schedule string.
pub fn validate_hh_mm(value: &str) -> MemoryBankResult<(u32, u32)> {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if parts.len() != 2 {
        return Err(MemoryBankError::InvalidInput(format!(
            "sleep time '{value}' must be HH:MM"
        )));
    }
    let hour: u32 = parts[0]
        .parse()
        .map_err(|_| MemoryBankError::InvalidInput(format!("invalid hour in '{value}'")))?;
    let minute: u32 = parts[1]
        .parse()
        .map_err(|_| MemoryBankError::InvalidInput(format!("invalid minute in '{value}'")))?;
    if hour > 23 || minute > 59 {
        return Err(MemoryBankError::InvalidInput(format!(
            "sleep time '{value}' out of 24-hour range"
        )));
    }
    Ok((hour, minute))
}

/// Default local vault directory (`$XDG_DATA_HOME/sentinel-memory-bank` or `./data/memory-bank`).
#[must_use]
pub fn default_local_vault_dir() -> PathBuf {
    if let Some(xdg) = env_non_empty("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("sentinel-memory-bank");
    }
    if let Some(home) = env_non_empty("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("sentinel-memory-bank");
    }
    PathBuf::from("./data/memory-bank")
}

/// Result of resolving the active vault directory (primary vs local fallback).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedVaultPath {
    /// Active writable vault directory.
    pub vault_dir: PathBuf,
    /// True when the primary vault directory was unavailable and a fallback path was selected.
    pub fallback_active: bool,
}

/// Resolves and ensures a writable vault directory, falling back to `fallback_dir` or the local default
/// if `primary_dir` is on an unavailable/unwritable mountpoint.
pub fn resolve_vault_dir(
    primary_dir: &Path,
    fallback_dir: Option<&Path>,
) -> MemoryBankResult<ResolvedVaultPath> {
    if ensure_writable_dir(primary_dir).is_ok() {
        return Ok(ResolvedVaultPath {
            vault_dir: primary_dir.to_path_buf(),
            fallback_active: false,
        });
    }

    let chosen_fallback = fallback_dir
        .map(Path::to_path_buf)
        .unwrap_or_else(default_local_vault_dir);

    if chosen_fallback != primary_dir && ensure_writable_dir(&chosen_fallback).is_ok() {
        tracing::warn!(
            primary = %primary_dir.display(),
            fallback = %chosen_fallback.display(),
            fallback_active = true,
            "primary memory bank vault directory unavailable; using local fallback"
        );
        return Ok(ResolvedVaultPath {
            vault_dir: chosen_fallback,
            fallback_active: true,
        });
    }

    Err(MemoryBankError::InvalidPath(format!(
        "unable to create or write to memory bank vault '{}' or fallback '{}'",
        primary_dir.display(),
        chosen_fallback.display()
    )))
}

fn ensure_writable_dir(dir: &Path) -> MemoryBankResult<()> {
    // Reject obvious missing mountpoints when parent directory doesn't exist and cannot be created,
    // or on read-only/unmounted NAS roots (e.g., /mnt/nas/... when /mnt/nas is empty/unmounted).
    if dir.as_os_str().is_empty() {
        return Err(MemoryBankError::InvalidPath("empty vault path".to_string()));
    }
    std::fs::create_dir_all(dir)?;
    let probe_path = dir.join(format!(".write-probe-{}", uuid::Uuid::new_v4()));
    std::fs::write(&probe_path, b"probe")?;
    let _ = std::fs::remove_file(&probe_path);
    Ok(())
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
