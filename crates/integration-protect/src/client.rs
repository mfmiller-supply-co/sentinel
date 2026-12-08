use std::time::Duration;

use reqwest::header::{ACCEPT, HeaderMap, HeaderValue};
use sentinel_integrations::{
    CameraTimelineEvent, DetectedObjectBox, IntegrationError, IntegrationResult,
};
use serde_json::{Value, json};

use crate::models::{
    ProtectBootstrap, ProtectCamera, ProtectChime, ProtectConfig, ProtectLight, ProtectNvr,
    ProtectRtspStreams, ProtectSensor, ProtectTalkbackSession,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtectAuthMode {
    ApiKey,
    LocalSession,
}

pub struct ProtectClient {
    base_url: String,
    mode: ProtectAuthMode,
    api_key: Option<String>,
    csrf_token: Option<String>,
    http: reqwest::Client,
}

impl ProtectClient {
    pub async fn connect(config: &ProtectConfig) -> IntegrationResult<Self> {
        let base_url = config.host.trim_end_matches('/').to_string();
        let timeout = Duration::from_millis(config.timeout_ms.max(1000));

        let has_user_pass = config
            .username
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty())
            && config.password.as_deref().is_some_and(|p| !p.is_empty());

        if has_user_pass {
            let mut headers = HeaderMap::new();
            headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
            let http = reqwest::Client::builder()
                .default_headers(headers)
                .cookie_store(true)
                .danger_accept_invalid_certs(config.accept_invalid_certs)
                .timeout(timeout)
                .build()
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

            let resp = http
                .post(format!("{base_url}/api/auth/login"))
                .json(&json!({
                    "username": config.username.as_deref().unwrap_or_default().trim(),
                    "password": config.password.as_deref().unwrap_or_default(),
                    "rememberMe": true,
                    "token": "",
                }))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

            let status = resp.status();
            let csrf = resp
                .headers()
                .get("x-updated-csrf-token")
                .or_else(|| resp.headers().get("x-csrf-token"))
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);

            if status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                return Err(IntegrationError::AuthFailed(
                    "Invalid local UniFi OS username or password (make sure this is a local non-2FA admin account)".into(),
                ));
            }
            if !status.is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(IntegrationError::AuthFailed(format!(
                    "UniFi OS login failed (HTTP {status}): {body}"
                )));
            }

            return Ok(Self {
                base_url,
                mode: ProtectAuthMode::LocalSession,
                api_key: None,
                csrf_token: csrf,
                http,
            });
        }

        let api_key = config
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .ok_or_else(|| {
                IntegrationError::InvalidConfig(
                    "provide either local username+password or a local Integration API key".into(),
                )
            })?
            .to_string();

        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        let key_val = HeaderValue::from_str(&api_key)
            .map_err(|_| IntegrationError::InvalidConfig("invalid api_key header value".into()))?;
        headers.insert("X-API-Key", key_val);

        let http = reqwest::Client::builder()
            .default_headers(headers)
            .danger_accept_invalid_certs(config.accept_invalid_certs)
            .timeout(timeout)
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        Ok(Self {
            base_url,
            mode: ProtectAuthMode::ApiKey,
            api_key: Some(api_key),
            csrf_token: None,
            http,
        })
    }

    #[must_use]
    pub fn mode(&self) -> ProtectAuthMode {
        self.mode
    }

    fn v1_url(&self, path: &str) -> String {
        format!(
            "{}/proxy/protect/integration/v1/{}",
            self.base_url,
            path.trim_start_matches('/')
        )
    }

    fn local_api_url(&self, path: &str) -> String {
        format!(
            "{}/proxy/protect/api/{}",
            self.base_url,
            path.trim_start_matches('/')
        )
    }

    #[must_use]
    pub fn events_ws_url(&self) -> String {
        let ws_base = if let Some(rest) = self.base_url.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = self.base_url.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            format!("wss://{}", self.base_url)
        };
        format!("{ws_base}/proxy/protect/integration/v1/subscribe/events")
    }

    #[must_use]
    pub fn api_key(&self) -> Option<&str> {
        self.api_key.as_deref()
    }

    async fn get_json<T: serde::de::DeserializeOwned>(&self, url: String) -> IntegrationResult<T> {
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "HTTP {status} from UniFi Protect"
            )));
        }
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!("HTTP {status}: {body}")));
        }
        resp.json::<T>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("invalid JSON from Protect: {e}")))
    }

    pub async fn fetch_bootstrap(&self) -> IntegrationResult<ProtectBootstrap> {
        match self.mode {
            ProtectAuthMode::LocalSession => self.get_json(self.local_api_url("bootstrap")).await,
            ProtectAuthMode::ApiKey => {
                let nvr = self.get_nvr().await.ok();
                let cameras = self.list_cameras().await?;
                let lights = self.list_lights().await.unwrap_or_default();
                let sensors = self.list_sensors().await.unwrap_or_default();
                let chimes = self.list_chimes().await.unwrap_or_default();
                Ok(ProtectBootstrap {
                    nvr,
                    cameras,
                    lights,
                    sensors,
                    chimes,
                })
            }
        }
    }

    pub async fn get_nvr(&self) -> IntegrationResult<ProtectNvr> {
        self.get_json(self.v1_url("nvr")).await
    }

    pub async fn list_cameras(&self) -> IntegrationResult<Vec<ProtectCamera>> {
        self.get_json(self.v1_url("cameras")).await
    }

    pub async fn list_lights(&self) -> IntegrationResult<Vec<ProtectLight>> {
        self.get_json(self.v1_url("lights")).await
    }

    pub async fn list_sensors(&self) -> IntegrationResult<Vec<ProtectSensor>> {
        self.get_json(self.v1_url("sensors")).await
    }

    pub async fn list_chimes(&self) -> IntegrationResult<Vec<ProtectChime>> {
        self.get_json(self.v1_url("chimes")).await
    }

    pub async fn patch_camera(&self, camera_id: &str, patch: Value) -> IntegrationResult<Value> {
        self.patch_json(&format!("cameras/{camera_id}"), patch)
            .await
    }

    pub async fn patch_light(&self, light_id: &str, patch: Value) -> IntegrationResult<Value> {
        self.patch_json(&format!("lights/{light_id}"), patch).await
    }

    pub async fn patch_chime(&self, chime_id: &str, patch: Value) -> IntegrationResult<Value> {
        self.patch_json(&format!("chimes/{chime_id}"), patch).await
    }

    pub async fn set_lcd_message(
        &self,
        camera_id: &str,
        message_type: &str,
        text: Option<&str>,
        duration_minutes: Option<u64>,
    ) -> IntegrationResult<Value> {
        let normalized_type = message_type.trim().to_ascii_uppercase();
        let clean_text = text.map(|t| t.trim().chars().take(30).collect::<String>());
        let reset_at_ms = duration_minutes
            .filter(|&m| m > 0)
            .map(|m| chrono::Utc::now().timestamp_millis() + (m as i64) * 60_000);

        let payload = match self.mode {
            ProtectAuthMode::LocalSession => {
                if normalized_type == "RESET" {
                    json!({ "lcdMessage": {} })
                } else if normalized_type == "LEAVE_PACKAGE_AT_DOOR"
                    || normalized_type == "DO_NOT_DISTURB"
                {
                    json!({
                        "lcdMessage": {
                            "type": normalized_type,
                            "resetAt": reset_at_ms,
                        }
                    })
                } else {
                    let msg_text = clean_text
                        .filter(|t| !t.is_empty())
                        .unwrap_or_else(|| "Welcome".to_string());
                    json!({
                        "lcdMessage": {
                            "type": "CUSTOM_MESSAGE",
                            "text": msg_text,
                            "resetAt": reset_at_ms,
                        }
                    })
                }
            }
            ProtectAuthMode::ApiKey => {
                if normalized_type == "RESET" {
                    json!({ "lcdMessage": { "type": "RESET" } })
                } else {
                    let mut obj = serde_json::Map::new();
                    if normalized_type == "LEAVE_PACKAGE_AT_DOOR"
                        || normalized_type == "DO_NOT_DISTURB"
                    {
                        obj.insert("type".into(), json!(normalized_type));
                    } else {
                        let msg_text = clean_text
                            .filter(|t| !t.is_empty())
                            .unwrap_or_else(|| "Welcome".to_string());
                        obj.insert("type".into(), json!("CUSTOM_MESSAGE"));
                        obj.insert("text".into(), json!(msg_text));
                    }
                    if let Some(mins) = duration_minutes.filter(|&m| m > 0) {
                        obj.insert("duration".into(), json!(mins * 60));
                    }
                    json!({ "lcdMessage": Value::Object(obj) })
                }
            }
        };

        self.patch_camera(camera_id, payload).await
    }

    pub async fn create_talkback_session(
        &self,
        camera_id: &str,
    ) -> IntegrationResult<ProtectTalkbackSession> {
        let url = match self.mode {
            ProtectAuthMode::LocalSession => {
                self.local_api_url(&format!("cameras/{camera_id}/talkback-session"))
            }
            ProtectAuthMode::ApiKey => {
                return Err(IntegrationError::UnsupportedCommand(
                    "Doorbell speaker talkback requires local UniFi OS username/password session auth"
                        .into(),
                ));
            }
        };
        let mut req = self.http.post(url).json(&json!({}));
        if let Some(ref csrf) = self.csrf_token {
            req = req.header("X-CSRF-Token", csrf);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "talkback-session returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "talkback-session failed ({status}): {text}"
            )));
        }
        resp.json::<ProtectTalkbackSession>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("invalid talkback session JSON: {e}")))
    }

    async fn patch_json(&self, path: &str, body: Value) -> IntegrationResult<Value> {
        let url = match self.mode {
            ProtectAuthMode::ApiKey => self.v1_url(path),
            ProtectAuthMode::LocalSession => self.local_api_url(path),
        };
        let mut req = self.http.patch(url).json(&body);
        if let Some(ref csrf) = self.csrf_token {
            req = req.header("X-CSRF-Token", csrf);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "PATCH {path} failed ({status}): {text}"
            )));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))
    }

    pub async fn fetch_camera_snapshot(&self, camera_id: &str) -> IntegrationResult<Vec<u8>> {
        let primary_url = match self.mode {
            ProtectAuthMode::ApiKey => self.v1_url(&format!("cameras/{camera_id}/snapshot")),
            ProtectAuthMode::LocalSession => {
                // Request a live frame with a tight 3.5s deadline; if the NVR or Wi-Fi
                // camera is briefly busy, immediately fall back to Protect's instant
                // cached snapshot endpoint so UI tiles never stall for 10s or 502.
                self.local_api_url(&format!(
                    "cameras/{camera_id}/snapshot?w=960&h=540&force=true"
                ))
            }
        };
        let primary_res = self
            .http
            .get(&primary_url)
            .timeout(Duration::from_millis(3500))
            .send()
            .await;

        let need_fallback = match &primary_res {
            Ok(resp) => {
                let s = resp.status();
                self.mode == ProtectAuthMode::LocalSession
                    && !s.is_success()
                    && s != reqwest::StatusCode::UNAUTHORIZED
                    && s != reqwest::StatusCode::FORBIDDEN
            }
            Err(_) => self.mode == ProtectAuthMode::LocalSession,
        };

        let resp = if need_fallback {
            let fallback_url =
                self.local_api_url(&format!("cameras/{camera_id}/snapshot?w=960&h=540"));
            self.http
                .get(fallback_url)
                .timeout(Duration::from_secs(4))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
        } else {
            primary_res.map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
        };

        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "snapshot returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "snapshot failed with HTTP {status}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        if bytes.is_empty() {
            return Err(IntegrationError::Upstream(
                "snapshot returned empty image body".into(),
            ));
        }
        Ok(bytes.to_vec())
    }

    pub async fn fetch_camera_package_snapshot(
        &self,
        camera_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        let primary_url = match self.mode {
            ProtectAuthMode::ApiKey => {
                self.v1_url(&format!("cameras/{camera_id}/package-snapshot"))
            }
            ProtectAuthMode::LocalSession => self.local_api_url(&format!(
                "cameras/{camera_id}/package-snapshot?w=800&h=600&force=true"
            )),
        };
        let primary_res = self
            .http
            .get(&primary_url)
            .timeout(Duration::from_millis(3500))
            .send()
            .await;

        let need_fallback = match &primary_res {
            Ok(resp) => {
                let s = resp.status();
                self.mode == ProtectAuthMode::LocalSession
                    && !s.is_success()
                    && s != reqwest::StatusCode::UNAUTHORIZED
                    && s != reqwest::StatusCode::FORBIDDEN
            }
            Err(_) => self.mode == ProtectAuthMode::LocalSession,
        };

        let resp = if need_fallback {
            let fallback_url =
                self.local_api_url(&format!("cameras/{camera_id}/package-snapshot?w=800&h=600"));
            self.http
                .get(fallback_url)
                .timeout(Duration::from_secs(4))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
        } else {
            primary_res.map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
        };

        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "package snapshot returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "package snapshot failed with HTTP {status}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        if bytes.is_empty() {
            return Err(IntegrationError::Upstream(
                "package snapshot returned empty image body".into(),
            ));
        }
        Ok(bytes.to_vec())
    }

    pub async fn resolve_camera_package_rtsp_url(
        &self,
        camera_id: &str,
    ) -> IntegrationResult<String> {
        match self.mode {
            ProtectAuthMode::ApiKey => {
                let mut req = self
                    .http
                    .post(self.v1_url(&format!("cameras/{camera_id}/rtsps-stream")))
                    .json(&json!({"qualities": ["package"]}));
                if let Some(ref csrf) = self.csrf_token {
                    req = req.header("X-CSRF-Token", csrf);
                }
                let resp = req
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                if resp.status().is_success()
                    && let Ok(streams) = resp.json::<ProtectRtspStreams>().await
                    && let Some(pkg) = streams.package
                {
                    return Ok(pkg);
                }
                Err(IntegrationError::Upstream(
                    "package camera RTSP stream not available via Integration API key".into(),
                ))
            }
            ProtectAuthMode::LocalSession => {
                let boot = self.fetch_bootstrap().await?;
                let rtsp_port = boot
                    .nvr
                    .as_ref()
                    .and_then(|n| n.ports.as_ref())
                    .and_then(|p| p.rtsp)
                    .unwrap_or(7447);
                let host = self
                    .base_url
                    .trim_start_matches("https://")
                    .trim_start_matches("http://")
                    .split(':')
                    .next()
                    .unwrap_or("127.0.0.1")
                    .trim_end_matches('/');

                let cam = boot
                    .cameras
                    .iter()
                    .find(|c| c.id == camera_id)
                    .ok_or_else(|| {
                        IntegrationError::Upstream(format!("camera {camera_id} not in bootstrap"))
                    })?;

                let is_package_ch =
                    |name: &str, id: u8| id == 3 || name.to_ascii_lowercase().contains("package");

                if let Some(ch) = cam.channels.iter().find(|c| {
                    is_package_ch(&c.name, c.id)
                        && c.is_rtsp_enabled
                        && c.rtsp_alias.as_deref().is_some_and(|a| !a.is_empty())
                }) && let Some(alias) = ch.rtsp_alias.as_deref()
                {
                    return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                }

                // Strategy 1: Protect local rtsps-stream endpoint for package quality
                let mut rtsps_req = self
                    .http
                    .post(self.local_api_url(&format!("cameras/{camera_id}/rtsps-stream")))
                    .json(&json!({"qualities": ["package"]}));
                if let Some(ref csrf) = self.csrf_token {
                    rtsps_req = rtsps_req.header("X-CSRF-Token", csrf);
                }
                if let Ok(resp) = rtsps_req.send().await
                    && resp.status().is_success()
                    && let Ok(streams) = resp.json::<ProtectRtspStreams>().await
                    && let Some(raw_url) = streams.package
                {
                    return Ok(normalize_protect_rtsp_url(&raw_url, host, rtsp_port));
                }

                // Strategy 2: PATCH camera channels to enable RTSP on the package channel
                let raw_cam: Value = self
                    .get_json(self.local_api_url(&format!("cameras/{camera_id}")))
                    .await?;
                if let Some(mut channels_arr) =
                    raw_cam.get("channels").and_then(Value::as_array).cloned()
                {
                    let target_idx = channels_arr.iter().position(|c| {
                        let id = c.get("id").and_then(Value::as_u64).unwrap_or(0);
                        let name = c.get("name").and_then(Value::as_str).unwrap_or("");
                        id == 3 || name.to_ascii_lowercase().contains("package")
                    });
                    if let Some(idx) = target_idx {
                        if let Some(ch_obj) =
                            channels_arr.get_mut(idx).and_then(Value::as_object_mut)
                        {
                            ch_obj.insert("isRtspEnabled".into(), json!(true));
                            ch_obj.remove("rtspAlias");
                        }
                        let updated = self
                            .patch_camera(camera_id, json!({ "channels": channels_arr }))
                            .await?;
                        let extract_pkg = |doc: &Value| -> Option<String> {
                            doc.get("channels")?.as_array()?.iter().find_map(|c| {
                                let id = c.get("id").and_then(Value::as_u64).unwrap_or(0);
                                let name = c.get("name").and_then(Value::as_str).unwrap_or("");
                                if (id == 3 || name.to_ascii_lowercase().contains("package"))
                                    && c.get("isRtspEnabled").and_then(Value::as_bool) == Some(true)
                                {
                                    c.get("rtspAlias")
                                        .and_then(Value::as_str)
                                        .filter(|s| !s.is_empty())
                                        .map(str::to_string)
                                } else {
                                    None
                                }
                            })
                        };
                        if let Some(alias) = extract_pkg(&updated) {
                            return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                        }
                        tokio::time::sleep(Duration::from_millis(400)).await;
                        let refreshed: Value = self
                            .get_json(self.local_api_url(&format!("cameras/{camera_id}")))
                            .await?;
                        if let Some(alias) = extract_pkg(&refreshed) {
                            return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                        }
                    }
                }

                Err(IntegrationError::Upstream(format!(
                    "no package camera RTSP channel available for camera {camera_id}"
                )))
            }
        }
    }

    pub async fn resolve_camera_rtsp_url(&self, camera_id: &str) -> IntegrationResult<String> {
        match self.mode {
            ProtectAuthMode::ApiKey => {
                let streams = self.create_rtsp_streams(camera_id).await?;
                streams
                    .medium
                    .or(streams.high)
                    .or(streams.low)
                    .ok_or_else(|| {
                        IntegrationError::Upstream("no RTSP URL returned by Protect".into())
                    })
            }
            ProtectAuthMode::LocalSession => {
                let boot = self.fetch_bootstrap().await?;
                let rtsp_port = boot
                    .nvr
                    .as_ref()
                    .and_then(|n| n.ports.as_ref())
                    .and_then(|p| p.rtsp)
                    .unwrap_or(7447);
                let host = self
                    .base_url
                    .trim_start_matches("https://")
                    .trim_start_matches("http://")
                    .split(':')
                    .next()
                    .unwrap_or("127.0.0.1")
                    .trim_end_matches('/');

                let cam = boot
                    .cameras
                    .iter()
                    .find(|c| c.id == camera_id)
                    .ok_or_else(|| {
                        IntegrationError::Upstream(format!("camera {camera_id} not in bootstrap"))
                    })?;

                // Always prefer channel 0 (High) — if channel 0 is already enabled, use it immediately;
                // otherwise auto-enable channel 0 via PATCH so cameras don't stay stuck on Medium.
                if let Some(ch) = cam.channels.iter().find(|c| {
                    c.id == 0
                        && c.is_rtsp_enabled
                        && c.rtsp_alias.as_deref().is_some_and(|a| !a.is_empty())
                }) && let Some(alias) = ch.rtsp_alias.as_deref()
                {
                    tracing::info!(
                        camera_id,
                        channel_id = ch.id,
                        channel_name = %ch.name,
                        width = ch.width,
                        height = ch.height,
                        fps = ch.fps,
                        "Resolved existing Protect High RTSP channel"
                    );
                    return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                }

                let fallback_alias = cam
                    .channels
                    .iter()
                    .find(|c| {
                        c.is_rtsp_enabled && c.rtsp_alias.as_deref().is_some_and(|a| !a.is_empty())
                    })
                    .and_then(|c| c.rtsp_alias.clone());

                tracing::info!(
                    camera_id,
                    channels = ?cam.channels.iter().map(|c| (c.id, &c.name, c.is_rtsp_enabled, c.rtsp_alias.is_some())).collect::<Vec<_>>(),
                    "High (channel 0) RTSP not yet enabled; provisioning High channel via Protect local API"
                );

                // Strategy 1: Protect 4.x/5.x/6.x local rtsps-stream endpoint (prefer High quality)
                let mut rtsps_req = self
                    .http
                    .post(self.local_api_url(&format!("cameras/{camera_id}/rtsps-stream")))
                    .json(&json!({"qualities": ["high", "medium", "low"]}));
                if let Some(ref csrf) = self.csrf_token {
                    rtsps_req = rtsps_req.header("X-CSRF-Token", csrf);
                }
                if let Ok(resp) = rtsps_req.send().await
                    && resp.status().is_success()
                    && let Ok(streams) = resp.json::<ProtectRtspStreams>().await
                    && let Some(raw_url) = streams.high.or(streams.medium).or(streams.low)
                {
                    let clean_url = normalize_protect_rtsp_url(&raw_url, host, rtsp_port);
                    tracing::info!(
                        camera_id,
                        "Provisioned Protect High stream via rtsps-stream"
                    );
                    return Ok(clean_url);
                }

                // Strategy 2: PATCH camera channels with isRtspEnabled=true on High (0)
                let raw_cam: Value = self
                    .get_json(self.local_api_url(&format!("cameras/{camera_id}")))
                    .await?;
                if let Some(mut channels_arr) =
                    raw_cam.get("channels").and_then(Value::as_array).cloned()
                {
                    let target_idx = channels_arr
                        .iter()
                        .position(|c| c.get("id").and_then(Value::as_u64) == Some(0))
                        .unwrap_or(0);
                    if let Some(ch_obj) = channels_arr
                        .get_mut(target_idx)
                        .and_then(Value::as_object_mut)
                    {
                        ch_obj.insert("isRtspEnabled".into(), json!(true));
                        ch_obj.remove("rtspAlias");
                    }
                    let updated = self
                        .patch_camera(camera_id, json!({ "channels": channels_arr }))
                        .await?;
                    let extract_high_or_any = |doc: &Value| -> Option<String> {
                        let arr = doc.get("channels").and_then(Value::as_array)?;
                        for preferred in [0u64, 1, 2] {
                            if let Some(alias) = arr.iter().find_map(|c| {
                                if c.get("id").and_then(Value::as_u64) == Some(preferred)
                                    && c.get("isRtspEnabled").and_then(Value::as_bool) == Some(true)
                                {
                                    c.get("rtspAlias")
                                        .and_then(Value::as_str)
                                        .filter(|s| !s.is_empty())
                                        .map(str::to_string)
                                } else {
                                    None
                                }
                            }) {
                                return Some(alias);
                            }
                        }
                        None
                    };
                    if let Some(alias) = extract_high_or_any(&updated) {
                        tracing::info!(camera_id, "Enabled Protect High RTSP channel via PATCH");
                        return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                    }
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    let refreshed: Value = self
                        .get_json(self.local_api_url(&format!("cameras/{camera_id}")))
                        .await?;
                    if let Some(alias) = extract_high_or_any(&refreshed) {
                        tracing::info!(camera_id, "Resolved Protect High RTSP alias after refresh");
                        return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                    }
                    tracing::warn!(
                        camera_id,
                        channels_after_patch = ?refreshed.get("channels"),
                        "Protect camera still has no rtspAlias after PATCH"
                    );
                } else {
                    tracing::warn!(
                        camera_id,
                        "Protect GET camera response had no 'channels' array"
                    );
                }

                if let Some(alias) = fallback_alias {
                    return Ok(format!("rtsp://{host}:{rtsp_port}/{alias}"));
                }

                Err(IntegrationError::Upstream(format!(
                    "no RTSP channel enabled or provisionable for camera {camera_id}"
                )))
            }
        }
    }

    pub async fn create_rtsp_streams(
        &self,
        camera_id: &str,
    ) -> IntegrationResult<ProtectRtspStreams> {
        let url = match self.mode {
            ProtectAuthMode::ApiKey => self.v1_url(&format!("cameras/{camera_id}/rtsp")),
            ProtectAuthMode::LocalSession => {
                self.local_api_url(&format!("cameras/{camera_id}/rtsps"))
            }
        };
        let mut req = self
            .http
            .post(url)
            .json(&json!({"qualities": ["high", "medium", "low"]}));
        if let Some(ref csrf) = self.csrf_token {
            req = req.header("X-CSRF-Token", csrf);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "RTSP provision failed: {text}"
            )));
        }
        resp.json::<ProtectRtspStreams>()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))
    }

    pub async fn list_camera_events(
        &self,
        camera_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> IntegrationResult<Vec<CameraTimelineEvent>> {
        if self.mode != ProtectAuthMode::LocalSession {
            return Err(IntegrationError::UnsupportedCommand(
                "UniFi Protect recorded timeline requires a local UniFi OS username/password session"
                    .into(),
            ));
        }
        let url = self.local_api_url(&format!(
            "events?start={start_ms}&end={end_ms}&cameras={camera_id}&types=motion&types=smartDetectZone&types=smartAudioDetect&types=ring"
        ));
        let raw: Vec<Value> = self.get_json(url).await?;
        let mut events: Vec<CameraTimelineEvent> = raw
            .into_iter()
            .filter_map(|item| {
                let id = item.get("id").and_then(Value::as_str)?.to_string();
                let start = item.get("start").and_then(Value::as_i64)?;
                let end = item.get("end").and_then(Value::as_i64);
                let event_type = item
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("motion")
                    .to_string();
                let score = item.get("score").and_then(Value::as_u64).map(|s| s as u32);
                let smart_detect_types = item
                    .get("smartDetectTypes")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let has_thumbnail = item
                    .get("thumbnail")
                    .and_then(Value::as_str)
                    .is_some_and(|t| !t.is_empty());
                let detected_boxes = extract_protect_detected_boxes(&item);
                Some(CameraTimelineEvent {
                    id,
                    event_type,
                    start_ms: start,
                    end_ms: end,
                    score,
                    smart_detect_types,
                    has_thumbnail,
                    detected_boxes,
                })
            })
            .collect();
        events.sort_by_key(|a| std::cmp::Reverse(a.start_ms));
        Ok(events)
    }

    /// Fetches recent smart detection events across ALL cameras in one lightweight call.
    pub async fn list_recent_smart_events(
        &self,
        start_ms: i64,
        end_ms: i64,
    ) -> IntegrationResult<Vec<(String, CameraTimelineEvent)>> {
        if self.mode != ProtectAuthMode::LocalSession {
            return Ok(Vec::new());
        }
        let url = self.local_api_url(&format!(
            "events?start={start_ms}&end={end_ms}&types=smartDetectZone&types=smartAudioDetect"
        ));
        let raw: Vec<Value> = self.get_json(url).await?;
        let mut out: Vec<(String, CameraTimelineEvent)> = raw
            .into_iter()
            .filter_map(|item| {
                let id = item.get("id").and_then(Value::as_str)?.to_string();
                let camera_id = item
                    .get("camera")
                    .or_else(|| item.get("device"))
                    .and_then(Value::as_str)?
                    .to_string();
                let start = item.get("start").and_then(Value::as_i64)?;
                let end = item.get("end").and_then(Value::as_i64);
                let event_type = item
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("smartDetectZone")
                    .to_string();
                let score = item.get("score").and_then(Value::as_u64).map(|s| s as u32);
                let smart_detect_types = item
                    .get("smartDetectTypes")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let has_thumbnail = item
                    .get("thumbnail")
                    .and_then(Value::as_str)
                    .is_some_and(|t| !t.is_empty());
                let detected_boxes = extract_protect_detected_boxes(&item);
                Some((
                    camera_id,
                    CameraTimelineEvent {
                        id,
                        event_type,
                        start_ms: start,
                        end_ms: end,
                        score,
                        smart_detect_types,
                        has_thumbnail,
                        detected_boxes,
                    },
                ))
            })
            .collect();
        out.sort_by_key(|(_, e)| e.start_ms);
        Ok(out)
    }

    pub async fn fetch_camera_snapshot_at(
        &self,
        camera_id: &str,
        ts_ms: i64,
    ) -> IntegrationResult<Vec<u8>> {
        if self.mode != ProtectAuthMode::LocalSession {
            return self.fetch_camera_snapshot(camera_id).await;
        }
        let url = self.local_api_url(&format!(
            "cameras/{camera_id}/snapshot?ts={ts_ms}&w=960&h=540"
        ));
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "historical snapshot returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "historical snapshot failed with HTTP {status}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        Ok(bytes.to_vec())
    }

    pub async fn fetch_event_thumbnail(&self, event_id: &str) -> IntegrationResult<Vec<u8>> {
        if self.mode != ProtectAuthMode::LocalSession {
            return Err(IntegrationError::UnsupportedCommand(
                "event thumbnails require a local UniFi OS session".into(),
            ));
        }
        let url = self.local_api_url(&format!("events/{event_id}/thumbnail?w=360&h=202"));
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "event thumbnail returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            return Err(IntegrationError::Upstream(format!(
                "event thumbnail failed with HTTP {status}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        Ok(bytes.to_vec())
    }

    pub async fn export_camera_clip(
        &self,
        camera_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> IntegrationResult<Vec<u8>> {
        if self.mode != ProtectAuthMode::LocalSession {
            return Err(IntegrationError::UnsupportedCommand(
                "recorded video playback requires a local UniFi OS username/password session"
                    .into(),
            ));
        }
        let url = self.local_api_url(&format!(
            "video/export?camera={camera_id}&start={start_ms}&end={end_ms}"
        ));
        let resp = self
            .http
            .get(url)
            .timeout(Duration::from_secs(45))
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(IntegrationError::AuthFailed(format!(
                "clip export returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "clip export failed with HTTP {status}: {body}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        Ok(bytes.to_vec())
    }
}

/// Converts a Protect `rtsps://host:7441/<alias>?enableSrtp` URL to direct LAN `rtsp://host:7447/<alias>`
/// so FFmpeg ingests with zero TLS overhead and no self-signed certificate rejection.
fn normalize_protect_rtsp_url(raw: &str, host: &str, rtsp_port: u16) -> String {
    let without_query = raw.split('?').next().unwrap_or(raw);
    if let Some(alias) = without_query.rsplit('/').next().filter(|s| !s.is_empty()) {
        return format!("rtsp://{host}:{rtsp_port}/{alias}");
    }
    without_query.to_string()
}

/// Extracts normalized object detection bounding boxes from UniFi Protect's
/// `metadata.detectedThumbnails[].coord` (`[x, y, w, h]`), supporting 0..1, 0..1000,
/// and 16:9 pixel coordinate scales.
pub fn extract_protect_detected_boxes(item: &Value) -> Vec<DetectedObjectBox> {
    let Some(thumbs) = item
        .pointer("/metadata/detectedThumbnails")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in thumbs {
        let Some(coord) = entry.get("coord").and_then(Value::as_array) else {
            continue;
        };
        if coord.len() < 4 {
            continue;
        }
        let (Some(x), Some(y), Some(w), Some(h)) = (
            coord[0].as_f64(),
            coord[1].as_f64(),
            coord[2].as_f64(),
            coord[3].as_f64(),
        ) else {
            continue;
        };
        if w <= 0.0 || h <= 0.0 {
            continue;
        }
        let max_val = (x + w).max(y + h).max(x).max(y);
        let (scale_x, scale_y) = if max_val <= 1.05 {
            (1.0, 1.0)
        } else if max_val <= 1005.0 {
            (1000.0, 1000.0)
        } else if max_val <= 1925.0 {
            (1920.0, 1080.0)
        } else {
            (3840.0, 2160.0)
        };
        let u = ((x + w * 0.5) / scale_x).clamp(0.0, 1.0) as f32;
        let v_bottom = ((y + h) / scale_y).clamp(0.0, 1.0) as f32;
        let nw = (w / scale_x).clamp(0.01, 1.0) as f32;
        let nh = (h / scale_y).clamp(0.01, 1.0) as f32;
        let object_type = entry
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("person")
            .to_lowercase();
        let confidence = entry
            .get("confidence")
            .and_then(Value::as_u64)
            .map(|c| c.min(100) as u32);
        out.push(DetectedObjectBox {
            object_type,
            u,
            v_bottom,
            w: nw,
            h: nh,
            confidence,
        });
    }
    out
}

#[cfg(test)]
mod detection_box_tests {
    use super::extract_protect_detected_boxes;
    use serde_json::json;

    #[test]
    fn parses_protect_detected_thumbnails_1000_scale() {
        let ev = json!({
            "metadata": {
                "detectedThumbnails": [
                    { "type": "person", "confidence": 91, "coord": [400, 300, 200, 400] },
                    { "type": "vehicle", "confidence": 84, "coord": [100, 500, 300, 250] }
                ]
            }
        });
        let boxes = extract_protect_detected_boxes(&ev);
        assert_eq!(boxes.len(), 2);
        assert_eq!(boxes[0].object_type, "person");
        assert!((boxes[0].u - 0.5).abs() < 1e-4);
        assert!((boxes[0].v_bottom - 0.7).abs() < 1e-4);
        assert_eq!(boxes[0].confidence, Some(91));
        assert_eq!(boxes[1].object_type, "vehicle");
        assert!((boxes[1].u - 0.25).abs() < 1e-4);
        assert!((boxes[1].v_bottom - 0.75).abs() < 1e-4);
    }
}
