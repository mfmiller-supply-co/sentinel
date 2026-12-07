use sha2::{Digest, Sha256};

use super::types::AwsSession;

// ── Pure-Rust HMAC-SHA256 & AWS SigV4 Signer (zero extra crates!) ────────────

pub(super) fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        let hashed = Sha256::digest(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

pub(super) fn sigv4_uri_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(super) fn build_aws_iot_wss_url(sess: &AwsSession, amz_date: &str) -> String {
    let date_stamp = &amz_date[..8];
    let service = "iotdevicegateway";
    let credential_scope = format!("{date_stamp}/{}/{service}/aws4_request", sess.region);
    let credential = format!("{}/{credential_scope}", sess.access_key);
    let canonical_query = format!(
        "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential={}&X-Amz-Date={amz_date}&X-Amz-SignedHeaders=host",
        sigv4_uri_encode(&credential),
    );
    let canonical_headers = format!("host:{}\n", sess.endpoint);
    let payload_hash = sha256_hex(b"");
    let canonical_request =
        format!("GET\n/mqtt\n{canonical_query}\n{canonical_headers}\nhost\n{payload_hash}");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes()),
    );
    let k_date = hmac_sha256(
        format!("AWS4{}", sess.secret_key).as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, sess.region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    format!(
        "wss://{}/mqtt?{canonical_query}&X-Amz-Signature={signature}&X-Amz-Security-Token={}",
        sess.endpoint,
        sigv4_uri_encode(&sess.session_token),
    )
}

// ── Minimal Pure-Rust MQTT 3.1.1 Wire Codec (for AWS IoT over WebSockets) ───

fn mqtt_encode_remaining_len(mut len: usize, out: &mut Vec<u8>) {
    loop {
        let mut byte = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if len == 0 {
            break;
        }
    }
}

fn mqtt_push_str(s: &str, out: &mut Vec<u8>) {
    let bytes = s.as_bytes();
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}

pub(super) fn mqtt_build_connect(client_id: &str, keepalive_s: u16) -> Vec<u8> {
    let mut body = Vec::with_capacity(16 + client_id.len());
    mqtt_push_str("MQTT", &mut body);
    body.push(4); // Protocol level 4 = MQTT 3.1.1
    body.push(0x02); // Clean Session
    body.extend_from_slice(&keepalive_s.to_be_bytes());
    mqtt_push_str(client_id, &mut body);

    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x10);
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub(super) fn mqtt_build_subscribe(packet_id: u16, topics: &[String]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + topics.len() * 64);
    body.extend_from_slice(&packet_id.to_be_bytes());
    for t in topics {
        mqtt_push_str(t, &mut body);
        body.push(0); // QoS 0
    }
    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x82);
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub(super) fn mqtt_build_publish(topic: &str, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + topic.len() + payload.len());
    mqtt_push_str(topic, &mut body);
    body.extend_from_slice(payload);
    let mut pkt = Vec::with_capacity(5 + body.len());
    pkt.push(0x30); // PUBLISH QoS 0
    mqtt_encode_remaining_len(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub(super) fn mqtt_build_puback(packet_id: u16) -> Vec<u8> {
    let b = packet_id.to_be_bytes();
    vec![0x40, 0x02, b[0], b[1]]
}

pub(super) fn mqtt_decode_packet(buf: &[u8]) -> Option<(u8, Vec<u8>, usize)> {
    if buf.len() < 2 {
        return None;
    }
    let header = buf[0];
    let mut mult: usize = 1;
    let mut rem_len: usize = 0;
    let mut idx = 1usize;
    loop {
        let byte = *buf.get(idx)?;
        rem_len += usize::from(byte & 0x7f) * mult;
        idx += 1;
        if (byte & 0x80) == 0 {
            break;
        }
        mult = mult.checked_mul(128)?;
        if idx > 5 {
            return None;
        }
    }
    let total = idx.checked_add(rem_len)?;
    if buf.len() < total {
        return None;
    }
    Some((header, buf[idx..total].to_vec(), total))
}

pub(super) fn mqtt_parse_publish(
    header: u8,
    body: &[u8],
) -> Option<(String, Option<u16>, Vec<u8>)> {
    if body.len() < 2 {
        return None;
    }
    let topic_len = usize::from(u16::from_be_bytes([body[0], body[1]]));
    let topic_end = 2 + topic_len;
    if body.len() < topic_end {
        return None;
    }
    let topic = String::from_utf8_lossy(&body[2..topic_end]).to_string();
    let qos = (header >> 1) & 0x03;
    let (pid, payload_start) = if qos > 0 {
        if body.len() < topic_end + 2 {
            return None;
        }
        (
            Some(u16::from_be_bytes([body[topic_end], body[topic_end + 1]])),
            topic_end + 2,
        )
    } else {
        (None, topic_end)
    };
    Some((topic, pid, body[payload_start..].to_vec()))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_aws_sigv4_headers(
    method: &str,
    host: &str,
    canonical_uri: &str,
    body: &[u8],
    region: &str,
    service: &str,
    access_key: &str,
    secret_key: &str,
    session_token: &str,
    amz_date: &str,
) -> Vec<(String, String)> {
    let date_stamp = &amz_date[..8];
    let payload_hash = sha256_hex(body);

    let canonical_headers = format!(
        "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\nx-amz-security-token:{session_token}\n"
    );
    let signed_headers = "host;x-amz-content-sha256;x-amz-date;x-amz-security-token";
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );

    let credential_scope = format!("{date_stamp}/{region}/{service}/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let k_date = hmac_sha256(
        format!("AWS4{secret_key}").as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );

    vec![
        ("Authorization".to_string(), authorization),
        ("x-amz-date".to_string(), amz_date.to_string()),
        ("x-amz-content-sha256".to_string(), payload_hash),
        (
            "x-amz-security-token".to_string(),
            session_token.to_string(),
        ),
    ]
}
