use std::path::PathBuf;

use anyhow::{Context, bail};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CliProfile {
    pub url: Option<String>,
    pub token: Option<String>,
}

pub fn cli_profile_path() -> anyhow::Result<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME")
        && !xdg.trim().is_empty()
    {
        return Ok(PathBuf::from(xdg).join("sentinel").join("cli.toml"));
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .context("could not determine HOME directory for ~/.config/sentinel/cli.toml")?;
    Ok(PathBuf::from(home)
        .join(".config")
        .join("sentinel")
        .join("cli.toml"))
}

pub fn load_cli_profile() -> CliProfile {
    let Ok(path) = cli_profile_path() else {
        return CliProfile::default();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return CliProfile::default();
    };
    toml::from_str(&raw).unwrap_or_default()
}

pub fn save_cli_profile(url: &str, token: &str) -> anyhow::Result<PathBuf> {
    let path = cli_profile_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let body = format!(
        "# Sentinel CLI connection profile (keep private)\nurl = {:?}\ntoken = {:?}\n",
        url.trim_end_matches('/'),
        token.trim(),
    );
    std::fs::write(&path, body)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}

pub fn delete_cli_profile() -> anyhow::Result<bool> {
    let path = cli_profile_path()?;
    if path.exists() {
        std::fs::remove_file(path)?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[derive(Debug, Clone)]
pub struct SentinelClient {
    base_url: String,
    token: Option<String>,
    compact: bool,
    http: reqwest::Client,
}

impl SentinelClient {
    pub fn resolve(
        url_opt: Option<&str>,
        token_opt: Option<&str>,
        compact: bool,
    ) -> anyhow::Result<Self> {
        let profile = load_cli_profile();
        let base_url = url_opt
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                std::env::var("SENTINEL_URL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or(profile.url)
            .unwrap_or_else(|| "http://127.0.0.1:8443".to_string())
            .trim_end_matches('/')
            .to_string();

        let token = token_opt
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                std::env::var("SENTINEL_TOKEN")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                std::env::var("SENTINEL_AGENT_TOKEN")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or(profile.token);

        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()?;

        Ok(Self {
            base_url,
            token,
            compact,
            http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn has_token(&self) -> bool {
        self.token.is_some()
    }

    fn require_token(&self) -> anyhow::Result<&str> {
        self.token.as_deref().ok_or_else(|| {
            anyhow::anyhow!(
                "No Sentinel API token configured. Run `sentinel auth login --url {} --token <TOKEN>` or set SENTINEL_TOKEN.",
                self.base_url
            )
        })
    }

    pub fn print_json(&self, val: &Value) -> anyhow::Result<()> {
        if self.compact {
            println!("{}", serde_json::to_string(val)?);
        } else {
            println!("{}", serde_json::to_string_pretty(val)?);
        }
        Ok(())
    }

    pub async fn get_public(&self, path: &str) -> anyhow::Result<Value> {
        let url = format!("{}{}", self.base_url, normalize_path(path));
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("failed to reach Sentinel at {url}"))?;
        parse_json_response(resp).await
    }

    pub async fn request_json(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> anyhow::Result<Value> {
        let token = self.require_token()?;
        let url = format!("{}{}", self.base_url, normalize_path(path));
        let mut req = self.http.request(method, &url).bearer_auth(token);
        if let Some(payload) = body {
            req = req.json(&payload);
        }
        let resp = req
            .send()
            .await
            .with_context(|| format!("request failed for {url}"))?;
        parse_json_response(resp).await
    }

    pub async fn get_bytes(&self, path: &str) -> anyhow::Result<(String, Vec<u8>)> {
        let token = self.require_token()?;
        let url = format!("{}{}", self.base_url, normalize_path(path));
        let resp = self
            .http
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .with_context(|| format!("request failed for {url}"))?;
        let status = resp.status();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = resp.bytes().await?.to_vec();
        if !status.is_success() {
            let msg = String::from_utf8_lossy(&bytes);
            bail!("HTTP {status}: {msg}");
        }
        Ok((content_type, bytes))
    }

    /// Resolves either a UUID or a case-insensitive resource display name to its UUID string.
    pub async fn resolve_resource_id(&self, id_or_name: &str) -> anyhow::Result<String> {
        let trimmed = id_or_name.trim();
        if Uuid::parse_str(trimmed).is_ok() {
            return Ok(trimmed.to_string());
        }
        let resources = self
            .request_json(Method::GET, "/api/v1/resources", None)
            .await?;
        let list = resources
            .as_array()
            .context("expected array from /api/v1/resources")?;
        let needle = trimmed.to_lowercase();

        // Exact case-insensitive match first
        let exact: Vec<&Value> = list
            .iter()
            .filter(|r| {
                r.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.to_lowercase() == needle)
            })
            .collect();
        if exact.len() == 1
            && let Some(id) = exact[0].get("id").and_then(Value::as_str)
        {
            return Ok(id.to_string());
        }

        // Substring match fallback
        let partial: Vec<&Value> = list
            .iter()
            .filter(|r| {
                r.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.to_lowercase().contains(&needle))
            })
            .collect();
        if partial.len() == 1
            && let Some(id) = partial[0].get("id").and_then(Value::as_str)
        {
            return Ok(id.to_string());
        }
        if partial.len() > 1 {
            let names: Vec<String> = partial
                .iter()
                .filter_map(|r| {
                    Some(format!(
                        "{} ({})",
                        r.get("name")?.as_str()?,
                        r.get("id")?.as_str()?
                    ))
                })
                .collect();
            bail!(
                "ambiguous resource name '{trimmed}'; matches: {}",
                names.join(", ")
            );
        }
        bail!(
            "resource '{trimmed}' not found (run `sentinel resources list` to see available devices)"
        );
    }

    pub async fn execute_command(
        &self,
        command_name: &str,
        resource_id_or_name: Option<&str>,
        input: Value,
        confirm_token: Option<&str>,
        auto_confirm: bool,
    ) -> anyhow::Result<Value> {
        let resolved_resource = match resource_id_or_name {
            Some(r) => Some(self.resolve_resource_id(r).await?),
            None => None,
        };
        let payload = json!({
            "command_name": command_name,
            "resource_id": resolved_resource,
            "input": input,
            "confirmation_token": confirm_token,
        });
        let first = self
            .request_json(Method::POST, "/api/v1/commands/execute", Some(payload))
            .await?;

        // Two-phase confirmation support when `--yes` is explicitly passed
        let status_str = first
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if auto_confirm
            && confirm_token.is_none()
            && status_str == "awaiting_confirmation"
            && let Some(tok) = first.get("confirmation_token").and_then(Value::as_str)
        {
            let second_payload = json!({
                "command_name": command_name,
                "resource_id": resolved_resource,
                "input": input,
                "confirmation_token": tok,
            });
            return self
                .request_json(
                    Method::POST,
                    "/api/v1/commands/execute",
                    Some(second_payload),
                )
                .await;
        }
        Ok(first)
    }
}

fn normalize_path(path: &str) -> String {
    if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    }
}

async fn parse_json_response(resp: reqwest::Response) -> anyhow::Result<Value> {
    let status = resp.status();
    let text = resp.text().await?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));
    if !status.is_success() {
        let msg = parsed
            .get("message")
            .or_else(|| parsed.get("error"))
            .and_then(Value::as_str)
            .unwrap_or(&text);
        bail!("HTTP {status}: {msg}");
    }
    Ok(parsed)
}
