//! Pure-Rust HAP-IP Controller Client (HomeKit Accessory Protocol R2).
//!
//! Enables Sentinel to natively pair with and control local HomeKit-over-IP accessories
//! — including the Ecobee Smart Thermostat Premium and HomeKit smart outlets — 100% locally
//! on the LAN with zero cloud dependency and zero vendor API keys.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use utoipa::ToSchema;
use uuid::Uuid;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519Secret};

use crate::crypto::{
    HapCryptoError, HapSessionCipher, SrpClientHelper, aead_decrypt, aead_encrypt, hkdf_sha512,
};
use crate::tlv8;

const HAP_IO_TIMEOUT: Duration = Duration::from_secs(12);

static HAP_ENDPOINT_CACHE: OnceLock<Mutex<HashMap<String, (String, u16)>>> = OnceLock::new();

fn hap_cache_key(accessory_id: &str) -> String {
    accessory_id.trim().to_ascii_uppercase()
}

fn get_cached_hap_endpoint(accessory_id: &str) -> Option<(String, u16)> {
    let key = hap_cache_key(accessory_id);
    if key.is_empty() {
        return None;
    }
    HAP_ENDPOINT_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|map| map.get(&key).cloned())
}

fn cache_hap_endpoint(accessory_id: &str, host: String, port: u16) {
    let key = hap_cache_key(accessory_id);
    if key.is_empty() || host.trim().is_empty() || port == 0 {
        return;
    }
    if let Ok(mut map) = HAP_ENDPOINT_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    {
        map.insert(key, (host, port));
    }
}

/// Resolves a HAP-IP accessory's live `(host, port)` via mDNS `_hap._tcp.local.` matching
/// its immutable HomeKit `id` TXT record (handles Ecobee ephemeral TCP port rotation after reboots).
async fn resolve_hap_endpoint_via_mdns(
    accessory_id: &str,
    fallback_host: &str,
) -> Option<(String, u16)> {
    let target_id = hap_cache_key(accessory_id);
    if target_id.is_empty() {
        return None;
    }
    let fallback = fallback_host.trim().to_string();
    tokio::task::spawn_blocking(move || {
        let daemon = mdns_sd::ServiceDaemon::new().ok()?;
        let receiver = daemon.browse("_hap._tcp.local.").ok()?;
        let deadline = std::time::Instant::now() + Duration::from_millis(2400);
        let mut found: Option<(String, u16)> = None;
        while std::time::Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            match receiver.recv_timeout(remaining.min(Duration::from_millis(300))) {
                Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                    let txt_id = info
                        .get_property_val_str("id")
                        .map(hap_cache_key)
                        .unwrap_or_default();
                    if txt_id == target_id && info.get_port() > 0 {
                        let resolved_ip = info
                            .get_addresses_v4()
                            .into_iter()
                            .find(|ip| !ip.is_loopback() && !ip.is_link_local())
                            .map(|ip| ip.to_string())
                            .unwrap_or_else(|| fallback.clone());
                        found = Some((resolved_ip, info.get_port()));
                        break;
                    }
                }
                Ok(_) => {}
                Err(_) => continue,
            }
        }
        let _ = daemon.shutdown();
        found
    })
    .await
    .ok()
    .flatten()
}

#[derive(Debug, Error)]
pub enum HapClientError {
    #[error("invalid setup code (expected 8 digits, e.g. 123-45-678)")]
    InvalidSetupCode,
    #[error("connection to {addr} failed: {source}")]
    Connect {
        addr: String,
        #[source]
        source: std::io::Error,
    },
    #[error("I/O timeout talking to HAP accessory")]
    Timeout,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("malformed HTTP response from HAP accessory: {0}")]
    Http(String),
    #[error("HAP pairing error (code 0x{code:02X}): {message}")]
    PairingError { code: u8, message: String },
    #[error("HAP cryptographic verification failed: {0}")]
    Crypto(#[from] HapCryptoError),
    #[error("TLV8 decode error: {0}")]
    Tlv(String),
    #[error("invalid pairing credentials: {0}")]
    InvalidCredentials(String),
    #[error("invalid JSON payload from accessory: {0}")]
    Json(String),
}

/// Persistent pairing credentials produced by `pair_setup` and stored encrypted in Sentinel's vault.
/// Field names include `private_key` so Sentinel's redactor masks secrets automatically.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HapPairingCredentials {
    pub host: String,
    pub port: u16,
    pub controller_id: String,
    pub controller_private_key_hex: String,
    pub accessory_id: String,
    pub accessory_ltpk_hex: String,
}

/// Formats an 8-digit HomeKit setup code into canonical `XXX-XX-XXX` form.
pub fn normalize_setup_code(raw: &str) -> Result<String, HapClientError> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    if digits.len() != 8 {
        return Err(HapClientError::InvalidSetupCode);
    }
    Ok(format!(
        "{}-{}-{}",
        &digits[0..3],
        &digits[3..5],
        &digits[5..8]
    ))
}

/// Normalizes a full or short Apple Base UUID (`0000004A-0000-1000-8000-0026BB765291` or `4A`)
/// to its canonical uppercase short hex identifier (`4A`).
#[must_use]
pub fn normalize_hap_uuid(raw: &str) -> String {
    let upper = raw.trim().to_ascii_uppercase();
    if let Some(prefix) = upper.strip_suffix("-0000-1000-8000-0026BB765291") {
        let stripped = prefix.trim_start_matches('0');
        return if stripped.is_empty() {
            "0".into()
        } else {
            stripped.into()
        };
    }
    let stripped = upper.trim_start_matches('0');
    if stripped.is_empty() {
        "0".into()
    } else {
        stripped.into()
    }
}

/// Executes full HAP-IP Pair-Setup (M1..M6) against a HomeKit IP accessory (e.g., Ecobee Premium).
pub async fn pair_setup(
    host: &str,
    port: u16,
    setup_code: &str,
) -> Result<HapPairingCredentials, HapClientError> {
    let pin = normalize_setup_code(setup_code)?;
    let addr = format!("{host}:{port}");
    let mut stream = tokio::time::timeout(HAP_IO_TIMEOUT, TcpStream::connect(&addr))
        .await
        .map_err(|_| HapClientError::Timeout)?
        .map_err(|source| HapClientError::Connect {
            addr: addr.clone(),
            source,
        })?;
    let _ = stream.set_nodelay(true);

    // M1: Client -> Accessory [STATE=1, METHOD=0]
    let m1_body = tlv8::encode(&[(tlv8::tag::STATE, &[1]), (tlv8::tag::METHOD, &[0])]);
    let m2_resp = send_plain_http(&mut stream, "POST", "/pair-setup", &addr, &m1_body).await?;
    let m2 = parse_tlv_checked(&m2_resp.body)?;

    let salt = m2
        .get(&tlv8::tag::SALT)
        .ok_or_else(|| HapClientError::Tlv("missing SALT in M2".into()))?;
    let server_b = m2
        .get(&tlv8::tag::PUBLIC_KEY)
        .ok_or_else(|| HapClientError::Tlv("missing PUBLIC_KEY in M2".into()))?;

    // M3: SRP-6a client public key A + proof M1
    let (a_pub, client_m1, expected_m2, k_sess) = SrpClientHelper::compute_m3(&pin, salt, server_b);
    let m3_body = tlv8::encode(&[
        (tlv8::tag::STATE, &[3]),
        (tlv8::tag::PUBLIC_KEY, &a_pub),
        (tlv8::tag::PROOF, &client_m1),
    ]);
    let m4_resp = send_plain_http(&mut stream, "POST", "/pair-setup", &addr, &m3_body).await?;
    let m4 = parse_tlv_checked(&m4_resp.body)?;

    let server_proof = m4
        .get(&tlv8::tag::PROOF)
        .ok_or_else(|| HapClientError::Tlv("missing PROOF in M4".into()))?;
    if !bool::from(server_proof.as_slice().ct_eq(&expected_m2)) {
        return Err(HapClientError::Crypto(HapCryptoError::SrpAuthFailed));
    }

    // M5: Controller Ed25519 identity exchange
    let mut sk_bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut sk_bytes);
    let signing_key = SigningKey::from_bytes(&sk_bytes);
    let verifying_key = signing_key.verifying_key();
    let controller_id = Uuid::new_v4().to_string().to_ascii_uppercase();

    let ios_device_x = hkdf_sha512(
        &k_sess,
        b"Pair-Setup-Controller-Sign-Salt",
        b"Pair-Setup-Controller-Sign-Info",
    );
    let mut ios_device_info = Vec::with_capacity(32 + controller_id.len() + 32);
    ios_device_info.extend_from_slice(&ios_device_x);
    ios_device_info.extend_from_slice(controller_id.as_bytes());
    ios_device_info.extend_from_slice(verifying_key.as_bytes());
    let sig: Signature = signing_key.sign(&ios_device_info);

    let sub_tlv = tlv8::encode(&[
        (tlv8::tag::IDENTIFIER, controller_id.as_bytes()),
        (tlv8::tag::PUBLIC_KEY, verifying_key.as_bytes()),
        (tlv8::tag::SIGNATURE, &sig.to_bytes()),
    ]);
    let session_key = hkdf_sha512(
        &k_sess,
        b"Pair-Setup-Encrypt-Salt",
        b"Pair-Setup-Encrypt-Info",
    );
    let encrypted_m5 = aead_encrypt(&session_key, b"PS-Msg05", &[], &sub_tlv)?;

    let m5_body = tlv8::encode(&[
        (tlv8::tag::STATE, &[5]),
        (tlv8::tag::ENCRYPTED_DATA, &encrypted_m5),
    ]);
    let m6_resp = send_plain_http(&mut stream, "POST", "/pair-setup", &addr, &m5_body).await?;
    let m6 = parse_tlv_checked(&m6_resp.body)?;

    let enc_m6 = m6
        .get(&tlv8::tag::ENCRYPTED_DATA)
        .ok_or_else(|| HapClientError::Tlv("missing ENCRYPTED_DATA in M6".into()))?;
    let dec_m6 = aead_decrypt(&session_key, b"PS-Msg06", &[], enc_m6)?;
    let acc_sub = tlv8::decode(&dec_m6).map_err(|e| HapClientError::Tlv(e.to_string()))?;

    let acc_id_bytes = acc_sub
        .get(&tlv8::tag::IDENTIFIER)
        .ok_or_else(|| HapClientError::Tlv("missing accessory IDENTIFIER in M6".into()))?;
    let acc_ltpk_bytes = acc_sub
        .get(&tlv8::tag::PUBLIC_KEY)
        .ok_or_else(|| HapClientError::Tlv("missing accessory PUBLIC_KEY in M6".into()))?;
    let acc_sig_bytes = acc_sub
        .get(&tlv8::tag::SIGNATURE)
        .ok_or_else(|| HapClientError::Tlv("missing accessory SIGNATURE in M6".into()))?;

    let acc_ltpk_arr: [u8; 32] = acc_ltpk_bytes
        .as_slice()
        .try_into()
        .map_err(|_| HapClientError::Crypto(HapCryptoError::InvalidKey))?;
    let acc_vk = VerifyingKey::from_bytes(&acc_ltpk_arr)
        .map_err(|_| HapClientError::Crypto(HapCryptoError::InvalidKey))?;
    let acc_sig_arr: [u8; 64] = acc_sig_bytes
        .as_slice()
        .try_into()
        .map_err(|_| HapClientError::Crypto(HapCryptoError::SignatureInvalid))?;
    let acc_sig = Signature::from_bytes(&acc_sig_arr);

    let acc_x = hkdf_sha512(
        &k_sess,
        b"Pair-Setup-Accessory-Sign-Salt",
        b"Pair-Setup-Accessory-Sign-Info",
    );
    let mut acc_info = Vec::with_capacity(32 + acc_id_bytes.len() + 32);
    acc_info.extend_from_slice(&acc_x);
    acc_info.extend_from_slice(acc_id_bytes);
    acc_info.extend_from_slice(&acc_ltpk_arr);
    acc_vk
        .verify(&acc_info, &acc_sig)
        .map_err(|_| HapClientError::Crypto(HapCryptoError::SignatureInvalid))?;

    let accessory_id = String::from_utf8_lossy(acc_id_bytes).to_string();

    Ok(HapPairingCredentials {
        host: host.to_string(),
        port,
        controller_id,
        controller_private_key_hex: hex::encode(sk_bytes),
        accessory_id,
        accessory_ltpk_hex: hex::encode(acc_ltpk_arr),
    })
}

/// An authenticated, ChaCha20-Poly1305 encrypted HAP-IP HTTP session to a paired accessory.
pub struct HapVerifiedSession {
    stream: TcpStream,
    host_header: String,
    cipher: HapSessionCipher,
    rx_plain_buf: Vec<u8>,
}

impl HapVerifiedSession {
    /// Connects to a previously paired HAP-IP accessory and executes Pair-Verify (M1..M4).
    pub async fn connect(creds: &HapPairingCredentials) -> Result<Self, HapClientError> {
        let sk_raw = hex::decode(creds.controller_private_key_hex.trim())
            .map_err(|e| HapClientError::InvalidCredentials(e.to_string()))?;
        let sk_arr: [u8; 32] = sk_raw
            .try_into()
            .map_err(|_| HapClientError::InvalidCredentials("invalid controller key len".into()))?;
        let signing_key = SigningKey::from_bytes(&sk_arr);

        let acc_pk_raw = hex::decode(creds.accessory_ltpk_hex.trim())
            .map_err(|e| HapClientError::InvalidCredentials(e.to_string()))?;
        let acc_pk_arr: [u8; 32] = acc_pk_raw
            .try_into()
            .map_err(|_| HapClientError::InvalidCredentials("invalid accessory key len".into()))?;
        let acc_vk = VerifyingKey::from_bytes(&acc_pk_arr).map_err(|_| {
            HapClientError::InvalidCredentials("invalid accessory Ed25519 key".into())
        })?;

        let (initial_host, initial_port) = get_cached_hap_endpoint(&creds.accessory_id)
            .unwrap_or_else(|| (creds.host.clone(), creds.port));
        let mut addr = format!("{initial_host}:{initial_port}");
        let mut stream = match tokio::time::timeout(HAP_IO_TIMEOUT, TcpStream::connect(&addr)).await
        {
            Ok(Ok(s)) => s,
            first_err => {
                // Accessories like Ecobee rotate ephemeral HAP-IP ports on Wi-Fi reconnect/reboot.
                // Auto-heal via mDNS `_hap._tcp.local.` lookup keyed by immutable `accessory_id`.
                if let Some((healed_host, healed_port)) =
                    resolve_hap_endpoint_via_mdns(&creds.accessory_id, &creds.host).await
                {
                    let healed_addr = format!("{healed_host}:{healed_port}");
                    if let Ok(Ok(s)) =
                        tokio::time::timeout(HAP_IO_TIMEOUT, TcpStream::connect(&healed_addr)).await
                    {
                        tracing::info!(
                            accessory_id = %creds.accessory_id,
                            old_addr = %addr,
                            new_addr = %healed_addr,
                            "Auto-healed HAP-IP accessory endpoint via mDNS"
                        );
                        cache_hap_endpoint(&creds.accessory_id, healed_host, healed_port);
                        addr = healed_addr;
                        s
                    } else {
                        return match first_err {
                            Ok(Err(source)) => Err(HapClientError::Connect { addr, source }),
                            Err(_) => Err(HapClientError::Timeout),
                            Ok(Ok(_)) => unreachable!(),
                        };
                    }
                } else {
                    return match first_err {
                        Ok(Err(source)) => Err(HapClientError::Connect { addr, source }),
                        Err(_) => Err(HapClientError::Timeout),
                        Ok(Ok(_)) => unreachable!(),
                    };
                }
            }
        };
        let _ = stream.set_nodelay(true);

        // M1: Ephemeral X25519 keypair
        let mut eph_seed = [0u8; 32];
        rand::rng().fill_bytes(&mut eph_seed);
        let ctrl_secret = X25519Secret::from(eph_seed);
        let ctrl_pub = X25519PublicKey::from(&ctrl_secret);

        let m1_body = tlv8::encode(&[
            (tlv8::tag::STATE, &[1]),
            (tlv8::tag::PUBLIC_KEY, ctrl_pub.as_bytes()),
        ]);
        let m2_resp = send_plain_http(&mut stream, "POST", "/pair-verify", &addr, &m1_body).await?;
        let m2 = parse_tlv_checked(&m2_resp.body)?;

        let acc_eph_bytes = m2
            .get(&tlv8::tag::PUBLIC_KEY)
            .ok_or_else(|| HapClientError::Tlv("missing PUBLIC_KEY in PV M2".into()))?;
        let acc_eph_arr: [u8; 32] = acc_eph_bytes
            .as_slice()
            .try_into()
            .map_err(|_| HapClientError::Crypto(HapCryptoError::InvalidKey))?;
        let enc_m2 = m2
            .get(&tlv8::tag::ENCRYPTED_DATA)
            .ok_or_else(|| HapClientError::Tlv("missing ENCRYPTED_DATA in PV M2".into()))?;

        let shared = ctrl_secret.diffie_hellman(&X25519PublicKey::from(acc_eph_arr));
        let verify_key = hkdf_sha512(
            shared.as_bytes(),
            b"Pair-Verify-Encrypt-Salt",
            b"Pair-Verify-Encrypt-Info",
        );

        let dec_m2 = aead_decrypt(&verify_key, b"PV-Msg02", &[], enc_m2)?;
        let sub_m2 = tlv8::decode(&dec_m2).map_err(|e| HapClientError::Tlv(e.to_string()))?;
        let acc_id_bytes = sub_m2
            .get(&tlv8::tag::IDENTIFIER)
            .ok_or_else(|| HapClientError::Tlv("missing IDENTIFIER in PV M2".into()))?;
        let acc_sig_bytes = sub_m2
            .get(&tlv8::tag::SIGNATURE)
            .ok_or_else(|| HapClientError::Tlv("missing SIGNATURE in PV M2".into()))?;
        let acc_sig_arr: [u8; 64] = acc_sig_bytes
            .as_slice()
            .try_into()
            .map_err(|_| HapClientError::Crypto(HapCryptoError::SignatureInvalid))?;
        let acc_sig = Signature::from_bytes(&acc_sig_arr);

        let mut acc_verify_info = Vec::with_capacity(32 + acc_id_bytes.len() + 32);
        acc_verify_info.extend_from_slice(&acc_eph_arr);
        acc_verify_info.extend_from_slice(acc_id_bytes);
        acc_verify_info.extend_from_slice(ctrl_pub.as_bytes());
        acc_vk
            .verify(&acc_verify_info, &acc_sig)
            .map_err(|_| HapClientError::Crypto(HapCryptoError::SignatureInvalid))?;

        // M3: Controller signature
        let mut ctrl_info = Vec::with_capacity(32 + creds.controller_id.len() + 32);
        ctrl_info.extend_from_slice(ctrl_pub.as_bytes());
        ctrl_info.extend_from_slice(creds.controller_id.as_bytes());
        ctrl_info.extend_from_slice(&acc_eph_arr);
        let ctrl_sig: Signature = signing_key.sign(&ctrl_info);

        let sub_m3 = tlv8::encode(&[
            (tlv8::tag::IDENTIFIER, creds.controller_id.as_bytes()),
            (tlv8::tag::SIGNATURE, &ctrl_sig.to_bytes()),
        ]);
        let enc_m3 = aead_encrypt(&verify_key, b"PV-Msg03", &[], &sub_m3)?;
        let m3_body = tlv8::encode(&[
            (tlv8::tag::STATE, &[3]),
            (tlv8::tag::ENCRYPTED_DATA, &enc_m3),
        ]);
        let m4_resp = send_plain_http(&mut stream, "POST", "/pair-verify", &addr, &m3_body).await?;
        let _ = parse_tlv_checked(&m4_resp.body)?;

        // Controller write key = Control-Write-Encryption-Key; controller read key = Control-Read-Encryption-Key
        let write_key = hkdf_sha512(
            shared.as_bytes(),
            b"Control-Salt",
            b"Control-Write-Encryption-Key",
        );
        let read_key = hkdf_sha512(
            shared.as_bytes(),
            b"Control-Salt",
            b"Control-Read-Encryption-Key",
        );

        Ok(Self {
            stream,
            host_header: addr,
            cipher: HapSessionCipher::new(read_key, write_key),
            rx_plain_buf: Vec::new(),
        })
    }

    /// Reads the complete HAP accessory/service/characteristic database (`GET /accessories`).
    pub async fn get_accessories(&mut self) -> Result<Value, HapClientError> {
        let resp = self
            .send_encrypted_http("GET", "/accessories", None, None)
            .await?;
        if resp.status >= 400 {
            return Err(HapClientError::Http(format!(
                "GET /accessories returned HTTP {}",
                resp.status
            )));
        }
        serde_json::from_slice(&resp.body).map_err(|e| HapClientError::Json(e.to_string()))
    }

    /// Reads specific characteristics (`GET /characteristics?id=aid.iid,...`).
    pub async fn get_characteristics(
        &mut self,
        ids: &[(u64, u64)],
    ) -> Result<Value, HapClientError> {
        if ids.is_empty() {
            return Ok(json!({"characteristics": []}));
        }
        let joined = ids
            .iter()
            .map(|(a, i)| format!("{a}.{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let path = format!("/characteristics?id={joined}");
        let resp = self.send_encrypted_http("GET", &path, None, None).await?;
        if resp.status >= 400 {
            return Err(HapClientError::Http(format!(
                "GET {path} returned HTTP {}",
                resp.status
            )));
        }
        serde_json::from_slice(&resp.body).map_err(|e| HapClientError::Json(e.to_string()))
    }

    /// Writes one or more characteristics (`PUT /characteristics`).
    pub async fn put_characteristics(
        &mut self,
        characteristics: &[Value],
    ) -> Result<Option<Value>, HapClientError> {
        let body = serde_json::to_vec(&json!({ "characteristics": characteristics }))
            .map_err(|e| HapClientError::Json(e.to_string()))?;
        let resp = self
            .send_encrypted_http(
                "PUT",
                "/characteristics",
                Some("application/hap+json"),
                Some(&body),
            )
            .await?;
        if resp.status == 204 {
            return Ok(None);
        }
        if resp.status == 200 || resp.status == 207 {
            if resp.body.is_empty() {
                return Ok(None);
            }
            let val: Value = serde_json::from_slice(&resp.body)
                .map_err(|e| HapClientError::Json(e.to_string()))?;
            return Ok(Some(val));
        }
        Err(HapClientError::Http(format!(
            "PUT /characteristics returned HTTP {}",
            resp.status
        )))
    }

    async fn send_encrypted_http(
        &mut self,
        method: &str,
        path: &str,
        content_type: Option<&str>,
        body: Option<&[u8]>,
    ) -> Result<HttpResponse, HapClientError> {
        let body_bytes = body.unwrap_or(&[]);
        let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {}\r\n", self.host_header);
        if let Some(ct) = content_type {
            req.push_str(&format!("Content-Type: {ct}\r\n"));
        }
        if !body_bytes.is_empty() {
            req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
        }
        req.push_str("\r\n");

        let mut plain = req.into_bytes();
        plain.extend_from_slice(body_bytes);

        let encrypted = self.cipher.encrypt_frame(&plain)?;
        tokio::time::timeout(HAP_IO_TIMEOUT, self.stream.write_all(&encrypted))
            .await
            .map_err(|_| HapClientError::Timeout)??;

        self.read_encrypted_http_response().await
    }

    async fn read_encrypted_http_response(&mut self) -> Result<HttpResponse, HapClientError> {
        loop {
            if let Some((resp, consumed)) = try_parse_http_response(&self.rx_plain_buf)? {
                self.rx_plain_buf.drain(..consumed);
                // Ignore unsolicited HAP EVENT/1.0 push frames while awaiting an HTTP/1.1 reply
                if resp.is_event {
                    continue;
                }
                return Ok(resp);
            }

            // Read exactly one encrypted HAP frame: [2-byte LE length][ciphertext + 16-byte tag]
            let mut len_buf = [0u8; 2];
            tokio::time::timeout(HAP_IO_TIMEOUT, self.stream.read_exact(&mut len_buf))
                .await
                .map_err(|_| HapClientError::Timeout)??;
            let chunk_len = u16::from_le_bytes(len_buf) as usize;
            let mut frame = vec![0u8; 2 + chunk_len + 16];
            frame[0] = len_buf[0];
            frame[1] = len_buf[1];
            tokio::time::timeout(HAP_IO_TIMEOUT, self.stream.read_exact(&mut frame[2..]))
                .await
                .map_err(|_| HapClientError::Timeout)??;

            let plain = self.cipher.decrypt_frame(&frame)?;
            self.rx_plain_buf.extend_from_slice(&plain);
        }
    }
}

struct HttpResponse {
    status: u16,
    is_event: bool,
    body: Vec<u8>,
}

async fn send_plain_http(
    stream: &mut TcpStream,
    method: &str,
    path: &str,
    host: &str,
    body: &[u8],
) -> Result<HttpResponse, HapClientError> {
    let header = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/pairing+tlv8\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let mut raw = header.into_bytes();
    raw.extend_from_slice(body);
    tokio::time::timeout(HAP_IO_TIMEOUT, stream.write_all(&raw))
        .await
        .map_err(|_| HapClientError::Timeout)??;

    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    loop {
        if let Some((resp, _)) = try_parse_http_response(&buf)? {
            return Ok(resp);
        }
        let n = tokio::time::timeout(HAP_IO_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| HapClientError::Timeout)??;
        if n == 0 {
            return Err(HapClientError::Http(
                "unexpected EOF from HAP accessory".into(),
            ));
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

fn try_parse_http_response(buf: &[u8]) -> Result<Option<(HttpResponse, usize)>, HapClientError> {
    let Some(header_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Ok(None);
    };
    let head_str = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| HapClientError::Http("non-UTF8 HTTP headers".into()))?;
    let mut lines = head_str.lines();
    let status_line = lines
        .next()
        .ok_or_else(|| HapClientError::Http("empty status line".into()))?;
    let is_event = status_line.starts_with("EVENT/");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| HapClientError::Http(format!("invalid status line: {status_line}")))?;

    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse().ok();
            } else if key == "transfer-encoding" && val.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            }
        }
    }

    let body_start = header_end + 4;
    if status == 204 {
        return Ok(Some((
            HttpResponse {
                status,
                is_event,
                body: Vec::new(),
            },
            body_start,
        )));
    }

    if is_chunked {
        if let Some((decoded, chunk_consumed)) = decode_chunked(&buf[body_start..])? {
            return Ok(Some((
                HttpResponse {
                    status,
                    is_event,
                    body: decoded,
                },
                body_start + chunk_consumed,
            )));
        }
        return Ok(None);
    }

    let len = content_length.unwrap_or(0);
    if buf.len() < body_start + len {
        return Ok(None);
    }
    let body = buf[body_start..body_start + len].to_vec();
    Ok(Some((
        HttpResponse {
            status,
            is_event,
            body,
        },
        body_start + len,
    )))
}

fn decode_chunked(mut data: &[u8]) -> Result<Option<(Vec<u8>, usize)>, HapClientError> {
    let mut out = Vec::new();
    let total_len = data.len();
    loop {
        let Some(crlf) = data.windows(2).position(|w| w == b"\r\n") else {
            return Ok(None);
        };
        let size_str = std::str::from_utf8(&data[..crlf])
            .map_err(|_| HapClientError::Http("invalid chunk size UTF-8".into()))?
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let size = usize::from_str_radix(size_str, 16)
            .map_err(|_| HapClientError::Http(format!("invalid chunk size '{size_str}'")))?;
        data = &data[crlf + 2..];
        if size == 0 {
            // Consume trailing CRLF (or optional trailers ending with CRLF)
            if data.len() < 2 {
                return Ok(None);
            }
            if &data[..2] == b"\r\n" {
                data = &data[2..];
                return Ok(Some((out, total_len - data.len())));
            }
            let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") else {
                return Ok(None);
            };
            data = &data[end + 4..];
            return Ok(Some((out, total_len - data.len())));
        }
        if data.len() < size + 2 {
            return Ok(None);
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size + 2..];
    }
}

fn parse_tlv_checked(
    body: &[u8],
) -> Result<std::collections::BTreeMap<u8, Vec<u8>>, HapClientError> {
    let tlv = tlv8::decode(body).map_err(|e| HapClientError::Tlv(e.to_string()))?;
    if let Some(err_bytes) = tlv.get(&tlv8::tag::ERROR)
        && let Some(&code) = err_bytes.first()
        && code != 0
    {
        let message = match code {
            tlv8::hap_err::AUTHENTICATION => {
                "incorrect 8-digit HomeKit setup code or authentication failed".into()
            }
            tlv8::hap_err::BACKOFF => "accessory requested pairing backoff — wait a few seconds and retry".into(),
            tlv8::hap_err::MAX_PEERS => "accessory reached max paired controllers".into(),
            tlv8::hap_err::MAX_TRIES => "too many failed pairing attempts — reboot accessory to reset".into(),
            tlv8::hap_err::UNAVAILABLE => "accessory is already paired to another HomeKit controller (unpair from Apple Home first)".into(),
            tlv8::hap_err::BUSY => "accessory is currently busy pairing — retry in a moment".into(),
            _ => format!("accessory returned HAP error 0x{code:02X}"),
        };
        return Err(HapClientError::PairingError { code, message });
    }
    Ok(tlv)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::HomeKitBridge;
    use sentinel_storage::{Database, DatabaseConfig, MasterKey, SecretBox, Store};
    use tokio_util::sync::CancellationToken;

    #[test]
    fn uuid_and_pin_normalization() {
        assert_eq!(
            normalize_setup_code("12345678").ok().as_deref(),
            Some("123-45-678")
        );
        assert_eq!(
            normalize_setup_code("123-45-678").ok().as_deref(),
            Some("123-45-678")
        );
        assert!(normalize_setup_code("1234").is_err());

        assert_eq!(
            normalize_hap_uuid("0000004A-0000-1000-8000-0026BB765291"),
            "4A"
        );
        assert_eq!(
            normalize_hap_uuid("00000011-0000-1000-8000-0026BB765291"),
            "11"
        );
        assert_eq!(normalize_hap_uuid("4a"), "4A");
    }

    #[tokio::test]
    async fn full_hap_pair_setup_verify_and_get_accessories_roundtrip() {
        let dir = tempfile::tempdir().ok();
        let db_path = dir
            .as_ref()
            .map(|d| d.path().join("hap-client-test.sqlite"))
            .unwrap_or_default();
        let db = Database::open(&DatabaseConfig::file(&db_path)).ok();
        assert!(db.is_some());
        let Some(db) = db else { return };
        let store = Store::new(db, SecretBox::new(MasterKey::generate()));

        let bridge = HomeKitBridge::new(store, false, "ffmpeg");
        let cancel = CancellationToken::new();
        let bridge_run = bridge.clone();
        let cancel_run = cancel.clone();
        let handle = tokio::spawn(async move {
            let _ = bridge_run
                .run("Sentinel Test Bridge".into(), 0, cancel_run)
                .await;
        });

        // Wait until bridge binds a random ephemeral port
        let mut status = None;
        for _ in 0..100 {
            if let Ok(st) = bridge.status().await
                && st.running
                && st.port > 0
            {
                status = Some(st);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let Some(st) = status else {
            cancel.cancel();
            panic!("HomeKit test bridge did not start");
        };

        // 1. Pair-Setup M1..M6 using our new pure-Rust HAP-IP client!
        let creds = pair_setup("127.0.0.1", st.port, &st.setup_code).await;
        assert!(creds.is_ok(), "pair_setup failed: {creds:?}");
        let Ok(creds) = creds else {
            cancel.cancel();
            return;
        };

        // 2. Pair-Verify M1..M4 + encrypted GET /accessories!
        let sess = HapVerifiedSession::connect(&creds).await;
        assert!(sess.is_ok(), "pair_verify failed: {:?}", sess.err());
        if let Ok(mut sess) = sess {
            let accs = sess.get_accessories().await;
            assert!(accs.is_ok(), "get_accessories failed: {accs:?}");
            if let Ok(val) = accs {
                let arr = val.get("accessories").and_then(Value::as_array);
                assert!(arr.is_some_and(|a| !a.is_empty()));
            }
        }

        cancel.cancel();
        let _ = handle.await;
    }
}
