//! Off-box NAS backup engine supporting Synology DSM FileStation API (zero extra
//! DSM packages required), WebDAV, and locally mounted SMB/NFS paths.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use sentinel_core::{ActorContext, CorrelationId, DomainError, DomainResult, PermissionScope};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use crate::service::AppService;

const NAS_BACKUP_PREF_KEY: &str = "nas_backup_target";

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NasBackupMode {
    #[default]
    SynologyDsm,
    Webdav,
    LocalMount,
}

/// Internal stored representation (password is ChaCha20-Poly1305 encrypted at rest).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct StoredNasBackupConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub mode: NasBackupMode,
    #[serde(default)]
    pub host_url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub encrypted_password: Option<String>,
    #[serde(default = "default_folder_path")]
    pub folder_path: String,
    #[serde(default)]
    pub manuals_folder_path: Option<String>,
    #[serde(default)]
    pub twin_library_folder_path: Option<String>,
    #[serde(default = "default_true")]
    pub accept_invalid_certs: bool,
    #[serde(default = "default_true")]
    pub auto_daily: bool,
    #[serde(default = "default_keep_backups")]
    pub keep_backups: usize,
    #[serde(default)]
    pub last_backup_at: Option<String>,
    #[serde(default)]
    pub last_backup_filename: Option<String>,
    #[serde(default)]
    pub last_backup_bytes: Option<u64>,
    #[serde(default)]
    pub last_status: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub last_manuals_sync_at: Option<String>,
    #[serde(default)]
    pub last_manuals_sync_summary: Option<String>,
    #[serde(default)]
    pub last_twin_library_sync_at: Option<String>,
    #[serde(default)]
    pub last_twin_library_sync_summary: Option<String>,
}

fn default_folder_path() -> String {
    "/backups/sentinel".into()
}

fn default_true() -> bool {
    true
}

fn default_keep_backups() -> usize {
    14
}

/// Public API view (never exposes plaintext password).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NasBackupConfigView {
    pub configured: bool,
    pub enabled: bool,
    pub mode: NasBackupMode,
    pub host_url: String,
    pub username: String,
    pub has_password: bool,
    pub folder_path: String,
    pub manuals_folder_path: Option<String>,
    pub twin_library_folder_path: Option<String>,
    pub accept_invalid_certs: bool,
    pub auto_daily: bool,
    pub keep_backups: usize,
    pub last_backup_at: Option<String>,
    pub last_backup_filename: Option<String>,
    pub last_backup_bytes: Option<u64>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub last_manuals_sync_at: Option<String>,
    pub last_manuals_sync_summary: Option<String>,
    pub last_twin_library_sync_at: Option<String>,
    pub last_twin_library_sync_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SaveNasBackupRequest {
    pub enabled: bool,
    pub mode: NasBackupMode,
    pub host_url: String,
    #[serde(default)]
    pub username: String,
    /// Omit or leave empty to keep the previously saved encrypted password.
    #[serde(default)]
    pub password: Option<String>,
    pub folder_path: String,
    #[serde(default)]
    pub manuals_folder_path: Option<String>,
    #[serde(default = "default_true")]
    pub accept_invalid_certs: bool,
    #[serde(default = "default_true")]
    pub auto_daily: bool,
    #[serde(default = "default_keep_backups")]
    pub keep_backups: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NasBackupTestResult {
    pub ok: bool,
    pub message: String,
    #[serde(default)]
    pub shares: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NasBackupRunResult {
    pub ok: bool,
    pub filename: String,
    pub destination: String,
    pub size_bytes: u64,
    pub completed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NasManualsSyncResult {
    pub ok: bool,
    pub folder_path: String,
    pub imported_from_nas: usize,
    pub uploaded_to_nas: usize,
    pub skipped_existing: usize,
    pub total_remote_pdfs: usize,
    pub completed_at: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NasTwinLibrarySyncResult {
    pub ok: bool,
    pub folder_path: String,
    pub imported_from_nas: usize,
    pub uploaded_to_nas: usize,
    pub skipped_existing: usize,
    pub total_remote_glbs: usize,
    pub completed_at: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NasTwinLibraryStatus {
    pub nas_configured: bool,
    pub folder_path: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_sync_summary: Option<String>,
}

impl StoredNasBackupConfig {
    fn into_view(self, configured: bool) -> NasBackupConfigView {
        NasBackupConfigView {
            configured,
            enabled: self.enabled,
            mode: self.mode,
            host_url: self.host_url,
            username: self.username,
            has_password: self
                .encrypted_password
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            folder_path: self.folder_path,
            manuals_folder_path: self.manuals_folder_path,
            twin_library_folder_path: self.twin_library_folder_path,
            accept_invalid_certs: self.accept_invalid_certs,
            auto_daily: self.auto_daily,
            keep_backups: self.keep_backups.clamp(1, 90),
            last_backup_at: self.last_backup_at,
            last_backup_filename: self.last_backup_filename,
            last_backup_bytes: self.last_backup_bytes,
            last_status: self.last_status,
            last_error: self.last_error,
            last_manuals_sync_at: self.last_manuals_sync_at,
            last_manuals_sync_summary: self.last_manuals_sync_summary,
            last_twin_library_sync_at: self.last_twin_library_sync_at,
            last_twin_library_sync_summary: self.last_twin_library_sync_summary,
        }
    }
}

fn normalize_folder_path(raw: &str, mode: &NasBackupMode) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return default_folder_path();
    }
    match mode {
        NasBackupMode::SynologyDsm => {
            let clean = trimmed.trim_end_matches('/');
            if clean.starts_with('/') {
                clean.to_string()
            } else {
                format!("/{clean}")
            }
        }
        NasBackupMode::Webdav => trimmed.trim_end_matches('/').to_string(),
        NasBackupMode::LocalMount => trimmed.to_string(),
    }
}

fn build_http_client(
    accept_invalid_certs: bool,
    timeout_secs: u64,
) -> DomainResult<reqwest::Client> {
    reqwest::Client::builder()
        .http1_only()
        .danger_accept_invalid_certs(accept_invalid_certs)
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| DomainError::Internal(format!("http client init failed: {e}")))
}

async fn synology_login(
    client: &reqwest::Client,
    base_url: &str,
    username: &str,
    password: &str,
) -> DomainResult<String> {
    let base = base_url.trim_end_matches('/');
    let mut last_err = String::new();
    for version in ["3", "6", "2"] {
        let resp = client
            .get(format!("{base}/webapi/auth.cgi"))
            .query(&[
                ("api", "SYNO.API.Auth"),
                ("version", version),
                ("method", "login"),
                ("account", username),
                ("passwd", password),
                ("session", "FileStation"),
                ("format", "sid"),
            ])
            .send()
            .await
            .map_err(|e| {
                DomainError::IntegrationUnavailable(format!(
                    "Could not reach Synology DSM at {base}: {e}"
                ))
            })?;
        let status = resp.status();
        let body: Value = resp.json().await.map_err(|e| {
            DomainError::IntegrationUnavailable(format!(
                "Synology DSM returned non-JSON response (HTTP {status}): {e}"
            ))
        })?;
        if body.get("success").and_then(Value::as_bool) == Some(true)
            && let Some(sid) = body.pointer("/data/sid").and_then(Value::as_str)
        {
            return Ok(sid.to_string());
        }
        let code = body
            .pointer("/error/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        last_err = match code {
            400 => "Invalid Synology username or password (error 400)".into(),
            401 => "Synology account is disabled (error 401)".into(),
            402 => "Synology user lacks FileStation permission (error 402)".into(),
            403 => "Synology 2-step verification required — create a dedicated non-2FA local backup user in DSM Control Panel (error 403)".into(),
            407 => "IP blocked by DSM Auto Block (error 407)".into(),
            _ => format!("Synology DSM auth failed (code {code})"),
        };
        if matches!(code, 400 | 401 | 402 | 403 | 407) {
            break;
        }
    }
    Err(DomainError::IntegrationUnavailable(last_err))
}

async fn synology_logout(client: &reqwest::Client, base_url: &str, sid: &str) {
    let base = base_url.trim_end_matches('/');
    let _ = client
        .get(format!("{base}/webapi/auth.cgi"))
        .query(&[
            ("api", "SYNO.API.Auth"),
            ("version", "1"),
            ("method", "logout"),
            ("session", "FileStation"),
            ("_sid", sid),
        ])
        .send()
        .await;
}

async fn synology_list_shares(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
) -> DomainResult<Vec<String>> {
    let base = base_url.trim_end_matches('/');
    let resp = client
        .get(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.List"),
            ("version", "2"),
            ("method", "list_share"),
            ("_sid", sid),
        ])
        .send()
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(format!("DSM list_share failed: {e}")))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(format!("invalid DSM JSON: {e}")))?;
    if body.get("success").and_then(Value::as_bool) != Some(true) {
        let code = body
            .pointer("/error/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        return Err(DomainError::IntegrationUnavailable(format!(
            "Synology FileStation list_share returned error {code}"
        )));
    }
    let shares = body
        .pointer("/data/shares")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.get("path").and_then(Value::as_str).map(str::to_string))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(shares)
}

/// Builds an RFC 7578 multipart/form-data payload for `SYNO.FileStation.Upload`.
/// Note: Synology requires the `file` field to be the LAST part in the form body.
fn build_synology_upload_body(
    folder_path: &str,
    filename: &str,
    file_bytes: &[u8],
) -> (String, Vec<u8>) {
    let boundary = format!("----SentinelNasBoundary{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::with_capacity(file_bytes.len() + 1024);

    let mut add_text_field = |name: &str, value: &str| {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(value.as_bytes());
        body.extend_from_slice(b"\r\n");
    };

    add_text_field("path", folder_path);
    add_text_field("create_parents", "true");
    add_text_field("overwrite", "true");

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(file_bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    (format!("multipart/form-data; boundary={boundary}"), body)
}

async fn synology_ensure_folder(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    folder_path: &str,
) {
    let trimmed = folder_path.trim_end_matches('/');
    let Some((parent, name)) = trimmed.rsplit_once('/') else {
        return;
    };
    if parent.is_empty() || name.is_empty() {
        return;
    }
    let base = base_url.trim_end_matches('/');
    let _ = client
        .get(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.CreateFolder"),
            ("version", "2"),
            ("method", "create"),
            ("folder_path", parent),
            ("name", name),
            ("force_parent", "true"),
            ("_sid", sid),
        ])
        .send()
        .await;
}

async fn synology_upload_file(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    folder_path: &str,
    filename: &str,
    file_bytes: &[u8],
) -> DomainResult<()> {
    let base = base_url.trim_end_matches('/');
    let (content_type, body) = build_synology_upload_body(folder_path, filename, file_bytes);
    let resp = client
        .post(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.Upload"),
            ("version", "2"),
            ("method", "upload"),
            ("_sid", sid),
        ])
        .header(reqwest::header::CONTENT_TYPE, content_type)
        .body(body)
        .send()
        .await
        .map_err(|e| {
            DomainError::IntegrationUnavailable(format!("Synology upload request failed: {e}"))
        })?;
    let status = resp.status();
    let parsed: Value = resp.json().await.map_err(|e| {
        DomainError::IntegrationUnavailable(format!(
            "Synology upload returned invalid JSON (HTTP {status}): {e}"
        ))
    })?;
    if parsed.get("success").and_then(Value::as_bool) != Some(true) {
        let code = parsed
            .pointer("/error/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        let hint = match code {
            408 => {
                "Destination shared folder does not exist or user lacks write access (error 408)"
                    .into()
            }
            1800..=1805 => format!(
                "Synology upload rejected (code {code}) — verify folder path and user write permissions"
            ),
            _ => format!("Synology FileStation upload failed (error {code})"),
        };
        return Err(DomainError::IntegrationUnavailable(hint));
    }
    Ok(())
}

async fn synology_list_files_by_ext(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    folder_path: &str,
    ext_lower: &str,
) -> DomainResult<Vec<(String, String)>> {
    let base = base_url.trim_end_matches('/');
    let resp = client
        .get(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.List"),
            ("version", "2"),
            ("method", "list"),
            ("folder_path", folder_path),
            ("_sid", sid),
        ])
        .send()
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(format!("DSM list failed: {e}")))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(format!("invalid DSM JSON: {e}")))?;
    if body.get("success").and_then(Value::as_bool) != Some(true) {
        let code = body
            .pointer("/error/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        // 408 = folder does not exist yet (will be created on upload)
        if code == 408 {
            return Ok(Vec::new());
        }
        return Err(DomainError::IntegrationUnavailable(format!(
            "Synology FileStation list returned error {code}"
        )));
    }
    let files = body
        .pointer("/data/files")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter(|f| f.get("isdir").and_then(Value::as_bool) != Some(true))
                .filter_map(|f| {
                    let name = f.get("name").and_then(Value::as_str)?;
                    let path = f.get("path").and_then(Value::as_str)?;
                    if name.to_ascii_lowercase().ends_with(ext_lower) {
                        Some((name.to_string(), path.to_string()))
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(files)
}

async fn synology_list_pdfs(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    folder_path: &str,
) -> DomainResult<Vec<(String, String)>> {
    synology_list_files_by_ext(client, base_url, sid, folder_path, ".pdf").await
}

async fn synology_download_file(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    remote_path: &str,
) -> DomainResult<Vec<u8>> {
    let base = base_url.trim_end_matches('/');
    let resp = client
        .get(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.Download"),
            ("version", "2"),
            ("method", "download"),
            ("mode", "download"),
            ("path", remote_path),
            ("_sid", sid),
        ])
        .send()
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(format!("DSM download failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(DomainError::IntegrationUnavailable(format!(
            "DSM download returned HTTP {}",
            resp.status().as_u16()
        )));
    }
    let bytes = resp.bytes().await.map_err(|e| {
        DomainError::IntegrationUnavailable(format!("DSM download read error: {e}"))
    })?;
    Ok(bytes.to_vec())
}

async fn synology_rotate_backups(
    client: &reqwest::Client,
    base_url: &str,
    sid: &str,
    folder_path: &str,
    keep_backups: usize,
) {
    let base = base_url.trim_end_matches('/');
    let Ok(resp) = client
        .get(format!("{base}/webapi/entry.cgi"))
        .query(&[
            ("api", "SYNO.FileStation.List"),
            ("version", "2"),
            ("method", "list"),
            ("folder_path", folder_path),
            ("_sid", sid),
        ])
        .send()
        .await
    else {
        return;
    };
    let Ok(body) = resp.json::<Value>().await else {
        return;
    };
    let Some(files) = body.pointer("/data/files").and_then(Value::as_array) else {
        return;
    };
    let mut backups: Vec<String> = files
        .iter()
        .filter(|f| f.get("isdir").and_then(Value::as_bool) != Some(true))
        .filter_map(|f| {
            let name = f.get("name").and_then(Value::as_str)?;
            let path = f.get("path").and_then(Value::as_str)?;
            if name.starts_with("sentinel-") && name.ends_with(".sqlite") {
                Some(path.to_string())
            } else {
                None
            }
        })
        .collect();
    backups.sort();
    if backups.len() <= keep_backups {
        return;
    }
    let to_delete = backups.len() - keep_backups;
    for old_path in backups.into_iter().take(to_delete) {
        let _ = client
            .get(format!("{base}/webapi/entry.cgi"))
            .query(&[
                ("api", "SYNO.FileStation.Delete"),
                ("version", "2"),
                ("method", "delete"),
                ("path", old_path.as_str()),
                ("_sid", sid),
            ])
            .send()
            .await;
    }
}

impl AppService {
    async fn load_stored_nas_config(&self) -> DomainResult<Option<StoredNasBackupConfig>> {
        let raw = self
            .store()
            .get_preference(NAS_BACKUP_PREF_KEY)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        let Some(val) = raw else {
            return Ok(None);
        };
        let parsed: StoredNasBackupConfig = serde_json::from_value(val)
            .map_err(|e| DomainError::Internal(format!("invalid nas backup config: {e}")))?;
        Ok(Some(parsed))
    }

    async fn store_nas_config(&self, cfg: &StoredNasBackupConfig) -> DomainResult<()> {
        let val = serde_json::to_value(cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        self.store()
            .set_preference(NAS_BACKUP_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(())
    }

    fn decrypt_nas_password(&self, cfg: &StoredNasBackupConfig) -> DomainResult<String> {
        let Some(enc) = cfg.encrypted_password.as_deref().filter(|s| !s.is_empty()) else {
            return Ok(String::new());
        };
        self.store()
            .secrets()
            .decrypt_string(enc)
            .map_err(|e| DomainError::Internal(format!("failed to decrypt NAS credential: {e}")))
    }

    pub async fn get_nas_backup_config(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<NasBackupConfigView> {
        if !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("admin scope required".into()));
        }
        match self.load_stored_nas_config().await? {
            Some(cfg) => Ok(cfg.into_view(true)),
            None => Ok(StoredNasBackupConfig {
                folder_path: default_folder_path(),
                accept_invalid_certs: true,
                auto_daily: true,
                keep_backups: default_keep_backups(),
                ..StoredNasBackupConfig::default()
            }
            .into_view(false)),
        }
    }

    pub async fn save_nas_backup_config(
        &self,
        actor: &ActorContext,
        req: SaveNasBackupRequest,
    ) -> DomainResult<NasBackupConfigView> {
        if !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("admin scope required".into()));
        }
        let existing = self.load_stored_nas_config().await?.unwrap_or_default();
        let host_url = req.host_url.trim().trim_end_matches('/').to_string();
        let folder_path = normalize_folder_path(&req.folder_path, &req.mode);

        if req.mode != NasBackupMode::LocalMount
            && !host_url.starts_with("http://")
            && !host_url.starts_with("https://")
        {
            return Err(DomainError::Validation(
                "NAS URL must start with http:// or https:// (e.g. https://192.168.1.50:5001)"
                    .into(),
            ));
        }

        let encrypted_password = match req.password.as_deref().map(str::trim) {
            Some(p) if !p.is_empty() => Some(
                self.store()
                    .secrets()
                    .encrypt_string(p)
                    .map_err(|e| DomainError::Internal(e.to_string()))?,
            ),
            _ => existing.encrypted_password,
        };

        let manuals_folder_path = match req.manuals_folder_path {
            Some(ref raw) if !raw.trim().is_empty() => Some(normalize_folder_path(raw, &req.mode)),
            Some(_) => None,
            None => existing.manuals_folder_path,
        };

        let next = StoredNasBackupConfig {
            enabled: req.enabled,
            mode: req.mode,
            host_url,
            username: req.username.trim().to_string(),
            encrypted_password,
            folder_path,
            manuals_folder_path,
            twin_library_folder_path: existing.twin_library_folder_path,
            accept_invalid_certs: req.accept_invalid_certs,
            auto_daily: req.auto_daily,
            keep_backups: req.keep_backups.clamp(1, 90),
            last_backup_at: existing.last_backup_at,
            last_backup_filename: existing.last_backup_filename,
            last_backup_bytes: existing.last_backup_bytes,
            last_status: existing.last_status,
            last_error: None,
            last_manuals_sync_at: existing.last_manuals_sync_at,
            last_manuals_sync_summary: existing.last_manuals_sync_summary,
            last_twin_library_sync_at: existing.last_twin_library_sync_at,
            last_twin_library_sync_summary: existing.last_twin_library_sync_summary,
        };
        self.store_nas_config(&next).await?;
        let _ = self
            .record_audit(
                actor,
                "system.nas_backup_configure",
                "system",
                None,
                "ok",
                CorrelationId::new(),
                json!({
                    "mode": next.mode,
                    "host_url": next.host_url,
                    "folder_path": next.folder_path,
                    "auto_daily": next.auto_daily,
                }),
            )
            .await;
        Ok(next.into_view(true))
    }

    pub async fn delete_nas_backup_config(&self, actor: &ActorContext) -> DomainResult<()> {
        if !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("admin scope required".into()));
        }
        let empty = StoredNasBackupConfig {
            enabled: false,
            folder_path: default_folder_path(),
            accept_invalid_certs: true,
            auto_daily: false,
            keep_backups: default_keep_backups(),
            ..StoredNasBackupConfig::default()
        };
        self.store_nas_config(&empty).await?;
        let _ = self
            .record_audit(
                actor,
                "system.nas_backup_remove",
                "system",
                None,
                "ok",
                CorrelationId::new(),
                json!({}),
            )
            .await;
        Ok(())
    }

    pub async fn test_nas_backup_connection(
        &self,
        actor: &ActorContext,
        override_req: Option<SaveNasBackupRequest>,
    ) -> DomainResult<NasBackupTestResult> {
        if !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("admin scope required".into()));
        }
        let saved = self.load_stored_nas_config().await?.unwrap_or_default();
        let (mode, host_url, username, password, folder_path, accept_invalid_certs) =
            if let Some(req) = override_req {
                let pw = match req.password.as_deref().filter(|s| !s.is_empty()) {
                    Some(p) => p.to_string(),
                    None => self.decrypt_nas_password(&saved)?,
                };
                (
                    req.mode.clone(),
                    req.host_url.trim().trim_end_matches('/').to_string(),
                    req.username.trim().to_string(),
                    pw,
                    normalize_folder_path(&req.folder_path, &req.mode),
                    req.accept_invalid_certs,
                )
            } else {
                (
                    saved.mode.clone(),
                    saved.host_url.clone(),
                    saved.username.clone(),
                    self.decrypt_nas_password(&saved)?,
                    saved.folder_path.clone(),
                    saved.accept_invalid_certs,
                )
            };

        match mode {
            NasBackupMode::SynologyDsm => {
                if !host_url.starts_with("http://") && !host_url.starts_with("https://") {
                    return Err(DomainError::Validation(
                        "Enter your Synology URL (e.g. https://192.168.1.50:5001)".into(),
                    ));
                }
                if username.is_empty() || password.is_empty() {
                    return Err(DomainError::Validation(
                        "Enter your Synology username and password first".into(),
                    ));
                }
                let client = build_http_client(accept_invalid_certs, 15)?;
                let sid = synology_login(&client, &host_url, &username, &password).await?;
                let shares = synology_list_shares(&client, &host_url, &sid).await;
                synology_logout(&client, &host_url, &sid).await;
                let shares = shares?;
                let root_share = folder_path
                    .trim_start_matches('/')
                    .split('/')
                    .next()
                    .map(|s| format!("/{s}"))
                    .unwrap_or_default();
                let share_exists = shares.iter().any(|s| s.eq_ignore_ascii_case(&root_share));
                let msg = if share_exists {
                    format!(
                        "Connected to Synology DSM · Shared folder '{root_share}' verified ({} shares accessible).",
                        shares.len()
                    )
                } else if shares.is_empty() {
                    "Authenticated with Synology DSM, but this user has no visible shared folders. Grant FileStation Read/Write permission to your backup share in DSM Control Panel.".into()
                } else {
                    format!(
                        "Connected to Synology DSM! Pick one of your shared folders below (e.g. {}/sentinel).",
                        shares[0]
                    )
                };
                Ok(NasBackupTestResult {
                    ok: share_exists,
                    message: msg,
                    shares,
                })
            }
            NasBackupMode::Webdav => {
                if !host_url.starts_with("http://") && !host_url.starts_with("https://") {
                    return Err(DomainError::Validation(
                        "Enter a WebDAV URL (e.g. https://192.168.1.50:5006)".into(),
                    ));
                }
                let client = build_http_client(accept_invalid_certs, 15)?;
                let target = format!(
                    "{}/{}",
                    host_url.trim_end_matches('/'),
                    folder_path.trim_start_matches('/')
                );
                let mut req = client.request(
                    reqwest::Method::from_bytes(b"OPTIONS").unwrap_or(reqwest::Method::HEAD),
                    &target,
                );
                if !username.is_empty() {
                    req = req.basic_auth(&username, Some(&password));
                }
                let resp = req.send().await.map_err(|e| {
                    DomainError::IntegrationUnavailable(format!("WebDAV unreachable: {e}"))
                })?;
                if resp.status().is_success() || resp.status().as_u16() == 405 {
                    Ok(NasBackupTestResult {
                        ok: true,
                        message: format!("WebDAV endpoint reachable (HTTP {}).", resp.status()),
                        shares: vec![],
                    })
                } else {
                    Ok(NasBackupTestResult {
                        ok: false,
                        message: format!(
                            "WebDAV returned HTTP {} — verify URL, credentials, and folder path.",
                            resp.status()
                        ),
                        shares: vec![],
                    })
                }
            }
            NasBackupMode::LocalMount => {
                let p = Path::new(&folder_path);
                if !p.exists() {
                    return Ok(NasBackupTestResult {
                        ok: false,
                        message: format!(
                            "Folder '{folder_path}' does not exist on this server yet."
                        ),
                        shares: vec![],
                    });
                }
                let probe = p.join(".sentinel-write-test");
                match std::fs::write(&probe, b"ok") {
                    Ok(()) => {
                        let _ = std::fs::remove_file(&probe);
                        Ok(NasBackupTestResult {
                            ok: true,
                            message: format!("Mounted folder '{folder_path}' is writable."),
                            shares: vec![],
                        })
                    }
                    Err(e) => Ok(NasBackupTestResult {
                        ok: false,
                        message: format!("Cannot write to '{folder_path}': {e}"),
                        shares: vec![],
                    }),
                }
            }
        }
    }

    pub async fn run_nas_backup_now(
        &self,
        actor: &ActorContext,
        existing_local_backup: Option<PathBuf>,
    ) -> DomainResult<NasBackupRunResult> {
        if !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("admin scope required".into()));
        }
        let mut cfg = self.load_stored_nas_config().await?.ok_or_else(|| {
            DomainError::Validation("Configure your Synology NAS backup target first.".into())
        })?;
        let password = self.decrypt_nas_password(&cfg)?;

        // Create a fresh online consistent SQLite backup if not handed one
        let (local_path, size_bytes) = if let Some(path) = existing_local_backup {
            let meta = std::fs::metadata(&path)
                .map_err(|e| DomainError::Internal(format!("backup file error: {e}")))?;
            (path, meta.len())
        } else {
            let backup_dir = self.store().database().data_dir().join("backups");
            let ts = Utc::now().format("%Y%m%d-%H%M%S");
            let dest = backup_dir.join(format!("sentinel-nas-{ts}.sqlite"));
            let sz = self
                .store()
                .database()
                .backup_to(dest.clone())
                .await
                .map_err(|e| DomainError::Internal(e.to_string()))?;
            (dest, sz)
        };

        let filename = format!("sentinel-{}.sqlite", Utc::now().format("%Y-%m-%d_%H%M%S"));
        let bytes = tokio::fs::read(&local_path)
            .await
            .map_err(|e| DomainError::Internal(format!("failed to read backup file: {e}")))?;

        let upload_res: DomainResult<String> = match cfg.mode {
            NasBackupMode::SynologyDsm => {
                let client = build_http_client(cfg.accept_invalid_certs, 120)?;
                let sid = synology_login(&client, &cfg.host_url, &cfg.username, &password).await?;
                let res = synology_upload_file(
                    &client,
                    &cfg.host_url,
                    &sid,
                    &cfg.folder_path,
                    &filename,
                    &bytes,
                )
                .await;
                if res.is_ok() {
                    synology_rotate_backups(
                        &client,
                        &cfg.host_url,
                        &sid,
                        &cfg.folder_path,
                        cfg.keep_backups.clamp(1, 90),
                    )
                    .await;
                }
                synology_logout(&client, &cfg.host_url, &sid).await;
                res.map(|()| format!("{}/{filename}", cfg.folder_path.trim_end_matches('/')))
            }
            NasBackupMode::Webdav => {
                let client = build_http_client(cfg.accept_invalid_certs, 120)?;
                let target_url = format!(
                    "{}/{}/{}",
                    cfg.host_url.trim_end_matches('/'),
                    cfg.folder_path.trim_matches('/'),
                    filename
                );
                let mut req = client.put(&target_url).body(bytes);
                if !cfg.username.is_empty() {
                    req = req.basic_auth(&cfg.username, Some(&password));
                }
                let resp = req.send().await.map_err(|e| {
                    DomainError::IntegrationUnavailable(format!("WebDAV PUT failed: {e}"))
                })?;
                if !resp.status().is_success() {
                    Err(DomainError::IntegrationUnavailable(format!(
                        "WebDAV PUT returned HTTP {}",
                        resp.status()
                    )))
                } else {
                    Ok(target_url)
                }
            }
            NasBackupMode::LocalMount => {
                let dir = PathBuf::from(&cfg.folder_path);
                std::fs::create_dir_all(&dir)
                    .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
                let dest = dir.join(&filename);
                std::fs::write(&dest, &bytes)
                    .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
                // Rotate old files in mounted folder
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    let mut files: Vec<PathBuf> = entries
                        .filter_map(Result::ok)
                        .map(|e| e.path())
                        .filter(|p| {
                            p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                                n.starts_with("sentinel-") && n.ends_with(".sqlite")
                            })
                        })
                        .collect();
                    files.sort();
                    let keep = cfg.keep_backups.clamp(1, 90);
                    if files.len() > keep {
                        let to_remove = files.len() - keep;
                        for old in files.into_iter().take(to_remove) {
                            let _ = std::fs::remove_file(old);
                        }
                    }
                }
                Ok(dest.display().to_string())
            }
        };

        let now_str = Utc::now().to_rfc3339();
        match upload_res {
            Ok(destination) => {
                cfg.last_backup_at = Some(now_str.clone());
                cfg.last_backup_filename = Some(filename.clone());
                cfg.last_backup_bytes = Some(size_bytes);
                cfg.last_status = Some("ok".into());
                cfg.last_error = None;
                let _ = self.store_nas_config(&cfg).await;
                let _ = self
                    .record_audit(
                        actor,
                        "system.nas_backup_run",
                        "system",
                        None,
                        "ok",
                        CorrelationId::new(),
                        json!({
                            "destination": destination,
                            "size_bytes": size_bytes,
                            "mode": cfg.mode,
                        }),
                    )
                    .await;
                Ok(NasBackupRunResult {
                    ok: true,
                    filename,
                    destination,
                    size_bytes,
                    completed_at: now_str,
                })
            }
            Err(err) => {
                cfg.last_status = Some("error".into());
                cfg.last_error = Some(err.to_string());
                let _ = self.store_nas_config(&cfg).await;
                let _ = self
                    .record_audit(
                        actor,
                        "system.nas_backup_run",
                        "system",
                        None,
                        "failed",
                        CorrelationId::new(),
                        json!({ "error": err.to_string() }),
                    )
                    .await;
                Err(err)
            }
        }
    }

    /// Updates only the House Manuals NAS folder path on an existing NAS connection.
    pub async fn set_nas_manuals_folder(
        &self,
        actor: &ActorContext,
        manuals_folder_path: Option<String>,
    ) -> DomainResult<NasBackupConfigView> {
        if !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden("control scope required".into()));
        }
        let mut cfg = self.load_stored_nas_config().await?.ok_or_else(|| {
            DomainError::Validation(
                "Connect your Synology NAS under System → Off-Box NAS Backup first.".into(),
            )
        })?;
        cfg.manuals_folder_path = manuals_folder_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|s| normalize_folder_path(&s, &cfg.mode));
        self.store_nas_config(&cfg).await?;
        let configured = !cfg.host_url.trim().is_empty() || cfg.mode == NasBackupMode::LocalMount;
        Ok(cfg.into_view(configured))
    }

    /// Two-way PDF sync between Sentinel's House Manuals library and the configured NAS folder:
    /// 1. Imports any new `.pdf` manuals dropped into the NAS folder (extracting text for search & AI).
    /// 2. Mirrors Sentinel's archived PDF manuals up to the NAS folder (skipping files already there).
    pub async fn sync_house_manuals_with_nas(
        &self,
        actor: &ActorContext,
        override_folder: Option<String>,
    ) -> DomainResult<NasManualsSyncResult> {
        if !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden("control scope required".into()));
        }
        let mut cfg = self.load_stored_nas_config().await?.ok_or_else(|| {
            DomainError::Validation(
                "Connect your Synology NAS under System → Off-Box NAS Backup first.".into(),
            )
        })?;
        if cfg.mode != NasBackupMode::LocalMount && cfg.host_url.trim().is_empty() {
            return Err(DomainError::Validation(
                "NAS URL is not configured yet. Connect your Synology NAS in System → Off-Box NAS Backup."
                    .into(),
            ));
        }

        let target_folder = if let Some(raw) = override_folder.as_deref().map(str::trim)
            && !raw.is_empty()
        {
            let norm = normalize_folder_path(raw, &cfg.mode);
            cfg.manuals_folder_path = Some(norm.clone());
            norm
        } else if let Some(existing) = cfg
            .manuals_folder_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            normalize_folder_path(existing, &cfg.mode)
        } else {
            let base = cfg.folder_path.trim_end_matches('/');
            let derived = format!("{base}/manuals");
            cfg.manuals_folder_path = Some(derived.clone());
            derived
        };

        let existing_attachments = self.list_house_attachments(actor, None).await?;
        let mut known_hashes: HashSet<String> = HashSet::new();
        let mut known_filenames: HashSet<String> = HashSet::new();
        for att in &existing_attachments {
            if let Some(h) = att.source_sha256.as_deref().filter(|s| !s.is_empty()) {
                known_hashes.insert(h.to_ascii_lowercase());
            }
            if let Some(h) = att.discovered_sha256.as_deref().filter(|s| !s.is_empty()) {
                known_hashes.insert(h.to_ascii_lowercase());
            }
            known_filenames.insert(att.filename.to_ascii_lowercase());
        }

        let docs = self.list_house_documents(actor).await?;
        let mut local_pdfs: Vec<(String, PathBuf)> = Vec::new();
        let mut seen_local_names: HashSet<String> = HashSet::new();
        for doc in &docs {
            let Some(att_id) = doc.attachment_id.as_deref() else {
                continue;
            };
            let Ok((att, path)) = self.resolve_house_attachment_file(actor, att_id).await else {
                continue;
            };
            let mut fname = att.filename.trim().to_string();
            if fname.is_empty() {
                fname = format!("{}.pdf", doc.id);
            }
            if !fname.to_ascii_lowercase().ends_with(".pdf") {
                fname.push_str(".pdf");
            }
            let key = fname.to_ascii_lowercase();
            if seen_local_names.insert(key) {
                local_pdfs.push((fname, path));
            }
        }

        let mut imported_from_nas = 0usize;
        let mut uploaded_to_nas = 0usize;
        let mut skipped_existing = 0usize;
        let mut total_remote_pdfs = 0usize;
        let mut file_errors: Vec<String> = Vec::new();

        tracing::info!(
            target_folder = %target_folder,
            local_pdf_count = local_pdfs.len(),
            "Starting two-way NAS house manuals sync"
        );

        match cfg.mode {
            NasBackupMode::SynologyDsm => {
                let password = self.decrypt_nas_password(&cfg)?;
                let client = build_http_client(cfg.accept_invalid_certs, 300)?;
                let sid = synology_login(&client, &cfg.host_url, &cfg.username, &password).await?;

                let sync_res: DomainResult<()> = async {
                    synology_ensure_folder(&client, &cfg.host_url, &sid, &target_folder).await;
                    let remote_files =
                        synology_list_pdfs(&client, &cfg.host_url, &sid, &target_folder).await?;
                    let mut remote_names: HashSet<String> = remote_files
                        .iter()
                        .map(|(n, _)| n.to_ascii_lowercase())
                        .collect();

                    // 1. Pull new PDFs from NAS -> Sentinel
                    for (name, remote_path) in &remote_files {
                        if known_filenames.contains(&name.to_ascii_lowercase()) {
                            skipped_existing += 1;
                            continue;
                        }
                        let bytes = match synology_download_file(
                            &client,
                            &cfg.host_url,
                            &sid,
                            remote_path,
                        )
                        .await
                        {
                            Ok(b) => b,
                            Err(e) => {
                                tracing::warn!(file = %name, error = %e, "Failed to download manual from NAS");
                                file_errors.push(format!("{name}: {e}"));
                                continue;
                            }
                        };
                        if bytes.is_empty() || bytes.len() > 60 * 1024 * 1024 {
                            continue;
                        }
                        if !bytes.starts_with(b"%PDF-") {
                            continue;
                        }
                        let sha = hex::encode(Sha256::digest(&bytes));
                        if known_hashes.contains(&sha) {
                            skipped_existing += 1;
                            continue;
                        }
                        let clean_title = name
                            .trim_end_matches(".pdf")
                            .trim_end_matches(".PDF")
                            .replace(['_', '-'], " ");
                        match self
                            .upload_house_attachment(
                                actor,
                                name,
                                "application/pdf",
                                bytes,
                                None,
                                Some("manual".into()),
                                Some(clean_title),
                                Some(format!("Imported from NAS folder {target_folder}")),
                            )
                            .await
                        {
                            Ok(_) => {
                                known_hashes.insert(sha);
                                known_filenames.insert(name.to_ascii_lowercase());
                                imported_from_nas += 1;
                                tracing::info!(file = %name, "Imported manual PDF from Synology NAS");
                            }
                            Err(e) => {
                                tracing::warn!(file = %name, error = %e, "Failed to import NAS manual into Sentinel");
                                file_errors.push(format!("{name}: {e}"));
                            }
                        }
                    }

                    // 2. Push/mirror Sentinel PDFs -> NAS
                    for (fname, local_path) in &local_pdfs {
                        if remote_names.contains(&fname.to_ascii_lowercase()) {
                            skipped_existing += 1;
                            continue;
                        }
                        let Ok(bytes) = tokio::fs::read(local_path).await else {
                            continue;
                        };
                        if bytes.is_empty() {
                            continue;
                        }
                        match synology_upload_file(
                            &client,
                            &cfg.host_url,
                            &sid,
                            &target_folder,
                            fname,
                            &bytes,
                        )
                        .await
                        {
                            Ok(()) => {
                                remote_names.insert(fname.to_ascii_lowercase());
                                uploaded_to_nas += 1;
                                tracing::info!(
                                    file = %fname,
                                    bytes = bytes.len(),
                                    "Mirrored manual PDF to Synology NAS"
                                );
                            }
                            Err(e) => {
                                tracing::warn!(file = %fname, error = %e, "Failed to mirror manual PDF to Synology NAS");
                                file_errors.push(format!("{fname}: {e}"));
                            }
                        }
                    }

                    total_remote_pdfs = remote_names.len();
                    if imported_from_nas == 0
                        && uploaded_to_nas == 0
                        && skipped_existing == 0
                        && !file_errors.is_empty()
                    {
                        return Err(DomainError::IntegrationUnavailable(
                            file_errors[0].clone(),
                        ));
                    }
                    Ok(())
                }
                .await;

                synology_logout(&client, &cfg.host_url, &sid).await;
                sync_res?;
            }
            NasBackupMode::LocalMount => {
                let dir = Path::new(&target_folder);
                tokio::fs::create_dir_all(dir)
                    .await
                    .map_err(|e| DomainError::Internal(format!("mkdir manuals folder: {e}")))?;
                let mut remote_names: HashSet<String> = HashSet::new();
                let mut entries = tokio::fs::read_dir(dir)
                    .await
                    .map_err(|e| DomainError::Internal(format!("read manuals folder: {e}")))?;
                while let Ok(Some(entry)) = entries.next_entry().await {
                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let Some(name) = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(str::to_string)
                    else {
                        continue;
                    };
                    if !name.to_ascii_lowercase().ends_with(".pdf") {
                        continue;
                    }
                    remote_names.insert(name.to_ascii_lowercase());
                    if known_filenames.contains(&name.to_ascii_lowercase()) {
                        skipped_existing += 1;
                        continue;
                    }
                    let Ok(bytes) = tokio::fs::read(&path).await else {
                        continue;
                    };
                    if bytes.is_empty() || !bytes.starts_with(b"%PDF-") {
                        continue;
                    }
                    let sha = hex::encode(Sha256::digest(&bytes));
                    if known_hashes.contains(&sha) {
                        skipped_existing += 1;
                        continue;
                    }
                    let clean_title = name
                        .trim_end_matches(".pdf")
                        .trim_end_matches(".PDF")
                        .replace(['_', '-'], " ");
                    self.upload_house_attachment(
                        actor,
                        &name,
                        "application/pdf",
                        bytes,
                        None,
                        Some("manual".into()),
                        Some(clean_title),
                        Some(format!("Imported from local NAS folder {target_folder}")),
                    )
                    .await?;
                    known_hashes.insert(sha);
                    known_filenames.insert(name.to_ascii_lowercase());
                    imported_from_nas += 1;
                }
                for (fname, local_path) in &local_pdfs {
                    if remote_names.contains(&fname.to_ascii_lowercase()) {
                        skipped_existing += 1;
                        continue;
                    }
                    let dest = dir.join(fname);
                    if tokio::fs::copy(local_path, &dest).await.is_ok() {
                        remote_names.insert(fname.to_ascii_lowercase());
                        uploaded_to_nas += 1;
                    }
                }
                total_remote_pdfs = remote_names.len();
            }
            NasBackupMode::Webdav => {
                let password = self.decrypt_nas_password(&cfg)?;
                let client = build_http_client(cfg.accept_invalid_certs, 90)?;
                let base_url = cfg.host_url.trim_end_matches('/');
                let folder = target_folder.trim_matches('/');
                let dir_url = if folder.is_empty() {
                    base_url.to_string()
                } else {
                    format!("{base_url}/{folder}")
                };
                if let Ok(mkcol) = reqwest::Method::from_bytes(b"MKCOL") {
                    let mut req = client.request(mkcol, &dir_url);
                    if !cfg.username.is_empty() {
                        req = req.basic_auth(&cfg.username, Some(&password));
                    }
                    let _ = req.send().await;
                }
                for (fname, local_path) in &local_pdfs {
                    let Ok(bytes) = tokio::fs::read(local_path).await else {
                        continue;
                    };
                    if bytes.is_empty() {
                        continue;
                    }
                    let put_url = format!("{dir_url}/{fname}");
                    let mut req = client
                        .put(&put_url)
                        .header(reqwest::header::CONTENT_TYPE, "application/pdf")
                        .body(bytes);
                    if !cfg.username.is_empty() {
                        req = req.basic_auth(&cfg.username, Some(&password));
                    }
                    let resp = req.send().await.map_err(|e| {
                        DomainError::IntegrationUnavailable(format!(
                            "WebDAV manual PUT failed: {e}"
                        ))
                    })?;
                    if resp.status().is_success() {
                        uploaded_to_nas += 1;
                    }
                }
                total_remote_pdfs = uploaded_to_nas;
            }
        }

        let now_str = Utc::now().to_rfc3339();
        let message = format!(
            "Synced with {target_folder}: {imported_from_nas} imported, {uploaded_to_nas} mirrored to NAS ({total_remote_pdfs} total PDFs on NAS)."
        );
        cfg.last_manuals_sync_at = Some(now_str.clone());
        cfg.last_manuals_sync_summary = Some(message.clone());
        let _ = self.store_nas_config(&cfg).await;

        Ok(NasManualsSyncResult {
            ok: true,
            folder_path: target_folder,
            imported_from_nas,
            uploaded_to_nas,
            skipped_existing,
            total_remote_pdfs,
            completed_at: now_str,
            message,
        })
    }

    /// Called by the daily background supervisor task to mirror today's backup to the NAS if enabled.
    pub async fn maybe_run_daily_nas_backup(&self, local_backup: PathBuf) {
        let Ok(Some(cfg)) = self.load_stored_nas_config().await else {
            return;
        };
        if !cfg.enabled || !cfg.auto_daily {
            return;
        }
        let actor = ActorContext::system("nas-backup-scheduler");
        match self.run_nas_backup_now(&actor, Some(local_backup)).await {
            Ok(res) => {
                tracing::info!(
                    destination = %res.destination,
                    size_bytes = res.size_bytes,
                    "Synced daily backup to Synology NAS"
                );
            }
            Err(err) => {
                tracing::warn!(error = %err, "Automated daily Synology NAS backup failed");
            }
        }
        if cfg
            .manuals_folder_path
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            match self.sync_house_manuals_with_nas(&actor, None).await {
                Ok(res) => {
                    tracing::info!(
                        folder = %res.folder_path,
                        imported = res.imported_from_nas,
                        uploaded = res.uploaded_to_nas,
                        "Synced daily House manuals with NAS"
                    );
                }
                Err(err) => {
                    tracing::warn!(error = %err, "Automated daily House manuals NAS sync failed");
                }
            }
        }
        if let Err(err) = self.sync_twin_library_with_nas(&actor, None).await {
            tracing::warn!(error = %err, "Automated daily 3D Asset Library NAS sync skipped/failed");
        }
    }

    fn resolve_twin_library_nas_folder(cfg: &StoredNasBackupConfig) -> String {
        if let Some(existing) = cfg
            .twin_library_folder_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            normalize_folder_path(existing, &cfg.mode)
        } else {
            let base = cfg.folder_path.trim_end_matches('/');
            format!("{base}/3d-library")
        }
    }

    /// Returns whether the NAS is configured for the 3D Asset Library + folder & last sync status.
    pub async fn get_nas_twin_library_status(&self) -> NasTwinLibraryStatus {
        let Ok(Some(cfg)) = self.load_stored_nas_config().await else {
            return NasTwinLibraryStatus {
                nas_configured: false,
                folder_path: None,
                last_sync_at: None,
                last_sync_summary: None,
            };
        };
        let configured = cfg.mode == NasBackupMode::LocalMount || !cfg.host_url.trim().is_empty();
        NasTwinLibraryStatus {
            nas_configured: configured,
            folder_path: if configured {
                Some(Self::resolve_twin_library_nas_folder(&cfg))
            } else {
                None
            },
            last_sync_at: cfg.last_twin_library_sync_at,
            last_sync_summary: cfg.last_twin_library_sync_summary,
        }
    }

    /// Updates only the 3D Asset Library NAS folder path on an existing NAS connection.
    pub async fn set_nas_twin_library_folder(
        &self,
        actor: &ActorContext,
        folder_path: Option<String>,
    ) -> DomainResult<NasTwinLibraryStatus> {
        if !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden("control scope required".into()));
        }
        let mut cfg = self.load_stored_nas_config().await?.ok_or_else(|| {
            DomainError::Validation(
                "Connect your NAS under System → Off-Box NAS Backup first.".into(),
            )
        })?;
        cfg.twin_library_folder_path = folder_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|s| normalize_folder_path(&s, &cfg.mode));
        self.store_nas_config(&cfg).await?;
        Ok(self.get_nas_twin_library_status().await)
    }

    /// Best-effort single-file mirror of a newly uploaded/scanned 3D `.glb` up to the configured NAS share.
    pub async fn mirror_twin_library_file_to_nas(&self, filename: &str, bytes: Vec<u8>) {
        if bytes.is_empty() {
            return;
        }
        let Ok(Some(cfg)) = self.load_stored_nas_config().await else {
            return;
        };
        if cfg.mode != NasBackupMode::LocalMount && cfg.host_url.trim().is_empty() {
            return;
        }
        let target_folder = Self::resolve_twin_library_nas_folder(&cfg);
        match cfg.mode {
            NasBackupMode::SynologyDsm => {
                let Ok(password) = self.decrypt_nas_password(&cfg) else {
                    return;
                };
                let Ok(client) = build_http_client(cfg.accept_invalid_certs, 120) else {
                    return;
                };
                let Ok(sid) =
                    synology_login(&client, &cfg.host_url, &cfg.username, &password).await
                else {
                    return;
                };
                synology_ensure_folder(&client, &cfg.host_url, &sid, &target_folder).await;
                if let Err(err) = synology_upload_file(
                    &client,
                    &cfg.host_url,
                    &sid,
                    &target_folder,
                    filename,
                    &bytes,
                )
                .await
                {
                    tracing::warn!(file = %filename, error = %err, "Failed to mirror 3D asset to Synology NAS");
                }
                synology_logout(&client, &cfg.host_url, &sid).await;
            }
            NasBackupMode::LocalMount => {
                let dir = Path::new(&target_folder);
                if tokio::fs::create_dir_all(dir).await.is_ok() {
                    let _ = tokio::fs::write(dir.join(filename), &bytes).await;
                }
            }
            NasBackupMode::Webdav => {
                let Ok(password) = self.decrypt_nas_password(&cfg) else {
                    return;
                };
                let Ok(client) = build_http_client(cfg.accept_invalid_certs, 90) else {
                    return;
                };
                let base_url = cfg.host_url.trim_end_matches('/');
                let folder = target_folder.trim_matches('/');
                let dir_url = if folder.is_empty() {
                    base_url.to_string()
                } else {
                    format!("{base_url}/{folder}")
                };
                if let Ok(mkcol) = reqwest::Method::from_bytes(b"MKCOL") {
                    let mut req = client.request(mkcol, &dir_url);
                    if !cfg.username.is_empty() {
                        req = req.basic_auth(&cfg.username, Some(&password));
                    }
                    let _ = req.send().await;
                }
                let put_url = format!("{dir_url}/{filename}");
                let mut req = client
                    .put(&put_url)
                    .header(reqwest::header::CONTENT_TYPE, "model/gltf-binary")
                    .body(bytes);
                if !cfg.username.is_empty() {
                    req = req.basic_auth(&cfg.username, Some(&password));
                }
                let _ = req.send().await;
            }
        }
    }

    /// Two-way sync of `.glb` 3D Asset Library models between Sentinel's local cache and the NAS folder:
    /// 1. Imports any new `.glb` files dropped onto the NAS (e.g., from an iOS Object Capture scanner).
    /// 2. Mirrors local Sentinel library `.glb` models up to the NAS so the NAS holds the durable library.
    pub async fn sync_twin_library_with_nas(
        &self,
        actor: &ActorContext,
        override_folder: Option<String>,
    ) -> DomainResult<NasTwinLibrarySyncResult> {
        if !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden("control scope required".into()));
        }
        let mut cfg = self.load_stored_nas_config().await?.ok_or_else(|| {
            DomainError::Validation(
                "Connect your NAS under System → Off-Box NAS Backup first.".into(),
            )
        })?;
        if cfg.mode != NasBackupMode::LocalMount && cfg.host_url.trim().is_empty() {
            return Err(DomainError::Validation(
                "NAS URL is not configured yet. Connect your NAS in System → Off-Box NAS Backup."
                    .into(),
            ));
        }

        let target_folder = if let Some(raw) = override_folder.as_deref().map(str::trim)
            && !raw.is_empty()
        {
            let norm = normalize_folder_path(raw, &cfg.mode);
            cfg.twin_library_folder_path = Some(norm.clone());
            norm
        } else {
            let derived = Self::resolve_twin_library_nas_folder(&cfg);
            cfg.twin_library_folder_path = Some(derived.clone());
            derived
        };

        let lib_dir = self
            .store()
            .database()
            .data_dir()
            .join("twin")
            .join("library");
        let models_dir = lib_dir.join("models");
        let catalog_path = lib_dir.join("catalog.json");
        tokio::fs::create_dir_all(&models_dir)
            .await
            .map_err(|e| DomainError::Internal(format!("create twin library dir: {e}")))?;

        let mut catalog: Vec<Value> = tokio::fs::read_to_string(&catalog_path)
            .await
            .ok()
            .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
            .unwrap_or_default();

        let mut known_hashes: HashSet<String> = HashSet::new();
        let mut local_glbs: Vec<(String, PathBuf)> = Vec::new();
        for entry in &catalog {
            if let Some(h) = entry.get("sha256").and_then(Value::as_str) {
                known_hashes.insert(h.to_ascii_lowercase());
            }
            if let Some(id) = entry.get("id").and_then(Value::as_str) {
                let p = models_dir.join(format!("{id}.glb"));
                if p.is_file() {
                    let clean_name = entry
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or(id)
                        .chars()
                        .map(|c| {
                            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                                c
                            } else {
                                '_'
                            }
                        })
                        .collect::<String>();
                    let short = &id[id.len().saturating_sub(8)..];
                    local_glbs.push((format!("{clean_name}_{short}.glb"), p));
                }
            }
        }

        let mut imported_from_nas = 0usize;
        let mut uploaded_to_nas = 0usize;
        let mut skipped_existing = 0usize;
        let mut total_remote_glbs = 0usize;

        enum GlbImportOutcome {
            Imported,
            Skipped,
            Invalid,
        }

        let mut register_imported_glb = |filename: &str, bytes: &[u8]| -> GlbImportOutcome {
            if bytes.len() < 12 || &bytes[0..4] != b"glTF" || bytes.len() > 32 * 1024 * 1024 {
                return GlbImportOutcome::Invalid;
            }
            let sha = hex::encode(Sha256::digest(bytes));
            if !known_hashes.insert(sha.clone()) {
                return GlbImportOutcome::Skipped;
            }
            let short = &sha[..8];
            let now = Utc::now();
            let id = format!("lib_{}_{}", now.format("%Y%m%dT%H%M%SZ"), short);
            let title = filename
                .trim_end_matches(".glb")
                .trim_end_matches(".GLB")
                .replace(['_', '-'], " ")
                .trim()
                .to_string();
            let name = if title.is_empty() {
                format!("NAS Scan {}", short.to_uppercase())
            } else {
                title.chars().take(80).collect()
            };
            let dest = models_dir.join(format!("{id}.glb"));
            if std::fs::write(&dest, bytes).is_err() {
                return GlbImportOutcome::Invalid;
            }
            let lower = name.to_ascii_lowercase();
            let category = if lower.contains("pumpkin")
                || lower.contains("wreath")
                || lower.contains("christmas")
                || lower.contains("tree")
            {
                "seasonal"
            } else if lower.contains("light") || lower.contains("lamp") {
                "lighting"
            } else if lower.contains("chair")
                || lower.contains("table")
                || lower.contains("sofa")
                || lower.contains("couch")
            {
                "furniture"
            } else if lower.contains("grill") || lower.contains("patio") || lower.contains("plant")
            {
                "yard"
            } else {
                "custom"
            };
            catalog.insert(
                0,
                serde_json::json!({
                    "id": id,
                    "name": name,
                    "category": category,
                    "tags": ["nas", "ios-scan"],
                    "source": "ios_scan",
                    "glb_url": format!("/api/v1/twin/library/{id}/model.glb?h={short}"),
                    "thumbnail_url": Value::Null,
                    "size_bytes": bytes.len() as u64,
                    "sha256": sha,
                    "default_scale": 1.0,
                    "created_at": now.to_rfc3339(),
                }),
            );
            GlbImportOutcome::Imported
        };

        match cfg.mode {
            NasBackupMode::SynologyDsm => {
                let password = self.decrypt_nas_password(&cfg)?;
                let client = build_http_client(cfg.accept_invalid_certs, 300)?;
                let sid = synology_login(&client, &cfg.host_url, &cfg.username, &password).await?;
                let sync_res: DomainResult<()> = async {
                    synology_ensure_folder(&client, &cfg.host_url, &sid, &target_folder).await;
                    let remote_files = synology_list_files_by_ext(
                        &client,
                        &cfg.host_url,
                        &sid,
                        &target_folder,
                        ".glb",
                    )
                    .await?;
                    let mut remote_names: HashSet<String> = remote_files
                        .iter()
                        .map(|(n, _)| n.to_ascii_lowercase())
                        .collect();

                    for (name, remote_path) in &remote_files {
                        if let Ok(bytes) =
                            synology_download_file(&client, &cfg.host_url, &sid, remote_path).await
                        {
                            match register_imported_glb(name, &bytes) {
                                GlbImportOutcome::Imported => imported_from_nas += 1,
                                GlbImportOutcome::Skipped => skipped_existing += 1,
                                GlbImportOutcome::Invalid => {}
                            }
                        }
                    }

                    for (fname, local_path) in &local_glbs {
                        if remote_names.contains(&fname.to_ascii_lowercase()) {
                            skipped_existing += 1;
                            continue;
                        }
                        if let Ok(bytes) = tokio::fs::read(local_path).await
                            && !bytes.is_empty()
                            && synology_upload_file(
                                &client,
                                &cfg.host_url,
                                &sid,
                                &target_folder,
                                fname,
                                &bytes,
                            )
                            .await
                            .is_ok()
                        {
                            remote_names.insert(fname.to_ascii_lowercase());
                            uploaded_to_nas += 1;
                        }
                    }
                    total_remote_glbs = remote_names.len();
                    Ok(())
                }
                .await;
                synology_logout(&client, &cfg.host_url, &sid).await;
                sync_res?;
            }
            NasBackupMode::LocalMount => {
                let dir = Path::new(&target_folder);
                tokio::fs::create_dir_all(dir)
                    .await
                    .map_err(|e| DomainError::Internal(format!("mkdir 3d-library folder: {e}")))?;
                let mut remote_names: HashSet<String> = HashSet::new();
                let mut entries = tokio::fs::read_dir(dir)
                    .await
                    .map_err(|e| DomainError::Internal(format!("read 3d-library folder: {e}")))?;
                while let Ok(Some(entry)) = entries.next_entry().await {
                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let Some(name) = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(str::to_string)
                    else {
                        continue;
                    };
                    if !name.to_ascii_lowercase().ends_with(".glb") {
                        continue;
                    }
                    remote_names.insert(name.to_ascii_lowercase());
                    if let Ok(bytes) = tokio::fs::read(&path).await {
                        match register_imported_glb(&name, &bytes) {
                            GlbImportOutcome::Imported => imported_from_nas += 1,
                            GlbImportOutcome::Skipped => skipped_existing += 1,
                            GlbImportOutcome::Invalid => {}
                        }
                    }
                }
                for (fname, local_path) in &local_glbs {
                    if remote_names.contains(&fname.to_ascii_lowercase()) {
                        skipped_existing += 1;
                        continue;
                    }
                    if tokio::fs::copy(local_path, dir.join(fname)).await.is_ok() {
                        remote_names.insert(fname.to_ascii_lowercase());
                        uploaded_to_nas += 1;
                    }
                }
                total_remote_glbs = remote_names.len();
            }
            NasBackupMode::Webdav => {
                let password = self.decrypt_nas_password(&cfg)?;
                let client = build_http_client(cfg.accept_invalid_certs, 90)?;
                let base_url = cfg.host_url.trim_end_matches('/');
                let folder = target_folder.trim_matches('/');
                let dir_url = if folder.is_empty() {
                    base_url.to_string()
                } else {
                    format!("{base_url}/{folder}")
                };
                if let Ok(mkcol) = reqwest::Method::from_bytes(b"MKCOL") {
                    let mut req = client.request(mkcol, &dir_url);
                    if !cfg.username.is_empty() {
                        req = req.basic_auth(&cfg.username, Some(&password));
                    }
                    let _ = req.send().await;
                }
                for (fname, local_path) in &local_glbs {
                    let Ok(bytes) = tokio::fs::read(local_path).await else {
                        continue;
                    };
                    if bytes.is_empty() {
                        continue;
                    }
                    let put_url = format!("{dir_url}/{fname}");
                    let mut req = client
                        .put(&put_url)
                        .header(reqwest::header::CONTENT_TYPE, "model/gltf-binary")
                        .body(bytes);
                    if !cfg.username.is_empty() {
                        req = req.basic_auth(&cfg.username, Some(&password));
                    }
                    if req.send().await.is_ok_and(|r| r.status().is_success()) {
                        uploaded_to_nas += 1;
                    }
                }
                total_remote_glbs = uploaded_to_nas;
            }
        }

        if imported_from_nas > 0 {
            let encoded = serde_json::to_vec_pretty(&catalog)
                .map_err(|e| DomainError::Internal(format!("encode catalog: {e}")))?;
            let tmp = lib_dir.join("catalog.json.tmp");
            let _ = tokio::fs::write(&tmp, &encoded).await;
            let _ = tokio::fs::rename(&tmp, &catalog_path).await;
        }

        let now_str = Utc::now().to_rfc3339();
        let message = format!(
            "Synced 3D Library with {target_folder}: {imported_from_nas} imported, {uploaded_to_nas} mirrored to NAS ({total_remote_glbs} total .glb on NAS)."
        );
        cfg.last_twin_library_sync_at = Some(now_str.clone());
        cfg.last_twin_library_sync_summary = Some(message.clone());
        let _ = self.store_nas_config(&cfg).await;

        Ok(NasTwinLibrarySyncResult {
            ok: true,
            folder_path: target_folder,
            imported_from_nas,
            uploaded_to_nas,
            skipped_existing,
            total_remote_glbs,
            completed_at: now_str,
            message,
        })
    }
}
