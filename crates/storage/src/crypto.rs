use std::fmt;
use std::fs;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use rand::RngCore;
use thiserror::Error;
use zeroize::{Zeroize, ZeroizeOnDrop};

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("invalid master key length (expected 32 bytes)")]
    InvalidKeyLength,
    #[error("failed to parse master key: {0}")]
    InvalidKeyEncoding(String),
    #[error("encryption failure")]
    EncryptionFailed,
    #[error("decryption failure")]
    DecryptionFailed,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct MasterKey([u8; 32]);

impl fmt::Debug for MasterKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MasterKey([REDACTED])")
    }
}

impl MasterKey {
    #[must_use]
    pub fn generate() -> Self {
        let mut bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut bytes);
        Self(bytes)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| CryptoError::InvalidKeyLength)?;
        Ok(Self(arr))
    }

    pub fn from_encoded(encoded: &str) -> Result<Self, CryptoError> {
        let trimmed = encoded.trim();
        if let Ok(raw) = hex::decode(trimmed)
            && raw.len() == 32
        {
            return Self::from_bytes(&raw);
        }
        let raw = STANDARD
            .decode(trimmed)
            .map_err(|e| CryptoError::InvalidKeyEncoding(e.to_string()))?;
        Self::from_bytes(&raw)
    }

    pub fn load_or_create(path: &Path) -> Result<Self, CryptoError> {
        if path.exists() {
            let content = fs::read_to_string(path)?;
            return Self::from_encoded(&content);
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let key = Self::generate();
        let encoded = hex::encode(key.0);
        fs::write(path, format!("{encoded}\n"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        Ok(key)
    }
}

#[derive(Clone)]
pub struct SecretBox {
    key: MasterKey,
}

impl fmt::Debug for SecretBox {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretBox([REDACTED])")
    }
}

impl SecretBox {
    #[must_use]
    pub fn new(key: MasterKey) -> Self {
        Self { key }
    }

    pub fn encrypt_string(&self, plaintext: &str) -> Result<String, CryptoError> {
        let cipher = ChaCha20Poly1305::new((&self.key.0).into());
        let mut nonce_bytes = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(&nonce, plaintext.as_bytes())
            .map_err(|_| CryptoError::EncryptionFailed)?;
        let mut combined = Vec::with_capacity(12 + ciphertext.len());
        combined.extend_from_slice(&nonce_bytes);
        combined.extend_from_slice(&ciphertext);
        Ok(format!("v1:{}", STANDARD.encode(combined)))
    }

    pub fn decrypt_string(&self, encoded: &str) -> Result<String, CryptoError> {
        let payload = encoded
            .strip_prefix("v1:")
            .ok_or(CryptoError::DecryptionFailed)?;
        let raw = STANDARD
            .decode(payload)
            .map_err(|_| CryptoError::DecryptionFailed)?;
        if raw.len() < 13 {
            return Err(CryptoError::DecryptionFailed);
        }
        let (nonce_slice, ciphertext) = raw.split_at(12);
        let nonce_arr: [u8; 12] = nonce_slice
            .try_into()
            .map_err(|_| CryptoError::DecryptionFailed)?;
        let cipher = ChaCha20Poly1305::new((&self.key.0).into());
        let plaintext = cipher
            .decrypt(&Nonce::from(nonce_arr), ciphertext)
            .map_err(|_| CryptoError::DecryptionFailed)?;
        String::from_utf8(plaintext).map_err(|_| CryptoError::DecryptionFailed)
    }
}

/// Redacts sensitive keys recursively before returning configuration or command payloads to clients.
#[must_use]
pub fn redact_json(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => {
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                let lower = k.to_ascii_lowercase();
                let is_secret = lower.contains("password")
                    || lower.contains("passphrase")
                    || lower.contains("secret")
                    || lower.contains("token")
                    || lower.contains("api_key")
                    || lower.contains("apikey")
                    || lower.contains("private_key")
                    || lower.contains("passphrase")
                    || lower.contains("pin");
                if lower == "audio_base64" {
                    out.insert(
                        k.clone(),
                        serde_json::Value::String("[AUDIO_CLIP]".to_string()),
                    );
                } else if is_secret {
                    out.insert(
                        k.clone(),
                        serde_json::Value::String("[REDACTED]".to_string()),
                    );
                } else {
                    out.insert(k.clone(), redact_json(v));
                }
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(redact_json).collect())
        }
        other => other.clone(),
    }
}
