//! Apple HomeKit Setup Payload URI (`X-HM://...`) and mDNS Setup Hash (`sh`) calculation.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use sha2::{Digest, Sha512};

/// Generates a HAP-compliant `X-HM://` setup payload URI for QR code pairing.
///
/// Bit layout (46 bits, encoded as 9 uppercase Base-36 characters + 4-char setup_id):
/// - bits 45..43: version (0)
/// - bits 42..39: reserved (0)
/// - bits 38..31: category (8 bits, e.g. 2 = Bridge, 17 = IP Camera)
/// - bits 30..27: flags (bit 1 = IP transport => 0b0010 = 2)
/// - bits 26..0:  setup code numeric value (27 bits, e.g. 123-45-678 -> 12345678)
#[must_use]
pub fn build_setup_uri(category: u8, setup_code: &str, setup_id: &str) -> String {
    let numeric: u64 = setup_code
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .unwrap_or(0);
    let ip_flag: u64 = 2; // HAP-IP transport
    let payload: u64 =
        ((u64::from(category) & 0xFF) << 31) | ((ip_flag & 0x0F) << 27) | (numeric & 0x07FF_FFFF);

    let b36 = to_base36_padded(payload, 9);
    let sid: String = setup_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(4)
        .collect::<String>()
        .to_ascii_uppercase();
    format!("X-HM://{b36}{sid}")
}

/// Computes the 4-byte Base64 setup hash (`sh` mDNS TXT record):
/// `Base64(SHA512(setup_id || device_id)[0..4])`.
#[must_use]
pub fn compute_setup_hash(setup_id: &str, device_id: &str) -> String {
    let mut hasher = Sha512::new();
    hasher.update(setup_id.as_bytes());
    hasher.update(device_id.as_bytes());
    let digest = hasher.finalize();
    STANDARD.encode(&digest[..4])
}

fn to_base36_padded(mut val: u64, width: usize) -> String {
    const ALPHABET: &[u8; 36] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut chars = vec!['0'; width];
    for idx in (0..width).rev() {
        chars[idx] = ALPHABET[(val % 36) as usize] as char;
        val /= 36;
    }
    chars.into_iter().collect()
}
