use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use serde_json::{Value, json};

use sentinel_application::{
    BackupRestoreDrillReport, CreatedToken, HomelabPulseConfig, HomelabPulseResponse,
    HouseholdMemberSummary, NasBackupConfigView, NasBackupRunResult, NasBackupTestResult,
    PowerCyclePoeRequest, PowerCyclePoeResponse, SaveHouseholdMemberRequest, SaveNasBackupRequest,
    SecurityPosture, SystemDiagnostics, UpdateResourceAssignmentRequest,
};
use sentinel_core::{AccessTokenSummary, Resource, ResourceId, TokenId};

use crate::{
    ApiError, ApiState, ArchitectureTopologyDto, BackupResponse, CreateTokenRequest,
    SetPreferenceRequest, SetTrustStateRequest, authenticate,
};

#[utoipa::path(get, path = "/api/v1/tokens", responses((status = 200, body = Vec<AccessTokenSummary>)))]
pub(crate) async fn list_tokens(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AccessTokenSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_access_tokens(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/tokens", request_body = CreateTokenRequest, responses((status = 201, body = CreatedToken)))]
pub(crate) async fn create_token(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateTokenRequest>,
) -> Result<(StatusCode, Json<CreatedToken>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_access_token(
            &actor,
            req.name,
            req.agent_type,
            req.scopes,
            req.expires_in_days,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(delete, path = "/api/v1/tokens/{id}", params(("id" = TokenId, Path)), responses((status = 204)))]
pub(crate) async fn revoke_token(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<TokenId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .revoke_access_token(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/resources/{id}/trust", params(("id" = ResourceId, Path)), request_body = SetTrustStateRequest, responses((status = 200, body = Resource)))]
pub(crate) async fn update_resource_trust_state(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Json(req): Json<SetTrustStateRequest>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .set_resource_trust_state(&actor, id, req.trust_state)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(put, path = "/api/v1/resources/{id}/assignment", params(("id" = ResourceId, Path)), request_body = UpdateResourceAssignmentRequest, responses((status = 200, body = Resource)))]
pub(crate) async fn update_resource_assignment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Json(req): Json<UpdateResourceAssignmentRequest>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_resource_assignment(&actor, id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(get, path = "/api/v1/household/members", responses((status = 200, body = [HouseholdMemberSummary])))]
pub(crate) async fn list_household_members(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HouseholdMemberSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let members = state
        .app
        .list_household_members(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(members))
}

#[utoipa::path(post, path = "/api/v1/household/members", request_body = SaveHouseholdMemberRequest, responses((status = 200, body = HouseholdMemberSummary)))]
pub(crate) async fn create_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveHouseholdMemberRequest>,
) -> Result<Json<HouseholdMemberSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_household_member(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(created))
}

#[utoipa::path(put, path = "/api/v1/household/members/{id}", params(("id" = String, Path)), request_body = SaveHouseholdMemberRequest, responses((status = 200, body = HouseholdMemberSummary)))]
pub(crate) async fn update_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<SaveHouseholdMemberRequest>,
) -> Result<Json<HouseholdMemberSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_household_member(&actor, &id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(delete, path = "/api/v1/household/members/{id}", params(("id" = String, Path)), responses((status = 200, body = Value)))]
pub(crate) async fn delete_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_household_member(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": deleted })))
}

#[utoipa::path(get, path = "/api/v1/security/posture", responses((status = 200, body = SecurityPosture)))]
pub(crate) async fn get_security_posture(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<SecurityPosture>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let posture = state
        .app
        .security_posture(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(posture))
}

#[utoipa::path(get, path = "/api/v1/system/diagnostics", responses((status = 200, body = SystemDiagnostics)))]
pub(crate) async fn get_system_diagnostics(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<SystemDiagnostics>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let diag = state
        .app
        .system_diagnostics(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(diag))
}

#[utoipa::path(get, path = "/api/v1/system/architecture", responses((status = 200, body = ArchitectureTopologyDto)))]
pub(crate) async fn get_system_architecture(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<ArchitectureTopologyDto>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let topo = state
        .app
        .architecture_topology(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(topo.into()))
}

#[utoipa::path(post, path = "/api/v1/system/backup", responses((status = 200, body = BackupResponse)))]
pub(crate) async fn post_system_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BackupResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (path, size_bytes) = state
        .app
        .create_backup(&actor, state.backup_dir.clone())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(BackupResponse {
        path: path.to_string_lossy().to_string(),
        size_bytes,
    }))
}

pub(crate) async fn post_system_backup_verify(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BackupRestoreDrillReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = state
        .app
        .run_backup_restore_drill(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(report))
}

pub(crate) async fn get_homelab_pulse(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HomelabPulseResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let pulse = state
        .app
        .get_homelab_pulse(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(pulse))
}

pub(crate) async fn get_homelab_pulse_config(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HomelabPulseConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .get_homelab_pulse_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(cfg))
}

pub(crate) async fn put_homelab_pulse_config(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<HomelabPulseConfig>,
) -> Result<Json<HomelabPulseConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .save_homelab_pulse_config(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(cfg))
}

pub(crate) async fn post_poe_power_cycle(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<PowerCyclePoeRequest>,
) -> Result<Json<PowerCyclePoeResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let resp = state
        .app
        .power_cycle_poe_port(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

pub(crate) async fn get_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<NasBackupConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .get_nas_backup_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

pub(crate) async fn put_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveNasBackupRequest>,
) -> Result<Json<NasBackupConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .save_nas_backup_config(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

pub(crate) async fn delete_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_nas_backup_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true })))
}

pub(crate) async fn post_nas_backup_test(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<SaveNasBackupRequest>>,
) -> Result<Json<NasBackupTestResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .test_nas_backup_connection(&actor, body.map(|Json(req)| req))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

pub(crate) async fn post_nas_backup_run(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<NasBackupRunResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .run_nas_backup_now(&actor, None)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[utoipa::path(get, path = "/api/v1/preferences", responses((status = 200, body = BTreeMap<String, Value>)))]
pub(crate) async fn list_preferences(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BTreeMap<String, Value>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let prefs = state
        .app
        .list_preferences(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(prefs))
}

pub(crate) async fn get_preference_by_key(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let val = state
        .app
        .get_preference_or_default(&actor, &key)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(val))
}

#[utoipa::path(put, path = "/api/v1/preferences/{key}", params(("key" = String, Path)), request_body = SetPreferenceRequest, responses((status = 200)))]
pub(crate) async fn put_preference(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(key): Path<String>,
    Json(req): Json<SetPreferenceRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .set_preference(&actor, key.clone(), req.value.clone())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"key": key, "value": req.value})))
}

const DEFAULT_UPDATE_REPO: &str = "mfmiller-supply-co/sentinel";
const DEFAULT_UPDATE_CHANNEL: &str = "rolling-main";

fn find_updater_binary() -> Option<std::path::PathBuf> {
    if let Ok(explicit) = std::env::var("SENTINEL_UPDATER_BIN") {
        let p = std::path::PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let user_bin = std::path::PathBuf::from(home).join(".local/bin/sentinel-update");
        if user_bin.is_file() {
            return Some(user_bin);
        }
    }
    let sys_bin = std::path::PathBuf::from("/usr/local/bin/sentinel-update");
    if sys_bin.is_file() {
        return Some(sys_bin);
    }
    None
}

fn current_short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

pub(crate) async fn get_system_update_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(sentinel_core::PermissionScope::Admin) {
        return Err(ApiError::from_domain(
            sentinel_core::DomainError::Forbidden("Admin scope required".into()),
            corr,
        ));
    }

    let current_sha = option_env!("SENTINEL_BUILD_SHA").unwrap_or("dev");
    let current_built_at = option_env!("SENTINEL_BUILD_TIME").unwrap_or("");
    let repo = std::env::var("SENTINEL_REPO").unwrap_or_else(|_| DEFAULT_UPDATE_REPO.to_string());
    let channel =
        std::env::var("SENTINEL_CHANNEL").unwrap_or_else(|_| DEFAULT_UPDATE_CHANNEL.to_string());
    let manifest_url = format!("https://github.com/{repo}/releases/download/{channel}/latest.json");

    let updater_path = find_updater_binary();
    let updater_configured = updater_path.is_some();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("SentinelHomeHub/1.0")
        .build();

    let (latest_sha, latest_short_sha, latest_built_at, latest_message, check_error) = match client
    {
        Ok(c) => match c.get(&manifest_url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(v) => {
                    let sha = v.get("sha").and_then(Value::as_str).map(ToOwned::to_owned);
                    let short_sha = v
                        .get("short_sha")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned)
                        .or_else(|| sha.as_deref().map(current_short_sha));
                    let built_at = v
                        .get("built_at")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    let message = v
                        .get("commit_message")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    (sha, short_sha, built_at, message, None)
                }
                Err(err) => (
                    None,
                    None,
                    None,
                    None,
                    Some(format!("Invalid manifest: {err}")),
                ),
            },
            Ok(resp) => (
                None,
                None,
                None,
                None,
                Some(format!(
                    "No rolling build published yet (HTTP {})",
                    resp.status()
                )),
            ),
            Err(err) => (None, None, None, None, Some(format!("Check failed: {err}"))),
        },
        Err(err) => (
            None,
            None,
            None,
            None,
            Some(format!("HTTP client error: {err}")),
        ),
    };

    let update_available = match (&latest_sha, current_sha) {
        (Some(latest), cur) if !latest.is_empty() && cur != "dev" => {
            !latest.starts_with(cur) && !cur.starts_with(latest.as_str())
        }
        (Some(latest), _) if !latest.is_empty() => true,
        _ => false,
    };

    Ok(Json(json!({
        "channel": channel,
        "repo": repo,
        "current_version": env!("CARGO_PKG_VERSION"),
        "current_sha": current_sha,
        "current_short_sha": current_short_sha(current_sha),
        "current_built_at": if current_built_at.is_empty() { Value::Null } else { Value::String(current_built_at.to_string()) },
        "latest_sha": latest_sha,
        "latest_short_sha": latest_short_sha,
        "latest_built_at": latest_built_at,
        "latest_message": latest_message,
        "update_available": update_available,
        "updater_configured": updater_configured,
        "check_error": check_error,
    })))
}

pub(crate) async fn post_system_update_apply(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(sentinel_core::PermissionScope::Admin) {
        return Err(ApiError::from_domain(
            sentinel_core::DomainError::Forbidden("Admin scope required".into()),
            corr,
        ));
    }

    let Some(updater) = find_updater_binary() else {
        return Err(ApiError::from_domain(
            sentinel_core::DomainError::Validation(
                "Auto-updater is not installed on this host yet. Run setup-auto-update.sh once on the host.".into(),
            ),
            corr,
        ));
    };

    let updater_str = updater.to_string_lossy().to_string();

    // Trigger via systemd-run --user so the updater runs in its own cgroup and survives
    // `systemctl --user restart sentinel`; fall back to a detached background shell if unavailable.
    let started_via_systemd = tokio::process::Command::new("systemd-run")
        .args([
            "--user",
            "--no-block",
            "--on-active=1",
            "--unit=sentinel-manual-update",
            &updater_str,
            "--force",
        ])
        .status()
        .await
        .is_ok_and(|s| s.success());

    if !started_via_systemd {
        let _ = std::process::Command::new("sh")
            .arg("-c")
            .arg("sleep 1 && exec \"$1\" --force >/dev/null 2>&1")
            .arg("sentinel-update-launcher")
            .arg(&updater_str)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }

    Ok((
        StatusCode::ACCEPTED,
        Json(json!({
            "started": true,
            "message": "Update started — Sentinel will download, verify, and restart automatically.",
        })),
    ))
}
