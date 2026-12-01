//! Pure-Rust HAP-IP cryptography:
//! - SRP-6a-3072 (RFC 5054 group 15, SHA-512) for Pair-Setup M1..M6
//! - X25519 + Ed25519 + HKDF-SHA512 + ChaCha20-Poly1305 for Pair-Verify M1..M4
//! - HAP encrypted HTTP session framing (2-byte LE length AAD + AEAD + 64-bit counter nonce)

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use num_bigint::BigUint;
use rand::RngCore;
use sha2::{Digest, Sha512};
use subtle::ConstantTimeEq;
use thiserror::Error;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519Secret};
use zeroize::Zeroize;

/// RFC 5054 3072-bit SRP-6a safe prime modulus N (big-endian hex).
const SRP_N_3072_HEX: &str = concat!(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74",
    "020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437",
    "4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED",
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05",
    "98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB",
    "9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B",
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718",
    "3995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33",
    "A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7",
    "ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864",
    "D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E2",
    "08E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF"
);
const SRP_G: u32 = 5;

#[derive(Debug, Error)]
pub enum HapCryptoError {
    #[error("SRP authentication failed")]
    SrpAuthFailed,
    #[error("AEAD encryption/decryption failed")]
    AeadFailed,
    #[error("signature verification failed")]
    SignatureInvalid,
    #[error("invalid public key length")]
    InvalidKey,
    #[error("protocol state mismatch")]
    InvalidState,
}

#[must_use]
pub fn hkdf_sha512(ikm: &[u8], salt: &[u8], info: &[u8]) -> [u8; 32] {
    let hk = Hkdf::<Sha512>::new(Some(salt), ikm);
    let mut okm = [0u8; 32];
    // 32 bytes is always valid for SHA-512 HKDF
    let _ = hk.expand(info, &mut okm);
    okm
}

fn pad_hap_nonce(label: &[u8]) -> [u8; 12] {
    let mut nonce = [0u8; 12];
    let start = 12usize.saturating_sub(label.len());
    nonce[start..].copy_from_slice(&label[..label.len().min(12)]);
    nonce
}

pub fn aead_encrypt(
    key: &[u8; 32],
    nonce_label: &[u8],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>, HapCryptoError> {
    let cipher = ChaCha20Poly1305::new(key.into());
    let nonce_bytes = pad_hap_nonce(nonce_label);
    cipher
        .encrypt(
            &Nonce::from(nonce_bytes),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| HapCryptoError::AeadFailed)
}

pub fn aead_decrypt(
    key: &[u8; 32],
    nonce_label: &[u8],
    aad: &[u8],
    ciphertext: &[u8],
) -> Result<Vec<u8>, HapCryptoError> {
    let cipher = ChaCha20Poly1305::new(key.into());
    let nonce_bytes = pad_hap_nonce(nonce_label);
    cipher
        .decrypt(
            &Nonce::from(nonce_bytes),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| HapCryptoError::AeadFailed)
}

fn srp_modulus() -> BigUint {
    let bytes = hex::decode(SRP_N_3072_HEX).unwrap_or_default();
    BigUint::from_bytes_be(&bytes)
}

fn pad_to_384(val: &BigUint) -> Vec<u8> {
    let raw = val.to_bytes_be();
    if raw.len() >= 384 {
        return raw[raw.len() - 384..].to_vec();
    }
    let mut padded = vec![0u8; 384 - raw.len()];
    padded.extend_from_slice(&raw);
    padded
}

fn srp_multiplier(n: &BigUint, g: &BigUint) -> BigUint {
    let mut h = Sha512::new();
    h.update(pad_to_384(n));
    h.update(pad_to_384(g));
    BigUint::from_bytes_be(&h.finalize())
}

fn srp_x(salt: &[u8], username: &str, password: &str) -> BigUint {
    let mut inner = Sha512::new();
    inner.update(username.as_bytes());
    inner.update(b":");
    inner.update(password.as_bytes());
    let inner_hash = inner.finalize();

    let mut outer = Sha512::new();
    outer.update(salt);
    outer.update(inner_hash);
    BigUint::from_bytes_be(&outer.finalize())
}

fn srp_m1(
    n: &BigUint,
    g: &BigUint,
    username: &str,
    salt: &[u8],
    a_pub: &BigUint,
    b_pub: &BigUint,
    k_sess: &[u8],
) -> Vec<u8> {
    let h_n = Sha512::digest(n.to_bytes_be());
    let h_g = Sha512::digest(g.to_bytes_be());
    let mut h_xor = [0u8; 64];
    for i in 0..64 {
        h_xor[i] = h_n[i] ^ h_g[i];
    }
    let h_u = Sha512::digest(username.as_bytes());

    let mut h = Sha512::new();
    h.update(h_xor);
    h.update(h_u);
    h.update(salt);
    h.update(a_pub.to_bytes_be());
    h.update(b_pub.to_bytes_be());
    h.update(k_sess);
    h.finalize().to_vec()
}

fn srp_m2(a_pub: &BigUint, m1: &[u8], k_sess: &[u8]) -> Vec<u8> {
    let mut h = Sha512::new();
    h.update(a_pub.to_bytes_be());
    h.update(m1);
    h.update(k_sess);
    h.finalize().to_vec()
}

/// Server-side SRP-6a-3072 state for HomeKit Pair-Setup (M1..M4).
pub struct SrpServerSession {
    salt: [u8; 16],
    verifier: BigUint,
    b_priv: BigUint,
    b_pub: BigUint,
    session_key: Option<Vec<u8>>,
}

impl SrpServerSession {
    #[must_use]
    pub fn start(setup_code: &str) -> Self {
        let n = srp_modulus();
        let g = BigUint::from(SRP_G);
        let k = srp_multiplier(&n, &g);

        let mut salt = [0u8; 16];
        rand::rng().fill_bytes(&mut salt);

        let x = srp_x(&salt, "Pair-Setup", setup_code);
        let verifier = g.modpow(&x, &n);

        let mut b_bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut b_bytes);
        let b_priv = BigUint::from_bytes_be(&b_bytes);
        let gb = g.modpow(&b_priv, &n);
        let b_pub = (&k * &verifier + gb) % &n;

        Self {
            salt,
            verifier,
            b_priv,
            b_pub,
            session_key: None,
        }
    }

    #[must_use]
    pub fn salt(&self) -> &[u8; 16] {
        &self.salt
    }

    #[must_use]
    pub fn public_key_bytes(&self) -> Vec<u8> {
        self.b_pub.to_bytes_be()
    }

    /// Processes client M3 (client public key A and proof M1) and returns server proof M2.
    pub fn verify_client(
        &mut self,
        a_pub_bytes: &[u8],
        client_proof: &[u8],
    ) -> Result<Vec<u8>, HapCryptoError> {
        let n = srp_modulus();
        let g = BigUint::from(SRP_G);
        let a_pub = BigUint::from_bytes_be(a_pub_bytes);
        if (&a_pub % &n) == BigUint::ZERO {
            return Err(HapCryptoError::SrpAuthFailed);
        }

        let mut u_hasher = Sha512::new();
        u_hasher.update(pad_to_384(&a_pub));
        u_hasher.update(pad_to_384(&self.b_pub));
        let u = BigUint::from_bytes_be(&u_hasher.finalize());

        let vu = self.verifier.modpow(&u, &n);
        let base = (&a_pub * vu) % &n;
        let s = base.modpow(&self.b_priv, &n);
        let k_sess = Sha512::digest(s.to_bytes_be()).to_vec();

        let expected_m1 = srp_m1(
            &n,
            &g,
            "Pair-Setup",
            &self.salt,
            &a_pub,
            &self.b_pub,
            &k_sess,
        );
        if !bool::from(expected_m1.ct_eq(client_proof)) {
            return Err(HapCryptoError::SrpAuthFailed);
        }

        let m2 = srp_m2(&a_pub, &expected_m1, &k_sess);
        self.session_key = Some(k_sess);
        Ok(m2)
    }

    pub fn session_key(&self) -> Result<&[u8], HapCryptoError> {
        self.session_key
            .as_deref()
            .ok_or(HapCryptoError::InvalidState)
    }
}

/// Client-side SRP-6a helper for protocol verification tests (simulating an Apple iOS controller).
pub struct SrpClientHelper;

impl SrpClientHelper {
    #[must_use]
    pub fn compute_m3(
        setup_code: &str,
        salt: &[u8],
        b_pub_bytes: &[u8],
    ) -> (Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>) {
        let n = srp_modulus();
        let g = BigUint::from(SRP_G);
        let k = srp_multiplier(&n, &g);
        let b_pub = BigUint::from_bytes_be(b_pub_bytes);

        let mut a_bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut a_bytes);
        let a_priv = BigUint::from_bytes_be(&a_bytes);
        let a_pub = g.modpow(&a_priv, &n);

        let mut u_hasher = Sha512::new();
        u_hasher.update(pad_to_384(&a_pub));
        u_hasher.update(pad_to_384(&b_pub));
        let u = BigUint::from_bytes_be(&u_hasher.finalize());

        let x = srp_x(salt, "Pair-Setup", setup_code);
        let gx = g.modpow(&x, &n);
        let kgx = (&k * gx) % &n;
        let base = if b_pub >= kgx {
            &b_pub - &kgx
        } else {
            &n + &b_pub - &kgx
        };
        let exp = a_priv + u * x;
        let s = base.modpow(&exp, &n);
        let k_sess = Sha512::digest(s.to_bytes_be()).to_vec();

        let m1 = srp_m1(&n, &g, "Pair-Setup", salt, &a_pub, &b_pub, &k_sess);
        let expected_m2 = srp_m2(&a_pub, &m1, &k_sess);
        (a_pub.to_bytes_be(), m1, expected_m2, k_sess)
    }
}

/// Pair-Verify server state (M1 -> M2 -> M3 -> M4) establishing encrypted HAP session keys.
pub struct PairVerifySession {
    accessory_ephemeral_pub: [u8; 32],
    controller_ephemeral_pub: [u8; 32],
    shared_secret: [u8; 32],
    session_key: [u8; 32],
}

impl PairVerifySession {
    pub fn handle_m1(
        accessory_device_id: &str,
        accessory_signing_key: &SigningKey,
        controller_pub_bytes: &[u8],
    ) -> Result<(Self, [u8; 32], Vec<u8>), HapCryptoError> {
        let ctrl_arr: [u8; 32] = controller_pub_bytes
            .try_into()
            .map_err(|_| HapCryptoError::InvalidKey)?;
        let ctrl_pub = X25519PublicKey::from(ctrl_arr);

        let mut eph_seed = [0u8; 32];
        rand::rng().fill_bytes(&mut eph_seed);
        let acc_secret = X25519Secret::from(eph_seed);
        let acc_pub = X25519PublicKey::from(&acc_secret);
        let shared = acc_secret.diffie_hellman(&ctrl_pub);

        let session_key = hkdf_sha512(
            shared.as_bytes(),
            b"Pair-Verify-Encrypt-Salt",
            b"Pair-Verify-Encrypt-Info",
        );

        let mut info = Vec::new();
        info.extend_from_slice(acc_pub.as_bytes());
        info.extend_from_slice(accessory_device_id.as_bytes());
        info.extend_from_slice(ctrl_pub.as_bytes());
        let sig: Signature = accessory_signing_key.sign(&info);

        let sub_tlv = crate::tlv8::encode(&[
            (crate::tlv8::tag::IDENTIFIER, accessory_device_id.as_bytes()),
            (crate::tlv8::tag::SIGNATURE, &sig.to_bytes()),
        ]);
        let encrypted = aead_encrypt(&session_key, b"PV-Msg02", &[], &sub_tlv)?;

        let session = Self {
            accessory_ephemeral_pub: *acc_pub.as_bytes(),
            controller_ephemeral_pub: ctrl_arr,
            shared_secret: *shared.as_bytes(),
            session_key,
        };
        Ok((session, *acc_pub.as_bytes(), encrypted))
    }

    pub fn handle_m3<F>(
        &self,
        encrypted_m3: &[u8],
        lookup_controller_pk: F,
    ) -> Result<(String, HapSessionCipher), HapCryptoError>
    where
        F: FnOnce(&str) -> Option<[u8; 32]>,
    {
        let plain = aead_decrypt(&self.session_key, b"PV-Msg03", &[], encrypted_m3)?;
        let sub = crate::tlv8::decode(&plain).map_err(|_| HapCryptoError::AeadFailed)?;
        let ctrl_id_bytes = sub
            .get(&crate::tlv8::tag::IDENTIFIER)
            .ok_or(HapCryptoError::SignatureInvalid)?;
        let sig_bytes = sub
            .get(&crate::tlv8::tag::SIGNATURE)
            .ok_or(HapCryptoError::SignatureInvalid)?;
        let ctrl_id = std::str::from_utf8(ctrl_id_bytes)
            .map_err(|_| HapCryptoError::SignatureInvalid)?
            .to_string();

        let ctrl_pk_bytes =
            lookup_controller_pk(&ctrl_id).ok_or(HapCryptoError::SignatureInvalid)?;
        let vk =
            VerifyingKey::from_bytes(&ctrl_pk_bytes).map_err(|_| HapCryptoError::InvalidKey)?;
        let sig_arr: [u8; 64] = sig_bytes
            .as_slice()
            .try_into()
            .map_err(|_| HapCryptoError::SignatureInvalid)?;
        let sig = Signature::from_bytes(&sig_arr);

        let mut info = Vec::new();
        info.extend_from_slice(&self.controller_ephemeral_pub);
        info.extend_from_slice(ctrl_id.as_bytes());
        info.extend_from_slice(&self.accessory_ephemeral_pub);
        vk.verify(&info, &sig)
            .map_err(|_| HapCryptoError::SignatureInvalid)?;

        let read_key = hkdf_sha512(
            &self.shared_secret,
            b"Control-Salt",
            b"Control-Write-Encryption-Key",
        );
        let write_key = hkdf_sha512(
            &self.shared_secret,
            b"Control-Salt",
            b"Control-Read-Encryption-Key",
        );

        Ok((ctrl_id, HapSessionCipher::new(read_key, write_key)))
    }
}

/// Bidirectional HAP encrypted session framing (1024-byte max chunks + 2-byte LE length AAD + ChaCha20-Poly1305).
pub struct HapSessionCipher {
    read_key: [u8; 32],
    write_key: [u8; 32],
    read_count: u64,
    write_count: u64,
}

impl Drop for HapSessionCipher {
    fn drop(&mut self) {
        self.read_key.zeroize();
        self.write_key.zeroize();
    }
}

impl HapSessionCipher {
    #[must_use]
    pub fn new(read_key: [u8; 32], write_key: [u8; 32]) -> Self {
        Self {
            read_key,
            write_key,
            read_count: 0,
            write_count: 0,
        }
    }

    fn counter_nonce(count: u64) -> [u8; 12] {
        let mut nonce = [0u8; 12];
        nonce[4..12].copy_from_slice(&count.to_le_bytes());
        nonce
    }

    pub fn encrypt_frame(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, HapCryptoError> {
        let cipher = ChaCha20Poly1305::new((&self.write_key).into());
        let mut out = Vec::new();
        for chunk in plaintext.chunks(1024) {
            let aad = (chunk.len() as u16).to_le_bytes();
            let nonce = Self::counter_nonce(self.write_count);
            self.write_count = self.write_count.wrapping_add(1);
            let ct = cipher
                .encrypt(
                    &Nonce::from(nonce),
                    Payload {
                        msg: chunk,
                        aad: &aad,
                    },
                )
                .map_err(|_| HapCryptoError::AeadFailed)?;
            out.extend_from_slice(&aad);
            out.extend_from_slice(&ct);
        }
        Ok(out)
    }

    pub fn decrypt_frame(&mut self, mut wire: &[u8]) -> Result<Vec<u8>, HapCryptoError> {
        let cipher = ChaCha20Poly1305::new((&self.read_key).into());
        let mut out = Vec::new();
        while !wire.is_empty() {
            if wire.len() < 2 {
                return Err(HapCryptoError::AeadFailed);
            }
            let aad = [wire[0], wire[1]];
            let chunk_len = u16::from_le_bytes(aad) as usize;
            let frame_len = 2 + chunk_len + 16;
            if wire.len() < frame_len {
                return Err(HapCryptoError::AeadFailed);
            }
            let ct = &wire[2..frame_len];
            let nonce = Self::counter_nonce(self.read_count);
            self.read_count = self.read_count.wrapping_add(1);
            let pt = cipher
                .decrypt(&Nonce::from(nonce), Payload { msg: ct, aad: &aad })
                .map_err(|_| HapCryptoError::AeadFailed)?;
            out.extend_from_slice(&pt);
            wire = &wire[frame_len..];
        }
        Ok(out)
    }
}
