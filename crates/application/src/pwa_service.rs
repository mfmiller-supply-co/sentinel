use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use ciborium::Value as CborValue;
use hkdf::Hkdf;
use p256::ecdh::diffie_hellman;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{EncodedPoint, PublicKey, SecretKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_core::{ActorContext, ActorId, DomainError, DomainResult};
use sentinel_storage::{PushSubscriptionRecord, Store, UserPasskeyRecord};

const VAPID_PREF_KEY: &str = "pwa.vapid_keypair_v1";
const CHALLENGE_TTL: Duration = Duration::from_secs(300);

fn b64u_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn b64u_decode(input: &str) -> DomainResult<Vec<u8>> {
    let trimmed = input.trim();
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| URL_SAFE.decode(trimmed))
        .map_err(|e| DomainError::Validation(format!("invalid base64url data: {e}")))
}

// ── Public DTOs ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct VapidPublicKeyResponse {
    pub public_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SubscribePushRequest {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    #[serde(default)]
    pub device_label: String,
    #[serde(default = "default_true")]
    pub notify_doorbell: bool,
    #[serde(default)]
    pub notify_detections: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PushSubscriptionSummary {
    pub id: String,
    pub endpoint: String,
    pub device_label: String,
    pub notify_doorbell: bool,
    pub notify_detections: bool,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PushDispatchReport {
    pub attempted: usize,
    pub delivered: usize,
    pub pruned: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PasskeySummary {
    pub credential_id: String,
    pub label: String,
    pub transports: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PasskeyChallengeResponse {
    pub challenge_id: String,
    pub options: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FinishPasskeyRegisterRequest {
    pub challenge_id: String,
    pub credential_id: String,
    pub client_data_json: String,
    pub attestation_object: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub transports: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct StartPasskeyLoginRequest {
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FinishPasskeyLoginRequest {
    pub challenge_id: String,
    pub credential_id: String,
    pub client_data_json: String,
    pub authenticator_data: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushNotificationAction {
    pub action: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushNotificationPayload {
    pub title: String,
    pub body: String,
    pub url: String,
    pub tag: String,
    pub badge_increment: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<PushNotificationAction>,
}

/// Computes a short-lived keyed MAC for fetching a camera detection snapshot/thumbnail
/// from an OS push notification renderer (which may not send browser session cookies).
pub async fn sign_push_image_url(
    store: &Store,
    resource_id: sentinel_core::ResourceId,
    event_id: Option<&str>,
    ttl_secs: i64,
) -> Option<String> {
    let (sk, _) = load_or_create_vapid_keypair(store).await.ok()?;
    let exp = Utc::now().timestamp() + ttl_secs.clamp(60, 3600);
    let sig = compute_push_image_sig(&sk, resource_id, event_id, exp);
    let mut url = format!("/api/v1/pwa/push-image/{resource_id}?exp={exp}&sig={sig}");
    if let Some(eid) = event_id.filter(|s| !s.trim().is_empty()) {
        url.push_str("&event_id=");
        for b in eid.trim().bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.') {
                url.push(b as char);
            } else {
                url.push_str(&format!("%{b:02X}"));
            }
        }
    }
    Some(url)
}

pub async fn verify_push_image_sig(
    store: &Store,
    resource_id: sentinel_core::ResourceId,
    event_id: Option<&str>,
    exp: i64,
    sig: &str,
) -> bool {
    if Utc::now().timestamp() > exp {
        return false;
    }
    let Ok((sk, _)) = load_or_create_vapid_keypair(store).await else {
        return false;
    };
    let expected = compute_push_image_sig(&sk, resource_id, event_id, exp);
    let a = expected.as_bytes();
    let b = sig.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn compute_push_image_sig(
    sk: &SecretKey,
    resource_id: sentinel_core::ResourceId,
    event_id: Option<&str>,
    exp: i64,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sentinel-push-image-v1:");
    hasher.update(sk.to_bytes());
    hasher.update(b":");
    hasher.update(resource_id.to_string().as_bytes());
    hasher.update(b":");
    hasher.update(event_id.unwrap_or("").trim().as_bytes());
    hasher.update(b":");
    hasher.update(exp.to_string().as_bytes());
    b64u_encode(&hasher.finalize())
}

// ── Pending WebAuthn Challenge Store ─────────────────────────────────────────

#[derive(Debug, Clone)]
struct PendingWebAuthnChallenge {
    challenge_b64u: String,
    user_id: Option<ActorId>,
    rp_id: String,
    expected_origin: String,
    kind: ChallengeKind,
    expires_at: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChallengeKind {
    Register,
    Login,
}

#[derive(Default)]
pub struct WebAuthnChallengeStore {
    inner: Mutex<HashMap<String, PendingWebAuthnChallenge>>,
}

impl WebAuthnChallengeStore {
    fn insert(&self, id: String, challenge: PendingWebAuthnChallenge) {
        let now = Instant::now();
        let mut map = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, v| v.expires_at > now);
        map.insert(id, challenge);
    }

    fn take(&self, id: &str) -> Option<PendingWebAuthnChallenge> {
        let now = Instant::now();
        let mut map = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, v| v.expires_at > now);
        map.remove(id)
    }
}

// ── VAPID Keypair Persistence (Encrypted at Rest in SQLite) ──────────────────

pub async fn load_or_create_vapid_keypair(store: &Store) -> DomainResult<(SecretKey, String)> {
    if let Some(val) = store
        .get_preference(VAPID_PREF_KEY)
        .await
        .map_err(|e| DomainError::Internal(e.to_string()))?
        && let Some(enc) = val.get("encrypted_priv_hex").and_then(Value::as_str)
        && let Ok(priv_hex) = store.secrets().decrypt_string(enc)
        && let Ok(raw) = hex::decode(priv_hex.trim())
        && let Ok(sk) = SecretKey::from_slice(&raw)
    {
        let pub_b64u = b64u_encode(sk.public_key().to_encoded_point(false).as_bytes());
        return Ok((sk, pub_b64u));
    }

    let mut raw = [0u8; 32];
    rand::rng().fill_bytes(&mut raw);
    let sk = SecretKey::from_slice(&raw)
        .map_err(|e| DomainError::Internal(format!("failed to generate VAPID key: {e}")))?;
    let priv_hex = hex::encode(sk.to_bytes());
    let enc = store
        .secrets()
        .encrypt_string(&priv_hex)
        .map_err(|e| DomainError::Internal(e.to_string()))?;
    store
        .set_preference(
            VAPID_PREF_KEY.to_string(),
            json!({
                "schema_version": 1,
                "encrypted_priv_hex": enc,
            }),
        )
        .await
        .map_err(|e| DomainError::Internal(e.to_string()))?;
    let pub_b64u = b64u_encode(sk.public_key().to_encoded_point(false).as_bytes());
    Ok((sk, pub_b64u))
}

// ── RFC 8292 VAPID JWT & RFC 8291 aes128gcm Payload Encryption ───────────────

pub fn build_vapid_auth_header(
    vapid_secret: &SecretKey,
    vapid_pub_b64u: &str,
    endpoint: &str,
    subject: &str,
) -> DomainResult<String> {
    let parsed = reqwest::Url::parse(endpoint)
        .map_err(|e| DomainError::Validation(format!("invalid push endpoint URL: {e}")))?;
    let origin = parsed.origin().ascii_serialization();
    if !origin.starts_with("https://") {
        return Err(DomainError::Validation(
            "push subscription endpoint must use HTTPS".into(),
        ));
    }

    let header_b64u = b64u_encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let exp = Utc::now().timestamp() + 12 * 3600;
    let claims = json!({
        "aud": origin,
        "exp": exp,
        "sub": subject,
    });
    let claims_bytes =
        serde_json::to_vec(&claims).map_err(|e| DomainError::Internal(e.to_string()))?;
    let claims_b64u = b64u_encode(&claims_bytes);
    let signing_input = format!("{header_b64u}.{claims_b64u}");

    let signing_key = SigningKey::from(vapid_secret);
    let sig: Signature = signing_key.sign(signing_input.as_bytes());
    let sig_b64u = b64u_encode(&sig.to_bytes());
    Ok(format!(
        "vapid t={signing_input}.{sig_b64u}, k={vapid_pub_b64u}"
    ))
}

pub fn encrypt_web_push_aes128gcm(
    ua_p256dh_b64u: &str,
    ua_auth_b64u: &str,
    payload: &[u8],
) -> DomainResult<Vec<u8>> {
    let ua_pub_bytes = b64u_decode(ua_p256dh_b64u)?;
    if ua_pub_bytes.len() != 65 {
        return Err(DomainError::Validation(
            "subscriber p256dh key must be 65 uncompressed bytes".into(),
        ));
    }
    let auth_secret = b64u_decode(ua_auth_b64u)?;
    if auth_secret.len() != 16 {
        return Err(DomainError::Validation(
            "subscriber auth secret must be 16 bytes".into(),
        ));
    }
    let ua_pub = PublicKey::from_sec1_bytes(&ua_pub_bytes)
        .map_err(|e| DomainError::Validation(format!("invalid subscriber P-256 key: {e}")))?;

    let mut as_raw = [0u8; 32];
    let mut salt = [0u8; 16];
    let mut rng = rand::rng();
    rng.fill_bytes(&mut as_raw);
    rng.fill_bytes(&mut salt);

    let as_secret = SecretKey::from_slice(&as_raw)
        .map_err(|e| DomainError::Internal(format!("ephemeral key error: {e}")))?;
    let as_pub_encoded = as_secret.public_key().to_encoded_point(false);
    let as_pub_bytes = as_pub_encoded.as_bytes();

    let shared = diffie_hellman(as_secret.to_nonzero_scalar(), ua_pub.as_affine());

    // RFC 8291 Section 3.3: IKM = HKDF-Expand(PRK_key, "WebPush: info\0" || ua_public || as_public, 32)
    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\x00");
    key_info.extend_from_slice(&ua_pub_bytes);
    key_info.extend_from_slice(as_pub_bytes);

    let hk_key = Hkdf::<Sha256>::new(Some(&auth_secret), shared.raw_secret_bytes());
    let mut ikm = [0u8; 32];
    hk_key
        .expand(&key_info, &mut ikm)
        .map_err(|_| DomainError::Internal("HKDF key derivation failed".into()))?;

    // RFC 8291 Section 3.4: CEK (16 bytes) and Nonce (12 bytes)
    let hk_content = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    hk_content
        .expand(b"Content-Encoding: aes128gcm\x00", &mut cek)
        .map_err(|_| DomainError::Internal("HKDF CEK derivation failed".into()))?;
    hk_content
        .expand(b"Content-Encoding: nonce\x00", &mut nonce_bytes)
        .map_err(|_| DomainError::Internal("HKDF nonce derivation failed".into()))?;

    // RFC 8188 final record delimiter 0x02
    let mut padded = Vec::with_capacity(payload.len() + 1);
    padded.extend_from_slice(payload);
    padded.push(0x02);

    let cipher = Aes128Gcm::new_from_slice(&cek)
        .map_err(|_| DomainError::Internal("AES-128-GCM init failed".into()))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), padded.as_slice())
        .map_err(|_| DomainError::Internal("Web Push payload encryption failed".into()))?;

    // Content-Coding Header: salt (16) || rs (4, 4096) || idlen (1, 65) || keyid (65) || ciphertext
    let mut body = Vec::with_capacity(16 + 4 + 1 + 65 + ciphertext.len());
    body.extend_from_slice(&salt);
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(65u8);
    body.extend_from_slice(as_pub_bytes);
    body.extend_from_slice(&ciphertext);
    Ok(body)
}

pub async fn dispatch_web_push(
    store: &Store,
    http: &reqwest::Client,
    subs: Vec<PushSubscriptionRecord>,
    payload: &PushNotificationPayload,
) -> DomainResult<PushDispatchReport> {
    if subs.is_empty() {
        return Ok(PushDispatchReport {
            attempted: 0,
            delivered: 0,
            pruned: 0,
        });
    }
    let (vapid_secret, vapid_pub_b64u) = load_or_create_vapid_keypair(store).await?;
    let payload_bytes =
        serde_json::to_vec(payload).map_err(|e| DomainError::Internal(e.to_string()))?;

    let mut delivered = 0usize;
    let mut pruned = 0usize;
    let attempted = subs.len();

    let vapid_subject = std::env::var("SENTINEL_VAPID_SUBJECT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| {
            (s.starts_with("mailto:") || s.starts_with("https://"))
                && !s.contains("localhost")
                && !s.ends_with(".invalid")
        })
        .unwrap_or_else(|| "https://github.com/mfmiller-supply-co/sentinel".to_string());

    for sub in subs {
        let Ok(auth_header) = build_vapid_auth_header(
            &vapid_secret,
            &vapid_pub_b64u,
            &sub.endpoint,
            &vapid_subject,
        ) else {
            continue;
        };
        let Ok(encrypted) =
            encrypt_web_push_aes128gcm(&sub.p256dh, &sub.auth_secret, &payload_bytes)
        else {
            continue;
        };

        let resp = http
            .post(&sub.endpoint)
            .header("Authorization", auth_header)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("TTL", "60")
            .header("Urgency", "high")
            .body(encrypted)
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                delivered += 1;
                let _ = store.touch_push_subscription(sub.endpoint).await;
            }
            Ok(r) if r.status().as_u16() == 404 || r.status().as_u16() == 410 => {
                pruned += 1;
                let _ = store
                    .delete_push_subscription_by_endpoint(sub.endpoint)
                    .await;
            }
            Ok(r) => {
                let status = r.status();
                let resp_body = r.text().await.unwrap_or_default();
                tracing::warn!(
                    status = %status,
                    body = %resp_body.chars().take(240).collect::<String>(),
                    device = %sub.device_label,
                    "Web Push endpoint returned non-success status"
                );
            }
            Err(err) => {
                tracing::warn!(error = %err, device = %sub.device_label, "Web Push network failure");
            }
        }
    }

    Ok(PushDispatchReport {
        attempted,
        delivered,
        pruned,
    })
}

// ── W3C WebAuthn Passkeys (ES256 / P-256) ────────────────────────────────────

pub fn start_passkey_registration(
    challenges: &WebAuthnChallengeStore,
    actor: &ActorContext,
    username: &str,
    display_name: Option<&str>,
    existing_cred_ids: &[String],
    rp_id: &str,
    origin: &str,
) -> PasskeyChallengeResponse {
    let mut challenge_raw = [0u8; 32];
    rand::rng().fill_bytes(&mut challenge_raw);
    let challenge_b64u = b64u_encode(&challenge_raw);
    let challenge_id = Uuid::new_v4().to_string();

    challenges.insert(
        challenge_id.clone(),
        PendingWebAuthnChallenge {
            challenge_b64u: challenge_b64u.clone(),
            user_id: Some(actor.actor_id),
            rp_id: rp_id.to_string(),
            expected_origin: origin.to_string(),
            kind: ChallengeKind::Register,
            expires_at: Instant::now() + CHALLENGE_TTL,
        },
    );

    let exclude: Vec<Value> = existing_cred_ids
        .iter()
        .map(|id| json!({ "type": "public-key", "id": id }))
        .collect();

    let options = json!({
        "challenge": challenge_b64u,
        "rp": {
            "name": "Sentinel",
            "id": rp_id,
        },
        "user": {
            "id": b64u_encode(actor.actor_id.to_string().as_bytes()),
            "name": username,
            "displayName": display_name.unwrap_or(username),
        },
        "pubKeyCredParams": [
            { "type": "public-key", "alg": -7 }
        ],
        "timeout": 120000,
        "attestation": "none",
        "excludeCredentials": exclude,
        "authenticatorSelection": {
            "residentKey": "preferred",
            "requireResidentKey": false,
            "userVerification": "preferred",
        }
    });

    PasskeyChallengeResponse {
        challenge_id,
        options,
    }
}

pub fn verify_passkey_registration(
    challenges: &WebAuthnChallengeStore,
    actor: &ActorContext,
    req: &FinishPasskeyRegisterRequest,
) -> DomainResult<UserPasskeyRecord> {
    let pending = challenges
        .take(&req.challenge_id)
        .ok_or_else(|| DomainError::Validation("passkey registration challenge expired".into()))?;
    if pending.kind != ChallengeKind::Register || pending.user_id != Some(actor.actor_id) {
        return Err(DomainError::Forbidden(
            "passkey registration challenge mismatch".into(),
        ));
    }

    let client_data_bytes = b64u_decode(&req.client_data_json)?;
    let client_data: Value = serde_json::from_slice(&client_data_bytes)
        .map_err(|e| DomainError::Validation(format!("invalid clientDataJSON: {e}")))?;

    if client_data.get("type").and_then(Value::as_str) != Some("webauthn.create") {
        return Err(DomainError::Validation(
            "unexpected WebAuthn ceremony type".into(),
        ));
    }
    if client_data.get("challenge").and_then(Value::as_str) != Some(pending.challenge_b64u.as_str())
    {
        return Err(DomainError::Validation(
            "WebAuthn challenge mismatch".into(),
        ));
    }
    if client_data.get("origin").and_then(Value::as_str) != Some(pending.expected_origin.as_str()) {
        return Err(DomainError::Validation("WebAuthn origin mismatch".into()));
    }

    let att_bytes = b64u_decode(&req.attestation_object)?;
    let att_cbor: CborValue = ciborium::de::from_reader(att_bytes.as_slice())
        .map_err(|e| DomainError::Validation(format!("invalid attestationObject CBOR: {e}")))?;
    let auth_data = extract_cbor_bytes_field(&att_cbor, "authData")?;

    let (parsed_cred_id, sign_count, pubkey_65) =
        parse_attested_auth_data(&auth_data, &pending.rp_id)?;
    let cred_id_b64u = b64u_encode(&parsed_cred_id);
    if !req.credential_id.trim().is_empty() && req.credential_id.trim() != cred_id_b64u {
        return Err(DomainError::Validation(
            "credential ID mismatch with authenticator data".into(),
        ));
    }

    let clean_label = if req.label.trim().is_empty() {
        "Face ID / Passkey".to_string()
    } else {
        req.label.trim().chars().take(64).collect()
    };

    Ok(UserPasskeyRecord {
        credential_id: cred_id_b64u,
        user_id: actor.actor_id,
        public_key_hex: hex::encode(pubkey_65),
        sign_count,
        label: clean_label,
        transports: req.transports.clone(),
        created_at: Utc::now(),
        last_used_at: None,
    })
}

pub fn start_passkey_login(
    challenges: &WebAuthnChallengeStore,
    allow_cred_ids: &[String],
    rp_id: &str,
    origin: &str,
) -> PasskeyChallengeResponse {
    let mut challenge_raw = [0u8; 32];
    rand::rng().fill_bytes(&mut challenge_raw);
    let challenge_b64u = b64u_encode(&challenge_raw);
    let challenge_id = Uuid::new_v4().to_string();

    challenges.insert(
        challenge_id.clone(),
        PendingWebAuthnChallenge {
            challenge_b64u: challenge_b64u.clone(),
            user_id: None,
            rp_id: rp_id.to_string(),
            expected_origin: origin.to_string(),
            kind: ChallengeKind::Login,
            expires_at: Instant::now() + CHALLENGE_TTL,
        },
    );

    let allow: Vec<Value> = allow_cred_ids
        .iter()
        .map(|id| json!({ "type": "public-key", "id": id }))
        .collect();

    let options = json!({
        "challenge": challenge_b64u,
        "rpId": rp_id,
        "timeout": 120000,
        "userVerification": "preferred",
        "allowCredentials": allow,
    });

    PasskeyChallengeResponse {
        challenge_id,
        options,
    }
}

pub fn verify_passkey_assertion(
    challenges: &WebAuthnChallengeStore,
    passkey: &UserPasskeyRecord,
    req: &FinishPasskeyLoginRequest,
) -> DomainResult<u32> {
    let pending = challenges
        .take(&req.challenge_id)
        .ok_or_else(|| DomainError::Unauthorized("passkey login challenge expired".into()))?;
    if pending.kind != ChallengeKind::Login {
        return Err(DomainError::Unauthorized(
            "invalid WebAuthn challenge type".into(),
        ));
    }

    let client_data_bytes = b64u_decode(&req.client_data_json)?;
    let client_data: Value = serde_json::from_slice(&client_data_bytes)
        .map_err(|e| DomainError::Unauthorized(format!("invalid clientDataJSON: {e}")))?;
    if client_data.get("type").and_then(Value::as_str) != Some("webauthn.get") {
        return Err(DomainError::Unauthorized(
            "unexpected WebAuthn assertion type".into(),
        ));
    }
    if client_data.get("challenge").and_then(Value::as_str) != Some(pending.challenge_b64u.as_str())
    {
        return Err(DomainError::Unauthorized(
            "WebAuthn challenge mismatch".into(),
        ));
    }
    if client_data.get("origin").and_then(Value::as_str) != Some(pending.expected_origin.as_str()) {
        return Err(DomainError::Unauthorized("WebAuthn origin mismatch".into()));
    }

    let auth_data = b64u_decode(&req.authenticator_data)?;
    if auth_data.len() < 37 {
        return Err(DomainError::Unauthorized(
            "authenticatorData too short".into(),
        ));
    }

    let expected_rp_hash = Sha256::digest(pending.rp_id.as_bytes());
    if auth_data[..32] != expected_rp_hash[..] {
        return Err(DomainError::Unauthorized(
            "authenticator rpIdHash mismatch".into(),
        ));
    }
    let flags = auth_data[32];
    if (flags & 0x01) == 0 {
        return Err(DomainError::Unauthorized(
            "user presence flag not set on passkey assertion".into(),
        ));
    }
    let sign_count =
        u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    if passkey.sign_count > 0 && sign_count > 0 && sign_count <= passkey.sign_count {
        return Err(DomainError::Unauthorized(
            "passkey replay counter check failed".into(),
        ));
    }

    let pubkey_bytes = hex::decode(&passkey.public_key_hex)
        .map_err(|_| DomainError::Internal("corrupted stored passkey public key".into()))?;
    let point = EncodedPoint::from_bytes(&pubkey_bytes)
        .map_err(|_| DomainError::Internal("invalid stored P-256 point".into()))?;
    let verifying_key = VerifyingKey::from_encoded_point(&point)
        .map_err(|_| DomainError::Internal("invalid stored P-256 verifying key".into()))?;

    let sig_bytes = b64u_decode(&req.signature)?;
    let sig = Signature::from_der(&sig_bytes)
        .or_else(|_| Signature::from_slice(&sig_bytes))
        .map_err(|_| DomainError::Unauthorized("invalid ECDSA signature format".into()))?;

    let client_hash = Sha256::digest(&client_data_bytes);
    let mut signed_msg = Vec::with_capacity(auth_data.len() + 32);
    signed_msg.extend_from_slice(&auth_data);
    signed_msg.extend_from_slice(&client_hash);

    verifying_key
        .verify(&signed_msg, &sig)
        .map_err(|_| DomainError::Unauthorized("passkey signature verification failed".into()))?;

    Ok(sign_count)
}

fn extract_cbor_bytes_field(cbor: &CborValue, key: &str) -> DomainResult<Vec<u8>> {
    let CborValue::Map(entries) = cbor else {
        return Err(DomainError::Validation("CBOR object expected".into()));
    };
    for (k, v) in entries {
        if let CborValue::Text(s) = k
            && s == key
            && let CborValue::Bytes(bytes) = v
        {
            return Ok(bytes.clone());
        }
    }
    Err(DomainError::Validation(format!(
        "missing '{key}' byte field in attestationObject"
    )))
}

fn parse_attested_auth_data(
    auth_data: &[u8],
    rp_id: &str,
) -> DomainResult<(Vec<u8>, u32, [u8; 65])> {
    if auth_data.len() < 55 {
        return Err(DomainError::Validation(
            "authenticator data too short for attested credential".into(),
        ));
    }
    let expected_rp_hash = Sha256::digest(rp_id.as_bytes());
    if auth_data[..32] != expected_rp_hash[..] {
        return Err(DomainError::Validation("rpIdHash mismatch".into()));
    }
    let flags = auth_data[32];
    if (flags & 0x01) == 0 || (flags & 0x40) == 0 {
        return Err(DomainError::Validation(
            "authenticator did not include attested credential data".into(),
        ));
    }
    let sign_count =
        u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    let cred_len = usize::from(u16::from_be_bytes([auth_data[53], auth_data[54]]));
    let cred_end = 55 + cred_len;
    if auth_data.len() <= cred_end {
        return Err(DomainError::Validation(
            "truncated credential ID in authenticator data".into(),
        ));
    }
    let cred_id = auth_data[55..cred_end].to_vec();
    let cose_slice = &auth_data[cred_end..];
    let cose: CborValue = ciborium::de::from_reader(cose_slice)
        .map_err(|e| DomainError::Validation(format!("invalid COSE public key CBOR: {e}")))?;

    let CborValue::Map(entries) = cose else {
        return Err(DomainError::Validation(
            "COSE key must be a CBOR map".into(),
        ));
    };

    let mut kty: Option<i128> = None;
    let mut alg: Option<i128> = None;
    let mut crv: Option<i128> = None;
    let mut x_coord: Option<Vec<u8>> = None;
    let mut y_coord: Option<Vec<u8>> = None;

    for (k, v) in entries {
        let CborValue::Integer(ki) = k else { continue };
        let key_num = i128::from(ki);
        match (key_num, v) {
            (1, CborValue::Integer(n)) => kty = Some(i128::from(n)),
            (3, CborValue::Integer(n)) => alg = Some(i128::from(n)),
            (-1, CborValue::Integer(n)) => crv = Some(i128::from(n)),
            (-2, CborValue::Bytes(b)) => x_coord = Some(b),
            (-3, CborValue::Bytes(b)) => y_coord = Some(b),
            _ => {}
        }
    }

    if kty != Some(2) || alg != Some(-7) || crv != Some(1) {
        return Err(DomainError::Validation(
            "only ES256 (P-256) passkeys are supported".into(),
        ));
    }
    let (Some(x), Some(y)) = (x_coord, y_coord) else {
        return Err(DomainError::Validation(
            "missing X/Y coordinates in COSE public key".into(),
        ));
    };
    if x.len() != 32 || y.len() != 32 {
        return Err(DomainError::Validation(
            "invalid P-256 coordinate length".into(),
        ));
    }

    let mut sec1 = [0u8; 65];
    sec1[0] = 0x04;
    sec1[1..33].copy_from_slice(&x);
    sec1[33..65].copy_from_slice(&y);

    let pt = EncodedPoint::from_bytes(sec1)
        .map_err(|_| DomainError::Validation("invalid P-256 public key point".into()))?;
    let _ = VerifyingKey::from_encoded_point(&pt)
        .map_err(|_| DomainError::Validation("P-256 public key not on curve".into()))?;

    Ok((cred_id, sign_count, sec1))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn web_push_vapid_and_aes128gcm_encryption_roundtrip() {
        let mut vapid_raw = [0u8; 32];
        let mut ua_raw = [0u8; 32];
        let mut auth = [0u8; 16];
        rand::rng().fill_bytes(&mut vapid_raw);
        rand::rng().fill_bytes(&mut ua_raw);
        rand::rng().fill_bytes(&mut auth);

        let vapid_sk = SecretKey::from_slice(&vapid_raw).unwrap();
        let vapid_pub = b64u_encode(vapid_sk.public_key().to_encoded_point(false).as_bytes());
        let header = build_vapid_auth_header(
            &vapid_sk,
            &vapid_pub,
            "https://web.push.apple.com/QBSomeToken",
            "mailto:sentinel@localhost.invalid",
        )
        .unwrap();
        assert!(header.starts_with("vapid t="));
        assert!(header.contains(&format!(", k={vapid_pub}")));

        let ua_sk = SecretKey::from_slice(&ua_raw).unwrap();
        let ua_pub_b64u = b64u_encode(ua_sk.public_key().to_encoded_point(false).as_bytes());
        let auth_b64u = b64u_encode(&auth);

        let ciphertext =
            encrypt_web_push_aes128gcm(&ua_pub_b64u, &auth_b64u, br#"{"title":"Front Door"}"#)
                .unwrap();
        // 16 salt + 4 rs + 1 idlen + 65 pubkey + payload + 1 pad + 16 gcm tag
        assert!(ciphertext.len() > 100);
        assert_eq!(ciphertext[20], 65);
    }

    #[test]
    fn webauthn_passkey_assertion_verifies_es256_signature() {
        let store = WebAuthnChallengeStore::default();
        let start = start_passkey_login(
            &store,
            &[],
            "sentinel.example.test",
            "https://sentinel.example.test",
        );
        let challenge = start.options["challenge"].as_str().unwrap();

        let mut sk_raw = [0u8; 32];
        rand::rng().fill_bytes(&mut sk_raw);
        let sk = SecretKey::from_slice(&sk_raw).unwrap();
        let signing_key = SigningKey::from(&sk);
        let pub_hex = hex::encode(sk.public_key().to_encoded_point(false).as_bytes());

        let client_data = json!({
            "type": "webauthn.get",
            "challenge": challenge,
            "origin": "https://sentinel.example.test",
        });
        let client_bytes = serde_json::to_vec(&client_data).unwrap();

        let mut auth_data = Vec::new();
        auth_data.extend_from_slice(&Sha256::digest(b"sentinel.example.test"));
        auth_data.push(0x05); // UP + UV
        auth_data.extend_from_slice(&7u32.to_be_bytes());

        let mut signed = auth_data.clone();
        signed.extend_from_slice(&Sha256::digest(&client_bytes));
        let sig: Signature = signing_key.sign(&signed);
        let der = sig.to_der();

        let pk = UserPasskeyRecord {
            credential_id: "cred-1".into(),
            user_id: ActorId::new(),
            public_key_hex: pub_hex,
            sign_count: 5,
            label: "iPhone Face ID".into(),
            transports: vec!["internal".into()],
            created_at: Utc::now(),
            last_used_at: None,
        };

        let req = FinishPasskeyLoginRequest {
            challenge_id: start.challenge_id,
            credential_id: "cred-1".into(),
            client_data_json: b64u_encode(&client_bytes),
            authenticator_data: b64u_encode(&auth_data),
            signature: b64u_encode(der.as_bytes()),
        };

        let next_count = verify_passkey_assertion(&store, &pk, &req).unwrap();
        assert_eq!(next_count, 7);
    }
}
