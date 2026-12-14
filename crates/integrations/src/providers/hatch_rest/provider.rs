use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

use super::aws_mqtt::{
    build_aws_iot_wss_url, build_aws_sigv4_headers, mqtt_build_connect, mqtt_build_puback,
    mqtt_build_publish, mqtt_build_subscribe, mqtt_decode_packet, mqtt_parse_publish,
    sigv4_uri_encode,
};
use super::catalog::{
    RIOT_SOUNDS, hsv_to_rgb, normalize_hatch_rgb, normalize_sound_key, parse_hatch_routine_item,
    parse_hex_rgb, pct_to_iot, product_display_model, rest_mini_sound_id, rest_plus_sound_id,
    u8_to_iot,
};
use super::shadow::parse_hatch_shadow;
use super::types::{
    AwsSession, HatchColorCatalogItem, HatchDeviceMeta, HatchRestConfig, HatchRoutineDetail,
    HatchSoundCatalogItem,
};
use super::{CUSTOM_COLOR_ID, HATCH_API_BASE, NO_COLOR_ID, NO_SOUND_ID, RIOT_FLAG_CLOCK_ON};

// ── Hatch Provider Implementation ────────────────────────────────────────────

#[derive(Clone)]
pub struct HatchRestProvider {
    http: Client,
    sessions: Arc<RwLock<HashMap<IntegrationInstanceId, AwsSession>>>,
    devices: Arc<RwLock<HashMap<IntegrationInstanceId, Vec<HatchDeviceMeta>>>>,
}

impl Default for HatchRestProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl HatchRestProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent("hatch_rest_api")
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            devices: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    async fn ensure_session(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &HatchRestConfig,
    ) -> IntegrationResult<AwsSession> {
        {
            let guard = self.sessions.read().await;
            if let Some(sess) = guard.get(&instance_id)
                && Instant::now() < sess.expires_at
            {
                return Ok(sess.clone());
            }
        }

        // 1. Login to Hatch Cloud
        let login_res = self
            .http
            .post(format!("{HATCH_API_BASE}/public/v1/login"))
            .json(&json!({
                "email": cfg.email.trim(),
                "password": cfg.password,
            }))
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch login network error: {e}"))
            })?;
        let login_json: Value = login_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch login parse error: {e}")))?;
        if login_json.get("status").and_then(Value::as_str) != Some("success") {
            let msg = login_json
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Invalid Hatch email or password");
            return Err(IntegrationError::AuthFailed(format!(
                "Hatch login failed: {msg}"
            )));
        }
        let auth_token = login_json
            .get("token")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Hatch login returned no token".into()))?
            .to_string();

        // 2. Fetch AWS IoT Cognito token & endpoint
        let tok_res = self
            .http
            .get(format!(
                "{HATCH_API_BASE}/service/app/restPlus/token/v1/fetch"
            ))
            .header("X-HatchBaby-Auth", &auth_token)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch AWS token error: {e}"))
            })?;
        let tok_json: Value = tok_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch AWS token parse: {e}")))?;
        let payload = tok_json
            .get("payload")
            .ok_or_else(|| IntegrationError::Upstream("Hatch AWS token missing payload".into()))?;
        let region = payload
            .get("region")
            .and_then(Value::as_str)
            .unwrap_or("us-east-1")
            .to_string();
        let identity_id = payload
            .get("identityId")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing identityId".into()))?
            .to_string();
        let aws_token = payload
            .get("token")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing Cognito token".into()))?
            .to_string();
        let endpoint = payload
            .get("endpoint")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::Upstream("Hatch missing IoT endpoint".into()))?
            .trim_start_matches("https://")
            .trim_end_matches('/')
            .to_string();

        // 3. Exchange Cognito OpenID token for temporary AWS STS credentials
        let cog_url = format!("https://cognito-identity.{region}.amazonaws.com");
        let cog_res = self
            .http
            .post(&cog_url)
            .header("Content-Type", "application/x-amz-json-1.1")
            .header(
                "X-Amz-Target",
                "AWSCognitoIdentityService.GetCredentialsForIdentity",
            )
            .json(&json!({
                "IdentityId": identity_id,
                "Logins": {
                    "cognito-identity.amazonaws.com": aws_token,
                }
            }))
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(format!("AWS Cognito error: {e}")))?;
        let cog_json: Value = cog_res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("AWS Cognito parse error: {e}")))?;
        let creds = cog_json.get("Credentials").ok_or_else(|| {
            IntegrationError::AuthFailed("AWS Cognito returned no Credentials".into())
        })?;
        let access_key = creds
            .get("AccessKeyId")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS AccessKeyId".into()))?
            .to_string();
        let secret_key = creds
            .get("SecretKey")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS SecretKey".into()))?
            .to_string();
        let session_token = creds
            .get("SessionToken")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::AuthFailed("Missing AWS SessionToken".into()))?
            .to_string();

        let sess = AwsSession {
            auth_token,
            region,
            endpoint,
            access_key,
            secret_key,
            session_token,
            expires_at: Instant::now() + Duration::from_secs(45 * 60),
        };
        self.sessions
            .write()
            .await
            .insert(instance_id, sess.clone());
        Ok(sess)
    }

    async fn fetch_account_devices(
        &self,
        auth_token: &str,
    ) -> IntegrationResult<Vec<HatchDeviceMeta>> {
        let products = [
            "restMini",
            "restPlus",
            "riot",
            "riotPlus",
            "restBaby",
            "restore",
            "restoreIot",
            "restoreV4",
            "restoreV5",
        ];
        let query: Vec<(&str, &str)> = products.iter().map(|p| ("iotProducts", *p)).collect();
        let res = self
            .http
            .get(format!("{HATCH_API_BASE}/service/app/iotDevice/v2/fetch"))
            .header("X-HatchBaby-Auth", auth_token)
            .query(&query)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch device list error: {e}"))
            })?;
        let body: Value = res
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch device list parse: {e}")))?;
        let arr = body
            .get("payload")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut out = Vec::new();
        for item in arr {
            let Some(thing_name) = item.get("thingName").and_then(Value::as_str) else {
                continue;
            };
            let mac = item
                .get("macAddress")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Hatch Rest")
                .to_string();
            let product = item
                .get("product")
                .and_then(Value::as_str)
                .unwrap_or("riot")
                .to_string();

            // Fetch Hatch's official sound & color catalog plus all favorites, routines, and schedules
            let mut sound_catalog: Vec<HatchSoundCatalogItem> = Vec::new();
            let mut color_catalog: HashMap<i64, HatchColorCatalogItem> = HashMap::new();
            let mut favorites: Vec<HatchRoutineDetail> = Vec::new();
            let mut routines: Vec<HatchRoutineDetail> = Vec::new();
            let mut schedules: Vec<HatchRoutineDetail> = Vec::new();

            if !mac.is_empty() && product != "restPlus" && product != "restMini" {
                let content_product = match product.as_str() {
                    "riot" | "riotPlus" | "restBaby" => "riot",
                    other => other,
                };
                if let Ok(cat_res) = self
                    .http
                    .get(format!(
                        "{HATCH_API_BASE}/service/app/content/v1/fetchByProduct"
                    ))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[
                        ("product", content_product),
                        ("contentTypes", "sound"),
                        ("contentTypes", "color"),
                    ])
                    .send()
                    .await
                    && let Ok(cat_json) = cat_res.json::<Value>().await
                    && let Some(items) = cat_json
                        .pointer("/payload/contentItems")
                        .and_then(Value::as_array)
                {
                    let mut seen_sounds = std::collections::HashSet::new();
                    for ci in items {
                        let Some(id) = ci.get("id").and_then(Value::as_i64) else {
                            continue;
                        };
                        let title = ci
                            .get("title")
                            .or_else(|| ci.get("name"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let ctype = ci
                            .get("contentType")
                            .or_else(|| ci.get("type"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let wav_url = ci
                            .get("wavUrl")
                            .or_else(|| ci.get("url"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);

                        if (ctype.contains("color")
                            || ci.get("hex").is_some()
                            || ci.get("r").is_some())
                            && wav_url.is_none()
                        {
                            if let Some(t) = title {
                                let rgb = ci
                                    .get("hex")
                                    .and_then(Value::as_str)
                                    .and_then(parse_hex_rgb)
                                    .or_else(|| {
                                        if let (Some(r), Some(g), Some(b)) = (
                                            ci.get("r").and_then(Value::as_i64),
                                            ci.get("g").and_then(Value::as_i64),
                                            ci.get("b").and_then(Value::as_i64),
                                        ) {
                                            Some(normalize_hatch_rgb(r, g, b))
                                        } else {
                                            None
                                        }
                                    });
                                color_catalog.insert(
                                    id,
                                    HatchColorCatalogItem {
                                        name: t.to_string(),
                                        rgb,
                                    },
                                );
                            }
                        } else if id != NO_SOUND_ID
                            && id != 0
                            && let Some(t) = title
                            && seen_sounds.insert(id)
                        {
                            let key = normalize_sound_key(t);
                            let fallback_url = RIOT_SOUNDS
                                .iter()
                                .find(|s| s.id == id || s.key == key)
                                .map(|s| s.url.to_string());
                            sound_catalog.push(HatchSoundCatalogItem {
                                id,
                                key,
                                label: t.to_string(),
                                url: wav_url.or(fallback_url),
                            });
                        }
                    }
                }
                // Ensure built-in RIOT_SOUNDS are always present in catalog even if Hatch omitted any
                for def in RIOT_SOUNDS {
                    if !sound_catalog.iter().any(|s| s.id == def.id) {
                        sound_catalog.push(HatchSoundCatalogItem {
                            id: def.id,
                            key: def.key.to_string(),
                            label: def.label.to_string(),
                            url: Some(def.url.to_string()),
                        });
                    }
                }

                // 1) Fetch touch-ring favorites (v2)
                let mut fav_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(fav_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v2/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str())])
                    .send()
                    .await
                    && let Ok(fav_json) = fav_res.json::<Value>().await
                    && let Some(fav_arr) = fav_json.get("payload").and_then(Value::as_array)
                {
                    for f in fav_arr {
                        if let Some(parsed) =
                            parse_hatch_routine_item(f, "favorite", &sound_catalog, &color_catalog)
                        {
                            fav_raw.push(parsed);
                        }
                    }
                }

                // 2) Fetch named routines (v2 types=routine)
                let mut routine_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(rt_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v2/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str()), ("types", "routine")])
                    .send()
                    .await
                    && let Ok(rt_json) = rt_res.json::<Value>().await
                    && let Some(rt_arr) = rt_json.get("payload").and_then(Value::as_array)
                {
                    for r in rt_arr {
                        if let Some(parsed) =
                            parse_hatch_routine_item(r, "routine", &sound_catalog, &color_catalog)
                        {
                            routine_raw.push(parsed);
                        }
                    }
                }

                // 3) Fetch v3 scheduled routines (schedules, Time-to-Rise, Time-for-Bed, alarms)
                let mut v3_raw: Vec<HatchRoutineDetail> = Vec::new();
                if let Ok(v3_res) = self
                    .http
                    .get(format!("{HATCH_API_BASE}/service/app/routine/v3/fetch"))
                    .header("X-HatchBaby-Auth", auth_token)
                    .query(&[("macAddress", mac.as_str())])
                    .send()
                    .await
                    && let Ok(v3_json) = v3_res.json::<Value>().await
                    && let Some(v3_arr) = v3_json.get("payload").and_then(Value::as_array)
                {
                    for s in v3_arr {
                        if let Some(parsed) =
                            parse_hatch_routine_item(s, "schedule", &sound_catalog, &color_catalog)
                        {
                            v3_raw.push(parsed);
                        }
                    }
                }

                // Merge by ID, preferring the richer record (with steps / schedule metadata)
                let mut by_id: HashMap<i64, HatchRoutineDetail> = HashMap::new();
                let score_item = |d: &HatchRoutineDetail| -> usize {
                    d.steps.len() * 4
                        + usize::from(d.has_schedule) * 3
                        + usize::from(d.sound_name.is_some()) * 2
                        + usize::from(d.rgb.is_some())
                };
                for item in fav_raw.into_iter().chain(routine_raw).chain(v3_raw) {
                    by_id
                        .entry(item.id)
                        .and_modify(|existing| {
                            if score_item(&item) > score_item(existing) {
                                *existing = item.clone();
                            }
                        })
                        .or_insert(item);
                }

                let mut all_merged: Vec<HatchRoutineDetail> = by_id.into_values().collect();
                all_merged.sort_by_key(|r| (r.display_order.unwrap_or(i64::MAX), r.id));

                for item in all_merged {
                    if item.has_schedule {
                        schedules.push(item.clone());
                    }
                    if item.routine_type == "favorite" || !item.has_schedule {
                        favorites.push(item.clone());
                    }
                    routines.push(item);
                }
            }

            out.push(HatchDeviceMeta {
                name,
                thing_name: thing_name.to_string(),
                mac,
                product,
                favorites,
                routines,
                schedules,
                sound_catalog,
                color_catalog,
            });
        }
        Ok(out)
    }

    async fn get_shadow_http(
        &self,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        let encoded_thing = sigv4_uri_encode(thing_name);
        let wire_uri = format!("/things/{encoded_thing}/shadow");
        let canonical_uri = format!("/things/{}/shadow", sigv4_uri_encode(&encoded_thing));
        let url = format!("https://{}{}", sess.endpoint, wire_uri);
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "GET",
            &sess.endpoint,
            &canonical_uri,
            b"",
            &sess.region,
            "iotdata",
            &sess.access_key,
            &sess.secret_key,
            &sess.session_token,
            &amz_date,
        );
        let mut req = self.http.get(&url);
        for (k, v) in sig_headers {
            req = req.header(k, v);
        }
        let res = req.send().await.map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch shadow GET error: {e}"))
        })?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "Hatch shadow GET {status}: {}",
                txt.chars().take(180).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch shadow JSON error: {e}")))
    }

    async fn update_shadow_http(
        &self,
        sess: &AwsSession,
        thing_name: &str,
        desired: &Value,
    ) -> IntegrationResult<Value> {
        let encoded_thing = sigv4_uri_encode(thing_name);
        let wire_uri = format!("/things/{encoded_thing}/shadow");
        let canonical_uri = format!("/things/{}/shadow", sigv4_uri_encode(&encoded_thing));
        let url = format!("https://{}{}", sess.endpoint, wire_uri);
        let body_val = json!({ "state": { "desired": desired } });
        let body_bytes =
            serde_json::to_vec(&body_val).map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let sig_headers = build_aws_sigv4_headers(
            "POST",
            &sess.endpoint,
            &canonical_uri,
            &body_bytes,
            &sess.region,
            "iotdata",
            &sess.access_key,
            &sess.secret_key,
            &sess.session_token,
            &amz_date,
        );
        let mut req = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body_bytes);
        for (k, v) in sig_headers {
            req = req.header(k, v);
        }
        let res = req.send().await.map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch shadow POST error: {e}"))
        })?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "Hatch shadow update {status}: {}",
                txt.chars().take(180).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Hatch shadow update parse: {e}")))
    }

    async fn mqtt_connect(
        &self,
        sess: &AwsSession,
        client_tag: &str,
    ) -> IntegrationResult<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    > {
        let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let wss_url = build_aws_iot_wss_url(sess, &amz_date);
        let mut ws_req = wss_url.into_client_request().map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Hatch MQTT WS request error: {e}"))
        })?;
        ws_req
            .headers_mut()
            .insert("Sec-WebSocket-Protocol", HeaderValue::from_static("mqtt"));
        let (mut ws, _) = tokio_tungstenite::connect_async(ws_req)
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch MQTT WS connect error: {e}"))
            })?;
        let client_id = format!(
            "sentinel-{client_tag}-{}",
            Utc::now().timestamp_subsec_nanos() % 1_000_000
        );
        ws.send(Message::Binary(mqtt_build_connect(&client_id, 60).into()))
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("Hatch MQTT CONNECT send error: {e}"))
            })?;

        let mut buf: Vec<u8> = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        if (hdr >> 4) == 2 {
                            let rc = body.get(1).copied().unwrap_or(255);
                            if rc == 0 {
                                return Ok(ws);
                            }
                            return Err(IntegrationError::AuthFailed(format!(
                                "Hatch MQTT CONNACK rejected (rc={rc})"
                            )));
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => {
                    return Err(IntegrationError::ConnectionFailed(
                        "Hatch MQTT closed before CONNACK".into(),
                    ));
                }
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT read error before CONNACK: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        Err(IntegrationError::ConnectionFailed(
            "Hatch MQTT CONNACK timed out".into(),
        ))
    }

    async fn mqtt_get_shadow(
        &self,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        let mut ws = self.mqtt_connect(sess, "get").await?;
        let accepted = format!("$aws/things/{thing_name}/shadow/get/accepted");
        let rejected = format!("$aws/things/{thing_name}/shadow/get/rejected");
        let get_topic = format!("$aws/things/{thing_name}/shadow/get");
        ws.send(Message::Binary(
            mqtt_build_subscribe(1, &[accepted.clone(), rejected.clone()]).into(),
        ))
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Hatch MQTT SUB error: {e}")))?;

        let mut buf: Vec<u8> = Vec::new();
        let mut published_get = false;
        let deadline = Instant::now() + Duration::from_secs(7);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        match hdr >> 4 {
                            9 if !published_get => {
                                published_get = true;
                                ws.send(Message::Binary(
                                    mqtt_build_publish(&get_topic, b"{}").into(),
                                ))
                                .await
                                .map_err(|e| {
                                    IntegrationError::ConnectionFailed(format!(
                                        "Hatch MQTT shadow/get publish error: {e}"
                                    ))
                                })?;
                            }
                            3 => {
                                if let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body)
                                {
                                    if let Some(id) = pid {
                                        let _ = ws
                                            .send(Message::Binary(mqtt_build_puback(id).into()))
                                            .await;
                                    }
                                    if topic == accepted {
                                        let _ = ws.close(None).await;
                                        return serde_json::from_slice::<Value>(&payload).map_err(
                                            |e| {
                                                IntegrationError::Upstream(format!(
                                                    "Hatch MQTT shadow JSON parse error: {e}"
                                                ))
                                            },
                                        );
                                    }
                                    if topic == rejected {
                                        let _ = ws.close(None).await;
                                        return Err(IntegrationError::Upstream(format!(
                                            "Hatch MQTT shadow/get rejected: {}",
                                            String::from_utf8_lossy(&payload)
                                        )));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => break,
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT shadow/get stream error: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        let _ = ws.close(None).await;
        Err(IntegrationError::Upstream(
            "Hatch MQTT shadow/get timed out waiting for accepted shadow".into(),
        ))
    }

    async fn mqtt_update_shadow(
        &self,
        sess: &AwsSession,
        thing_name: &str,
        desired: &Value,
    ) -> IntegrationResult<Value> {
        let mut ws = self.mqtt_connect(sess, "upd").await?;
        let accepted = format!("$aws/things/{thing_name}/shadow/update/accepted");
        let rejected = format!("$aws/things/{thing_name}/shadow/update/rejected");
        let upd_topic = format!("$aws/things/{thing_name}/shadow/update");
        let payload = serde_json::to_vec(&json!({ "state": { "desired": desired } }))
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

        ws.send(Message::Binary(
            mqtt_build_subscribe(1, &[accepted.clone(), rejected.clone()]).into(),
        ))
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Hatch MQTT SUB error: {e}")))?;

        let mut buf: Vec<u8> = Vec::new();
        let mut published = false;
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    buf.extend_from_slice(&b);
                    while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                        buf.drain(..used);
                        match hdr >> 4 {
                            9 if !published => {
                                published = true;
                                ws.send(Message::Binary(
                                    mqtt_build_publish(&upd_topic, &payload).into(),
                                ))
                                .await
                                .map_err(|e| {
                                    IntegrationError::ConnectionFailed(format!(
                                        "Hatch MQTT shadow/update publish error: {e}"
                                    ))
                                })?;
                            }
                            3 => {
                                if let Some((topic, pid, p)) = mqtt_parse_publish(hdr, &body) {
                                    if let Some(id) = pid {
                                        let _ = ws
                                            .send(Message::Binary(mqtt_build_puback(id).into()))
                                            .await;
                                    }
                                    if topic == accepted {
                                        let _ = ws.close(None).await;
                                        return Ok(serde_json::from_slice(&p)
                                            .unwrap_or_else(|_| json!({})));
                                    }
                                    if topic == rejected {
                                        let _ = ws.close(None).await;
                                        return Err(IntegrationError::Upstream(format!(
                                            "Hatch MQTT shadow/update rejected: {}",
                                            String::from_utf8_lossy(&p)
                                        )));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(p)))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => break,
                Ok(Some(Err(e))) => {
                    return Err(IntegrationError::ConnectionFailed(format!(
                        "Hatch MQTT shadow/update stream error: {e}"
                    )));
                }
                Err(_) => break,
                _ => {}
            }
        }
        let _ = ws.close(None).await;
        if published {
            Ok(json!({ "ok": true }))
        } else {
            Err(IntegrationError::Upstream(
                "Hatch MQTT shadow/update timed out".into(),
            ))
        }
    }

    async fn get_shadow(
        &self,
        _instance_id: IntegrationInstanceId,
        sess: &AwsSession,
        thing_name: &str,
    ) -> IntegrationResult<Value> {
        // Hatch's Cognito IAM policy expects AWS IoT MQTT-over-WebSockets (`iotdevicegateway`)
        // and rejects REST `GetThingShadow` with 403 on modern Rest+ devices. Use MQTT first
        // and fall back to HTTPS only if MQTT fails.
        match self.mqtt_get_shadow(sess, thing_name).await {
            Ok(val) => Ok(val),
            Err(mqtt_err) => {
                tracing::debug!(
                    thing = %thing_name,
                    error = %mqtt_err,
                    "Hatch MQTT shadow GET failed; falling back to HTTPS shadow GET"
                );
                self.get_shadow_http(sess, thing_name).await
            }
        }
    }

    async fn update_shadow(
        &self,
        _instance_id: IntegrationInstanceId,
        sess: &AwsSession,
        thing_name: &str,
        desired: Value,
    ) -> IntegrationResult<Value> {
        match self.mqtt_update_shadow(sess, thing_name, &desired).await {
            Ok(val) => Ok(val),
            Err(mqtt_err) => {
                tracing::debug!(
                    thing = %thing_name,
                    error = %mqtt_err,
                    "Hatch MQTT shadow UPDATE failed; falling back to HTTPS shadow POST"
                );
                self.update_shadow_http(sess, thing_name, &desired).await
            }
        }
    }

    async fn find_device_meta(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &HatchRestConfig,
        external_id: &str,
    ) -> IntegrationResult<(AwsSession, HatchDeviceMeta)> {
        let sess = self.ensure_session(instance_id, cfg).await?;
        {
            let guard = self.devices.read().await;
            if let Some(list) = guard.get(&instance_id)
                && let Some(found) = list.iter().find(|d| d.thing_name == external_id)
            {
                return Ok((sess, found.clone()));
            }
        }
        let fetched = self.fetch_account_devices(&sess.auth_token).await?;
        let found = fetched
            .iter()
            .find(|d| d.thing_name == external_id)
            .cloned()
            .ok_or_else(|| {
                IntegrationError::Upstream(format!("Hatch device '{external_id}' not found"))
            })?;
        self.devices.write().await.insert(instance_id, fetched);
        Ok((sess, found))
    }
}

#[async_trait]
impl IntegrationProvider for HatchRestProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "hatch_rest".into(),
            display_name: "Hatch Rest & Restore".into(),
            description: "Native Hatch Sleep integration for Rest (2nd Gen), Rest+, Rest Mini, Rest Baby, and Restore sound machines & nightlights with volume, sounds, favorites, RGB nightlight, and schedules.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["email", "password"],
                "properties": {
                    "email": { "type": "string", "title": "Hatch Account Email" },
                    "password": { "type": "string", "format": "password", "title": "Hatch Account Password" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ApplianceControl,
                CapabilityKind::SoundMachine,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "appliance.control".into(),
            ],
            ui_schema: json!({
                "category": "sleep",
                "submit_label": "Connect Hatch Account",
                "supports_test_connection": true,
                "fields": [
                    { "key": "email", "label": "Hatch Account Email", "type": "email", "required": true },
                    { "key": "password", "label": "Hatch Account Password", "type": "password", "required": true }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "hatch_rest_form".into(),
                title: "Sign In with Hatch Sleep Account".into(),
                description: "Authenticate with your Hatch Sleep account to discover Wi-Fi Rest, Rest+, Rest Mini, and Restore sound machines.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["email", "password"],
                    "properties": {
                        "email": { "type": "string" },
                        "password": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Hatch" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Sound machine power, volume (0-100%), sound tracks & Hatch Favorites".into(),
                "Nightlight brightness & RGB sleep colors (warm amber, red, etc.)".into(),
                "Battery level (Rest+), toddler lock status & bedtime schedules".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Power control bridgeable to Apple Home via Sentinel".into(),
            ],
            vendor_app_dependencies: vec![
                "Sign in with your Hatch Sleep app email and password (supports Wi-Fi models: Rest 2nd Gen, Rest+, Rest Mini, Rest Baby, Restore).".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Uses Hatch Cloud + AWS IoT Core Device Shadows natively in Rust; credentials are encrypted at rest in Sentinel's vault. Bluetooth-only 1st-gen Rest (non-Plus) is not cloud-connected.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "data.hatchbaby.com & AWS IoT Core".into(),
                purpose: "Hatch Rest discovery, telemetry, and device shadow control".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.email.trim().is_empty() || cfg.password.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Hatch account email and password are required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let sess = self.ensure_session(instance_id, &cfg).await?;
        let metas = self.fetch_account_devices(&sess.auth_token).await?;
        self.devices
            .write()
            .await
            .insert(instance_id, metas.clone());

        let mut out = Vec::new();
        for meta in metas {
            let shadow = match self.get_shadow(instance_id, &sess, &meta.thing_name).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(
                        thing = %meta.thing_name,
                        error = %e,
                        "Hatch discover_and_sync failed to fetch initial shadow"
                    );
                    json!({})
                }
            };
            let state = parse_hatch_shadow(&meta, &shadow);
            let reachable = state
                .get("reachable")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let firmware = state
                .get("firmware_version")
                .and_then(Value::as_str)
                .map(str::to_string);

            let mut metadata = BTreeMap::new();
            metadata.insert("hatch_product".into(), json!(meta.product));
            metadata.insert("thing_name".into(), json!(meta.thing_name));
            if !meta.mac.is_empty() {
                metadata.insert("mac".into(), json!(meta.mac));
            }

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::SoundMachine).with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            if meta.product != "restMini" {
                caps.push(
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                );
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }

            out.push(DiscoveredResource {
                external_id: meta.thing_name.clone(),
                name: meta.name.clone(),
                kind: ResourceKind::Appliance,
                manufacturer: Some("Hatch".into()),
                model: Some(product_display_model(&meta.product).into()),
                firmware_version: firmware,
                health: if reachable {
                    ResourceHealth::Healthy
                } else {
                    ResourceHealth::Unreachable
                },
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state,
                metadata,
            });
        }
        Ok(out)
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let poll_interval_s = cfg.poll_interval_seconds.clamp(15, 300);

        loop {
            if cancel.is_cancelled() {
                break;
            }
            let sess = match self.ensure_session(instance_id, &cfg).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(error = %e, "Hatch session refresh failed; retrying in 15s");
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(15)) => continue,
                    }
                }
            };
            let metas = {
                let guard = self.devices.read().await;
                guard.get(&instance_id).cloned().unwrap_or_default()
            };
            let metas = if metas.is_empty() {
                match self.fetch_account_devices(&sess.auth_token).await {
                    Ok(list) => {
                        self.devices.write().await.insert(instance_id, list.clone());
                        list
                    }
                    Err(e) => {
                        tracing::warn!(error = %e, "Hatch device list fetch failed; retrying in 15s");
                        tokio::select! {
                            () = cancel.cancelled() => break,
                            () = tokio::time::sleep(Duration::from_secs(15)) => continue,
                        }
                    }
                }
            } else {
                metas
            };

            if metas.is_empty() {
                tokio::select! {
                    () = cancel.cancelled() => break,
                    () = tokio::time::sleep(Duration::from_secs(poll_interval_s)) => continue,
                }
            }

            // Primary real-time transport: persistent AWS IoT MQTT-over-WebSockets stream
            // so physical touch-ring taps, schedules, and Hatch app edits update Sentinel in <1s!
            match self.mqtt_connect(&sess, "sub").await {
                Ok(mut ws) => {
                    let mut meta_by_topic: HashMap<String, HatchDeviceMeta> = HashMap::new();
                    let mut topics: Vec<String> = Vec::with_capacity(metas.len() * 2);
                    for m in &metas {
                        let t_get = format!("$aws/things/{}/shadow/get/accepted", m.thing_name);
                        let t_doc = format!("$aws/things/{}/shadow/update/documents", m.thing_name);
                        meta_by_topic.insert(t_get.clone(), m.clone());
                        meta_by_topic.insert(t_doc.clone(), m.clone());
                        topics.push(t_get);
                        topics.push(t_doc);
                    }
                    if let Err(e) = ws
                        .send(Message::Binary(mqtt_build_subscribe(1, &topics).into()))
                        .await
                    {
                        tracing::warn!(error = %e, "Hatch MQTT subscribe failed");
                    } else {
                        let mut buf: Vec<u8> = Vec::new();
                        let mut requested_initial = false;
                        let mut ping_tick = tokio::time::interval(Duration::from_secs(25));
                        ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        ping_tick.tick().await;
                        let mut resync_tick = tokio::time::interval(Duration::from_secs(300));
                        resync_tick
                            .set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        resync_tick.tick().await;
                        let stream_started = Instant::now();

                        loop {
                            // Proactively recycle before STS credentials expire (~45 min)
                            if stream_started.elapsed() > Duration::from_secs(38 * 60) {
                                tracing::info!("Recycling Hatch MQTT stream before STS expiry");
                                break;
                            }
                            tokio::select! {
                                () = cancel.cancelled() => {
                                    let _ = ws.close(None).await;
                                    return Ok(());
                                }
                                _ = ping_tick.tick() => {
                                    if ws.send(Message::Binary(vec![0xC0, 0x00].into())).await.is_err() {
                                        break;
                                    }
                                }
                                _ = resync_tick.tick() => {
                                    for m in &metas {
                                        let topic = format!("$aws/things/{}/shadow/get", m.thing_name);
                                        if ws.send(Message::Binary(mqtt_build_publish(&topic, b"{}").into())).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                frame = ws.next() => {
                                    match frame {
                                        Some(Ok(Message::Binary(b))) => {
                                            buf.extend_from_slice(&b);
                                            while let Some((hdr, body, used)) = mqtt_decode_packet(&buf) {
                                                buf.drain(..used);
                                                match hdr >> 4 {
                                                    9 if !requested_initial => {
                                                        requested_initial = true;
                                                        for m in &metas {
                                                            let topic = format!("$aws/things/{}/shadow/get", m.thing_name);
                                                            let _ = ws.send(Message::Binary(mqtt_build_publish(&topic, b"{}").into())).await;
                                                        }
                                                    }
                                                    3 => {
                                                        if let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body) {
                                                            if let Some(id) = pid {
                                                                let _ = ws.send(Message::Binary(mqtt_build_puback(id).into())).await;
                                                            }
                                                            if let Some(meta) = meta_by_topic.get(&topic)
                                                                && let Ok(shadow) = serde_json::from_slice::<Value>(&payload)
                                                            {
                                                                let state = parse_hatch_shadow(meta, &shadow);
                                                                let health = if state.get("reachable").and_then(Value::as_bool).unwrap_or(true) {
                                                                    ResourceHealth::Healthy
                                                                } else {
                                                                    ResourceHealth::Unreachable
                                                                };
                                                                let _ = tx.send(ProviderEvent {
                                                                    external_resource_id: Some(meta.thing_name.clone()),
                                                                    event_type: "hatch.state.updated".into(),
                                                                    payload: state.clone(),
                                                                    state_patch: Some(state),
                                                                    health: Some(health),
                                                                }).await;
                                                            }
                                                        }
                                                    }
                                                    _ => {}
                                                }
                                            }
                                        }
                                        Some(Ok(Message::Ping(p))) => {
                                            let _ = ws.send(Message::Pong(p)).await;
                                        }
                                        Some(Ok(Message::Close(_))) | None => break,
                                        Some(Err(e)) => {
                                            tracing::warn!(error = %e, "Hatch MQTT stream disconnected; reconnecting");
                                            break;
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                    let _ = ws.close(None).await;
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(5)) => {}
                    }
                }
                Err(mqtt_err) => {
                    tracing::warn!(
                        error = %mqtt_err,
                        "Hatch MQTT-over-WebSockets connect failed; falling back to single poll cycle"
                    );
                    for meta in &metas {
                        match self.get_shadow_http(&sess, &meta.thing_name).await {
                            Ok(shadow) => {
                                let state = parse_hatch_shadow(meta, &shadow);
                                let health = if state
                                    .get("reachable")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(true)
                                {
                                    ResourceHealth::Healthy
                                } else {
                                    ResourceHealth::Unreachable
                                };
                                let _ = tx
                                    .send(ProviderEvent {
                                        external_resource_id: Some(meta.thing_name.clone()),
                                        event_type: "hatch.state.updated".into(),
                                        payload: state.clone(),
                                        state_patch: Some(state),
                                        health: Some(health),
                                    })
                                    .await;
                            }
                            Err(e) => {
                                tracing::warn!(
                                    thing = %meta.thing_name,
                                    error = %e,
                                    "Hatch fallback HTTPS shadow poll failed"
                                );
                            }
                        }
                    }
                    tokio::select! {
                        () = cancel.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_secs(poll_interval_s)) => {}
                    }
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg: HatchRestConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let (sess, meta) = self
            .find_device_meta(instance_id, &cfg, external_id)
            .await?;
        let product = meta.product.as_str();

        let desired: Value = match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).unwrap_or(true);
                if product == "restPlus" {
                    json!({ "isPowered": on })
                } else if product == "restMini" {
                    if on {
                        json!({
                            "current": {
                                "playing": "remote",
                                "step": 1,
                                "sound": { "id": 10126, "until": "indefinite" }
                            }
                        })
                    } else {
                        json!({ "current": { "playing": "none", "step": 0 } })
                    }
                } else if on {
                    // Prefer the first active favorite if available, else soft warm light + white noise
                    if let Some(fav) = meta
                        .favorites
                        .iter()
                        .find(|f| f.active)
                        .or_else(|| meta.favorites.first())
                    {
                        json!({ "current": { "srId": fav.id, "step": 1, "playing": "routine" } })
                    } else {
                        let wn = &RIOT_SOUNDS[0];
                        json!({
                            "current": {
                                "playing": "remote",
                                "step": 1,
                                "sound": {
                                    "id": wn.id,
                                    "url": wn.url,
                                    "mute": false,
                                    "until": "indefinite"
                                },
                                "color": {
                                    "id": CUSTOM_COLOR_ID,
                                    "r": u8_to_iot(255),
                                    "g": u8_to_iot(155),
                                    "b": u8_to_iot(70),
                                    "i": pct_to_iot(35),
                                    "w": 0
                                }
                            }
                        })
                    }
                } else {
                    json!({ "current": { "srId": 0, "step": 0, "playing": "none" } })
                }
            }
            "light.set_brightness" => {
                let bri = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .unwrap_or(40)
                    .min(100) as u8;
                if product == "restPlus" {
                    json!({ "isPowered": bri > 0, "c": { "i": pct_to_iot(bri) } })
                } else if bri == 0 {
                    json!({
                        "current": {
                            "color": { "id": NO_COLOR_ID, "r": 0, "g": 0, "b": 0, "w": 0 }
                        }
                    })
                } else {
                    json!({
                        "current": {
                            "playing": "remote",
                            "color": {
                                "id": CUSTOM_COLOR_ID,
                                "i": pct_to_iot(bri)
                            }
                        }
                    })
                }
            }
            "light.set_color" => {
                let (r, g, b) = if let (Some(rv), Some(gv), Some(bv)) = (
                    input.get("r").and_then(Value::as_u64),
                    input.get("g").and_then(Value::as_u64),
                    input.get("b").and_then(Value::as_u64),
                ) {
                    (rv.min(255) as u8, gv.min(255) as u8, bv.min(255) as u8)
                } else {
                    let hue = input.get("hue").and_then(Value::as_f64).unwrap_or(28.0);
                    let sat = input
                        .get("saturation")
                        .and_then(Value::as_f64)
                        .unwrap_or(85.0);
                    hsv_to_rgb(hue, sat)
                };
                let bri = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .map(|v| v.min(100) as u8)
                    .unwrap_or(45);
                if product == "restPlus" {
                    json!({
                        "isPowered": true,
                        "c": {
                            "r": u8_to_iot(r),
                            "g": u8_to_iot(g),
                            "b": u8_to_iot(b),
                            "i": pct_to_iot(bri),
                            "W": false,
                            "R": false
                        }
                    })
                } else {
                    json!({
                        "current": {
                            "playing": "remote",
                            "color": {
                                "id": CUSTOM_COLOR_ID,
                                "r": u8_to_iot(r),
                                "g": u8_to_iot(g),
                                "b": u8_to_iot(b),
                                "i": pct_to_iot(bri),
                                "w": 0
                            }
                        }
                    })
                }
            }
            "appliance.control" => {
                let action = input
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                match action.as_str() {
                    "set_volume" => {
                        let vol = input
                            .get("volume")
                            .or_else(|| input.get("percentage"))
                            .and_then(Value::as_u64)
                            .unwrap_or(40)
                            .min(100) as u8;
                        if product == "restPlus" {
                            json!({ "a": { "v": pct_to_iot(vol) } })
                        } else {
                            json!({ "current": { "sound": { "v": pct_to_iot(vol) } } })
                        }
                    }
                    "set_sound" => {
                        let explicit_sound_id = input.get("sound_id").and_then(Value::as_i64);
                        let raw_sound = input
                            .get("sound")
                            .or_else(|| input.get("preset_mode"))
                            .and_then(Value::as_str)
                            .unwrap_or("white_noise");
                        let key = normalize_sound_key(raw_sound);
                        if key == "none" && explicit_sound_id.is_none() {
                            if product == "restPlus" {
                                json!({ "a": { "t": 0 } })
                            } else if product == "restMini" {
                                json!({ "current": { "playing": "none", "step": 0 } })
                            } else {
                                json!({
                                    "current": {
                                        "playing": "remote",
                                        "sound": { "id": NO_SOUND_ID, "mute": false, "until": "indefinite" }
                                    }
                                })
                            }
                        } else if product == "restPlus" {
                            let tid = explicit_sound_id
                                .or_else(|| rest_plus_sound_id(&key))
                                .unwrap_or(3);
                            json!({ "isPowered": true, "a": { "t": tid } })
                        } else if product == "restMini" {
                            let tid = explicit_sound_id
                                .or_else(|| rest_mini_sound_id(&key))
                                .unwrap_or(10126);
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "step": 1,
                                    "sound": { "id": tid, "until": "indefinite" }
                                }
                            })
                        } else {
                            let cat_match = explicit_sound_id
                                .and_then(|sid| meta.sound_catalog.iter().find(|s| s.id == sid))
                                .or_else(|| meta.sound_catalog.iter().find(|s| s.key == key));
                            let (sid, surl) = if let Some(c) = cat_match {
                                (c.id, c.url.as_deref())
                            } else {
                                let def = RIOT_SOUNDS
                                    .iter()
                                    .find(|s| s.key == key)
                                    .unwrap_or(&RIOT_SOUNDS[0]);
                                (def.id, Some(def.url))
                            };
                            let mut sound_obj = json!({
                                "id": sid,
                                "mute": false,
                                "until": "indefinite",
                            });
                            if let Some(u) = surl
                                && let Some(m) = sound_obj.as_object_mut()
                            {
                                m.insert("url".into(), json!(u));
                            }
                            if let Some(vol) = input.get("volume").and_then(Value::as_u64)
                                && let Some(m) = sound_obj.as_object_mut()
                            {
                                m.insert("v".into(), json!(pct_to_iot(vol.min(100) as u8)));
                            }
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "step": 1,
                                    "sound": sound_obj,
                                }
                            })
                        }
                    }
                    "play_favorite" | "play_routine" => {
                        let fav_id = input
                            .get("routine_id")
                            .or_else(|| input.get("favorite_id"))
                            .and_then(Value::as_i64)
                            .or_else(|| {
                                let name_q = input
                                    .get("routine_name")
                                    .or_else(|| input.get("favorite_name"))
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                meta.routines
                                    .iter()
                                    .chain(meta.favorites.iter())
                                    .chain(meta.schedules.iter())
                                    .find(|f| {
                                        f.name.to_ascii_lowercase().contains(&name_q)
                                            || f.display_name.to_ascii_lowercase().contains(&name_q)
                                    })
                                    .map(|f| f.id)
                            })
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(
                                    "Specify a valid routine_id, favorite_id, or routine_name"
                                        .into(),
                                )
                            })?;
                        let step = input.get("step").and_then(Value::as_i64).unwrap_or(1);
                        json!({ "current": { "srId": fav_id, "step": step, "playing": "routine" } })
                    }
                    "set_color" => {
                        let r = input
                            .get("r")
                            .and_then(Value::as_u64)
                            .unwrap_or(255)
                            .min(255) as u8;
                        let g = input
                            .get("g")
                            .and_then(Value::as_u64)
                            .unwrap_or(140)
                            .min(255) as u8;
                        let b = input
                            .get("b")
                            .and_then(Value::as_u64)
                            .unwrap_or(60)
                            .min(255) as u8;
                        let bri = input
                            .get("brightness")
                            .and_then(Value::as_u64)
                            .unwrap_or(40)
                            .min(100) as u8;
                        if product == "restPlus" {
                            json!({
                                "isPowered": true,
                                "c": {
                                    "r": u8_to_iot(r),
                                    "g": u8_to_iot(g),
                                    "b": u8_to_iot(b),
                                    "i": pct_to_iot(bri),
                                    "W": false,
                                    "R": false
                                }
                            })
                        } else {
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "color": {
                                        "id": CUSTOM_COLOR_ID,
                                        "r": u8_to_iot(r),
                                        "g": u8_to_iot(g),
                                        "b": u8_to_iot(b),
                                        "i": pct_to_iot(bri),
                                        "w": 0
                                    }
                                }
                            })
                        }
                    }
                    "turn_light_off" => {
                        if product == "restPlus" {
                            json!({ "c": { "i": 0 } })
                        } else {
                            json!({
                                "current": {
                                    "color": { "id": NO_COLOR_ID, "r": 0, "g": 0, "b": 0, "w": 0 }
                                }
                            })
                        }
                    }
                    "stop_sound" => {
                        if product == "restPlus" {
                            json!({ "a": { "t": 0 } })
                        } else if product == "restMini" {
                            json!({ "current": { "playing": "none", "step": 0 } })
                        } else {
                            json!({
                                "current": {
                                    "playing": "remote",
                                    "sound": { "id": NO_SOUND_ID, "mute": false, "until": "indefinite" }
                                }
                            })
                        }
                    }
                    "turn_off" => {
                        if product == "restPlus" {
                            json!({ "isPowered": false })
                        } else {
                            json!({ "current": { "srId": 0, "step": 0, "playing": "none" } })
                        }
                    }
                    "set_toddler_lock" => {
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        json!({ "toddlerLockOn": enabled })
                    }
                    "set_clock" => {
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let bri = input
                            .get("brightness")
                            .and_then(Value::as_u64)
                            .unwrap_or(50)
                            .min(100) as u8;
                        if enabled {
                            json!({ "clock": { "flags": RIOT_FLAG_CLOCK_ON, "i": pct_to_iot(bri) } })
                        } else {
                            json!({ "clock": { "flags": 0, "i": 655 } })
                        }
                    }
                    "set_routine_enabled" => {
                        let routine_id = input
                            .get("routine_id")
                            .and_then(Value::as_i64)
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig("routine_id is required".into())
                            })?;
                        let enabled = input
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let target = meta
                            .routines
                            .iter()
                            .chain(meta.schedules.iter())
                            .chain(meta.favorites.iter())
                            .find(|r| r.id == routine_id)
                            .cloned()
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(format!(
                                    "Hatch routine {routine_id} not found"
                                ))
                            })?;
                        let mrd = json!({
                            "id": target.id,
                            "name": target.name,
                            "active": target.active,
                            "enabled": enabled,
                            "displayOrder": target.display_order,
                            "startTime": target.start_time_raw,
                            "endTime": target.end_time_raw,
                        });
                        let edit_res = self
                            .http
                            .post(format!(
                                "{HATCH_API_BASE}/service/app/routine/v2/editMultiple"
                            ))
                            .header("X-HatchBaby-Auth", &sess.auth_token)
                            .json(&json!({
                                "mrds": [mrd],
                                "type": target.routine_type,
                            }))
                            .send()
                            .await
                            .map_err(|e| {
                                IntegrationError::ConnectionFailed(format!(
                                    "Hatch routine update failed: {e}"
                                ))
                            })?;
                        if let Ok(edit_json) = edit_res.json::<Value>().await
                            && let Some(payload) = edit_json.get("payload")
                            && payload
                                .get("confirmDataVersion")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                            && let Some(dv) = payload.get("dataVersion").and_then(Value::as_str)
                        {
                            let _ = self
                                .http
                                .post(format!(
                                    "{HATCH_API_BASE}/service/app/routine/v2/confirmDataVersion"
                                ))
                                .header("X-HatchBaby-Auth", &sess.auth_token)
                                .json(&json!({
                                    "macAddress": meta.mac,
                                    "dataVersion": dv,
                                    "success": true,
                                    "returnAllRoutines": true,
                                }))
                                .send()
                                .await;
                        }
                        // Refresh cached metadata from Hatch Cloud so schedules reflect the change immediately
                        let refreshed_meta =
                            match self.fetch_account_devices(&sess.auth_token).await {
                                Ok(list) => {
                                    let found = list
                                        .iter()
                                        .find(|d| d.thing_name == meta.thing_name)
                                        .cloned();
                                    self.devices.write().await.insert(instance_id, list);
                                    found.unwrap_or_else(|| meta.clone())
                                }
                                Err(_) => meta.clone(),
                            };
                        let refreshed = self
                            .get_shadow(instance_id, &sess, &refreshed_meta.thing_name)
                            .await
                            .unwrap_or_else(|_| json!({}));
                        let state = parse_hatch_shadow(&refreshed_meta, &refreshed);
                        return Ok(ProviderCommandResult {
                            confirmed: true,
                            state_patch: Some(state.clone()),
                            output: state,
                        });
                    }
                    "refresh_routines" => {
                        let refreshed_meta =
                            match self.fetch_account_devices(&sess.auth_token).await {
                                Ok(list) => {
                                    let found = list
                                        .iter()
                                        .find(|d| d.thing_name == meta.thing_name)
                                        .cloned();
                                    self.devices.write().await.insert(instance_id, list);
                                    found.unwrap_or_else(|| meta.clone())
                                }
                                Err(_) => meta.clone(),
                            };
                        let refreshed = self
                            .get_shadow(instance_id, &sess, &refreshed_meta.thing_name)
                            .await
                            .unwrap_or_else(|_| json!({}));
                        let state = parse_hatch_shadow(&refreshed_meta, &refreshed);
                        return Ok(ProviderCommandResult {
                            confirmed: true,
                            state_patch: Some(state.clone()),
                            output: state,
                        });
                    }
                    other => {
                        return Err(IntegrationError::InvalidConfig(format!(
                            "Unsupported Hatch action '{other}'"
                        )));
                    }
                }
            }
            other => {
                return Err(IntegrationError::InvalidConfig(format!(
                    "Unsupported Hatch command '{other}'"
                )));
            }
        };

        let _resp = self
            .update_shadow(instance_id, &sess, &meta.thing_name, desired)
            .await?;
        let refreshed = self
            .get_shadow(instance_id, &sess, &meta.thing_name)
            .await
            .unwrap_or_else(|_| json!({}));
        let state = parse_hatch_shadow(&meta, &refreshed);

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(state.clone()),
            output: state,
        })
    }
}
