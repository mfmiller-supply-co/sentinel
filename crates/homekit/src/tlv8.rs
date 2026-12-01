//! HAP TLV8 binary codec supporting automatic fragmentation & reassembly (>255 bytes).

use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum TlvError {
    #[error("truncated TLV8 item at offset {0}")]
    Truncated(usize),
}

pub mod tag {
    pub const METHOD: u8 = 0x00;
    pub const IDENTIFIER: u8 = 0x01;
    pub const SALT: u8 = 0x02;
    pub const PUBLIC_KEY: u8 = 0x03;
    pub const PROOF: u8 = 0x04;
    pub const ENCRYPTED_DATA: u8 = 0x05;
    pub const STATE: u8 = 0x06;
    pub const ERROR: u8 = 0x07;
    pub const RETRY_DELAY: u8 = 0x08;
    pub const CERTIFICATE: u8 = 0x09;
    pub const SIGNATURE: u8 = 0x0A;
    pub const PERMISSIONS: u8 = 0x0B;
    pub const FRAGMENT_DATA: u8 = 0x0C;
    pub const FRAGMENT_LAST: u8 = 0x0D;
    pub const FLAGS: u8 = 0x13;
    pub const SEPARATOR: u8 = 0xFF;
}

pub mod hap_err {
    pub const UNKNOWN: u8 = 0x01;
    pub const AUTHENTICATION: u8 = 0x02;
    pub const BACKOFF: u8 = 0x03;
    pub const MAX_PEERS: u8 = 0x04;
    pub const MAX_TRIES: u8 = 0x05;
    pub const UNAVAILABLE: u8 = 0x06;
    pub const BUSY: u8 = 0x07;
}

#[must_use]
pub fn encode(items: &[(u8, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    for &(t, v) in items {
        if v.is_empty() {
            out.push(t);
            out.push(0);
            continue;
        }
        for chunk in v.chunks(255) {
            out.push(t);
            out.push(chunk.len() as u8);
            out.extend_from_slice(chunk);
        }
    }
    out
}

pub fn decode(data: &[u8]) -> Result<BTreeMap<u8, Vec<u8>>, TlvError> {
    let mut map: BTreeMap<u8, Vec<u8>> = BTreeMap::new();
    let mut i = 0;
    while i < data.len() {
        if i + 2 > data.len() {
            return Err(TlvError::Truncated(i));
        }
        let t = data[i];
        let len = data[i + 1] as usize;
        i += 2;
        if i + len > data.len() {
            return Err(TlvError::Truncated(i));
        }
        map.entry(t)
            .or_default()
            .extend_from_slice(&data[i..i + len]);
        i += len;
    }
    Ok(map)
}
