#![allow(clippy::unwrap_used)]

use std::net::IpAddr;

use ed25519_dalek::{Signer, SigningKey};
use sentinel_core::{StreamEndpoint, StreamSource};
use sentinel_homekit::crypto::{
    HapSessionCipher, PairVerifySession, SrpClientHelper, SrpServerSession, aead_decrypt,
    aead_encrypt, hkdf_sha512,
};
use sentinel_homekit::media::{CameraStreamSession, HksvFragment, HksvRecordingBuffer};
use sentinel_homekit::{build_setup_uri, compute_setup_hash, tlv8};
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519Secret};

#[test]
fn tlv8_handles_large_fragmented_values() {
    let big = vec![0xABu8; 600];
    let encoded = tlv8::encode(&[(tlv8::tag::PUBLIC_KEY, &big), (tlv8::tag::STATE, &[0x02])]);
    let decoded = tlv8::decode(&encoded).unwrap();
    assert_eq!(decoded[&tlv8::tag::PUBLIC_KEY], big);
    assert_eq!(decoded[&tlv8::tag::STATE], vec![0x02]);
}

#[test]
fn setup_uri_and_hash_match_hap_format() {
    let uri = build_setup_uri(2, "123-45-678", "SNTL");
    assert!(uri.starts_with("X-HM://"));
    assert_eq!(uri.len(), "X-HM://".len() + 9 + 4);
    assert!(uri.ends_with("SNTL"));

    let sh = compute_setup_hash("SNTL", "AA:BB:CC:DD:EE:FF");
    assert_eq!(sh.len(), 8); // 4 bytes base64 encoded
}

#[test]
fn full_srp6a_pair_setup_and_pair_verify_with_encrypted_session() {
    let pin = "482-19-731";
    let mut server = SrpServerSession::start(pin);
    let (a_pub, m1, expected_m2, client_k) =
        SrpClientHelper::compute_m3(pin, server.salt(), &server.public_key_bytes());

    let server_m2 = server.verify_client(&a_pub, &m1).unwrap();
    assert_eq!(server_m2, expected_m2);
    assert_eq!(server.session_key().unwrap(), client_k.as_slice());

    // Now test Pair-Verify M1..M4 + encrypted HAP HTTP frame exchange
    let acc_signing = SigningKey::from_bytes(&[7u8; 32]);
    let ctrl_signing = SigningKey::from_bytes(&[9u8; 32]);
    let ctrl_ephemeral = X25519Secret::from([11u8; 32]);
    let ctrl_eph_pub = X25519PublicKey::from(&ctrl_ephemeral);

    let (pv_server, acc_eph_pub_bytes, enc_m2) =
        PairVerifySession::handle_m1("AA:BB:CC:DD:EE:FF", &acc_signing, ctrl_eph_pub.as_bytes())
            .unwrap();

    // Client decrypts M2, signs M3
    let shared = ctrl_ephemeral.diffie_hellman(&X25519PublicKey::from(acc_eph_pub_bytes));
    let pv_key = hkdf_sha512(
        shared.as_bytes(),
        b"Pair-Verify-Encrypt-Salt",
        b"Pair-Verify-Encrypt-Info",
    );
    let m2_plain = aead_decrypt(&pv_key, b"PV-Msg02", &[], &enc_m2).unwrap();
    let m2_tlv = tlv8::decode(&m2_plain).unwrap();
    assert_eq!(m2_tlv[&tlv8::tag::IDENTIFIER], b"AA:BB:CC:DD:EE:FF");

    let mut ctrl_info = Vec::new();
    ctrl_info.extend_from_slice(ctrl_eph_pub.as_bytes());
    ctrl_info.extend_from_slice(b"ios-controller-1");
    ctrl_info.extend_from_slice(&acc_eph_pub_bytes);
    let ctrl_sig = ctrl_signing.sign(&ctrl_info);
    let m3_sub = tlv8::encode(&[
        (tlv8::tag::IDENTIFIER, b"ios-controller-1"),
        (tlv8::tag::SIGNATURE, &ctrl_sig.to_bytes()),
    ]);
    let enc_m3 = aead_encrypt(&pv_key, b"PV-Msg03", &[], &m3_sub).unwrap();

    let (ctrl_id, mut server_cipher) = pv_server
        .handle_m3(&enc_m3, |_| Some(ctrl_signing.verifying_key().to_bytes()))
        .unwrap();
    assert_eq!(ctrl_id, "ios-controller-1");

    // Derive symmetric client cipher (swapped read/write keys) and exchange >1024-byte encrypted frame
    let client_write = hkdf_sha512(
        shared.as_bytes(),
        b"Control-Salt",
        b"Control-Write-Encryption-Key",
    );
    let client_read = hkdf_sha512(
        shared.as_bytes(),
        b"Control-Salt",
        b"Control-Read-Encryption-Key",
    );
    let mut client_cipher = HapSessionCipher::new(client_read, client_write);

    let msg = vec![b'X'; 2500];
    let wire = client_cipher.encrypt_frame(&msg).unwrap();
    let decrypted = server_cipher.decrypt_frame(&wire).unwrap();
    assert_eq!(decrypted, msg);
}

#[test]
fn camera_srtp_negotiation_and_hksv_prebuffer_ring() {
    let sess = CameraStreamSession::negotiate(
        [1u8; 16],
        "rtsps://192.168.1.1:7441/cam01".into(),
        "H264",
        "192.168.1.50".parse::<IpAddr>().unwrap(),
        55100,
        55102,
        true,
    );
    assert!(sess.passthrough_video);
    let args = sess.build_ffmpeg_args();
    assert!(args.contains(&"copy".to_string()));
    assert!(
        args.iter()
            .any(|a| a.starts_with("srtp://192.168.1.50:55100"))
    );

    // HKSV pre-buffer respects memory bounds and aligns clips to keyframes
    let mut ring = HksvRecordingBuffer::new(3, 1024 * 1024);
    ring.set_init_segment(b"ftypmoov".to_vec());
    ring.push_fragment(HksvFragment {
        sequence_number: 1,
        duration_ms: 1000,
        is_keyframe: false,
        data: b"moof1".to_vec(),
    });
    ring.push_fragment(HksvFragment {
        sequence_number: 2,
        duration_ms: 1000,
        is_keyframe: true,
        data: b"moof2-key".to_vec(),
    });
    ring.push_fragment(HksvFragment {
        sequence_number: 3,
        duration_ms: 1000,
        is_keyframe: false,
        data: b"moof3".to_vec(),
    });
    let clip = ring.drain_for_hds_clip();
    assert_eq!(
        clip,
        vec![
            b"ftypmoov".to_vec(),
            b"moof2-key".to_vec(),
            b"moof3".to_vec()
        ]
    );
}

#[test]
fn camera_stream_session_negotiates_from_stream_endpoint() {
    let rtsp_ep = StreamEndpoint {
        source: StreamSource::Rtsp {
            url: "rtsps://192.168.1.1:7441/cam01".to_string(),
        },
        lens_id: "main".to_string(),
        codec_video: "H264".to_string(),
        codec_audio: Some("aac".to_string()),
        width: 1920,
        height: 1080,
        fps: 30,
    };
    let sess = CameraStreamSession::negotiate_from_endpoint(
        [2u8; 16],
        &rtsp_ep,
        "192.168.1.50".parse::<IpAddr>().unwrap(),
        55200,
        55202,
        false,
    )
    .unwrap();
    assert_eq!(sess.source_rtsp_url, "rtsps://192.168.1.1:7441/cam01");
    assert!(sess.passthrough_video);

    let hls_ep = StreamEndpoint {
        source: StreamSource::Hls {
            url: "https://example.local/live.m3u8".to_string(),
        },
        lens_id: "main".to_string(),
        codec_video: "H264".to_string(),
        codec_audio: None,
        width: 1280,
        height: 720,
        fps: 24,
    };
    assert!(
        CameraStreamSession::negotiate_from_endpoint(
            [3u8; 16],
            &hls_ep,
            "192.168.1.50".parse::<IpAddr>().unwrap(),
            55200,
            55202,
            false,
        )
        .is_err()
    );
}
