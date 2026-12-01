//! Isolated boundary for undocumented/private UniFi Protect binary protocols:
//! - Direct low-latency fMP4 WebSocket livestream framing (1-byte packet type + 3-byte big-endian payload length)
//! - Two-way talkback audio WebSocket packet framing
//!
//! Kept strictly quarantined from `sentinel-core` and the official Integration API v1 client.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum PrivateStreamError {
    #[error("truncated fMP4 frame header (expected at least 4 bytes, got {0})")]
    TruncatedHeader(usize),
    #[error("truncated fMP4 frame payload (declared {declared} bytes, available {available})")]
    TruncatedPayload { declared: usize, available: usize },
    #[error("unknown fMP4 packet type tag: 0x{0:02x}")]
    UnknownPacketType(u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtectFmp4PacketType {
    /// Codec descriptor string (e.g. "avc1.640028,mp4a.40.2").
    CodecInfo,
    /// MP4 initialization segment (`ftyp` + `moov`).
    InitSegment,
    /// Media fragment (`moof` + `mdat`).
    MediaFragment,
    /// End-of-stream or heartbeat marker.
    EndOfStream,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtectFmp4Frame {
    pub packet_type: ProtectFmp4PacketType,
    pub payload: Vec<u8>,
}

/// Parses a binary UniFi Protect livestream frame (1-byte tag + 3-byte BE length + payload).
pub fn decode_fmp4_frame(bytes: &[u8]) -> Result<ProtectFmp4Frame, PrivateStreamError> {
    if bytes.len() < 4 {
        return Err(PrivateStreamError::TruncatedHeader(bytes.len()));
    }
    let tag = bytes[0];
    let len = ((bytes[1] as usize) << 16) | ((bytes[2] as usize) << 8) | (bytes[3] as usize);
    let available = bytes.len() - 4;
    if available < len {
        return Err(PrivateStreamError::TruncatedPayload {
            declared: len,
            available,
        });
    }
    let packet_type = match tag {
        0x01 | 0xF0 => ProtectFmp4PacketType::CodecInfo,
        0x02 | 0xF1 => ProtectFmp4PacketType::InitSegment,
        0x03 | 0xF2 | 0xFC => ProtectFmp4PacketType::MediaFragment,
        0xFF => ProtectFmp4PacketType::EndOfStream,
        other => return Err(PrivateStreamError::UnknownPacketType(other)),
    };
    Ok(ProtectFmp4Frame {
        packet_type,
        payload: bytes[4..4 + len].to_vec(),
    })
}

/// Encodes a binary UniFi Protect livestream frame for fixtures and talkback testing.
#[must_use]
pub fn encode_fmp4_frame(packet_type: ProtectFmp4PacketType, payload: &[u8]) -> Vec<u8> {
    let tag = match packet_type {
        ProtectFmp4PacketType::CodecInfo => 0x01,
        ProtectFmp4PacketType::InitSegment => 0x02,
        ProtectFmp4PacketType::MediaFragment => 0x03,
        ProtectFmp4PacketType::EndOfStream => 0xFF,
    };
    let len = payload.len().min(0x00FF_FFFF);
    let mut out = Vec::with_capacity(4 + len);
    out.push(tag);
    out.push(((len >> 16) & 0xFF) as u8);
    out.push(((len >> 8) & 0xFF) as u8);
    out.push((len & 0xFF) as u8);
    out.extend_from_slice(&payload[..len]);
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn fmp4_frame_roundtrip() {
        let raw = encode_fmp4_frame(ProtectFmp4PacketType::CodecInfo, b"avc1.640028,mp4a.40.2");
        let parsed = decode_fmp4_frame(&raw).unwrap();
        assert_eq!(parsed.packet_type, ProtectFmp4PacketType::CodecInfo);
        assert_eq!(parsed.payload, b"avc1.640028,mp4a.40.2");
    }
}
