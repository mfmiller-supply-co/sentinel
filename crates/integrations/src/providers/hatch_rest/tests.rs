use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{aws_mqtt::*, catalog::*, shadow::*, types::*};

#[test]
fn hmac_sha256_matches_rfc4231_vector() {
    // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
    let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
    assert_eq!(
        hex::encode(mac),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

#[test]
fn parses_riot_2nd_gen_shadow_state() {
    let fav = HatchRoutineDetail {
        id: 42,
        name: "Bedtime".into(),
        display_name: "Bedtime".into(),
        routine_type: "favorite".into(),
        active: true,
        enabled: true,
        display_order: Some(0),
        has_schedule: false,
        start_time: None,
        end_time: None,
        start_time_raw: None,
        end_time_raw: None,
        days_of_week: None,
        days_label: None,
        sound_id: Some(10137),
        sound_name: Some("White Noise".into()),
        volume: Some(40),
        color_name: Some("Amber".into()),
        rgb: Some([255, 130, 20]),
        brightness: Some(30),
        duration_minutes: None,
        steps: vec![],
    };
    let meta = HatchDeviceMeta {
        name: "Freddy's Hatch".into(),
        thing_name: "riot-abc".into(),
        mac: "AA:BB:CC:DD:EE:FF".into(),
        product: "riot".into(),
        favorites: vec![fav.clone()],
        routines: vec![fav],
        schedules: vec![],
        sound_catalog: vec![],
        color_catalog: HashMap::new(),
    };
    let shadow = json!({
        "state": {
            "reported": {
                "connected": true,
                "toddlerLockOn": true,
                "deviceInfo": { "f": "3.1.2", "b": 88 },
                "current": {
                    "playing": "routine",
                    "srId": 42,
                    "step": 1,
                    "sound": { "id": 10137, "v": 26214 },
                    "color": { "id": 9999, "r": 65535, "g": 32768, "b": 0, "i": 19661 }
                }
            }
        }
    });
    let st = parse_hatch_shadow(&meta, &shadow);
    assert_eq!(st["on"], json!(true));
    assert_eq!(st["is_playing"], json!(true));
    assert_eq!(st["is_light_on"], json!(true));
    assert_eq!(st["sound_name"], json!("White Noise"));
    assert_eq!(st["volume"], json!(40));
    assert_eq!(st["brightness"], json!(30));
    assert_eq!(st["toddler_lock"], json!(true));
    assert_eq!(st["battery_level"], json!(88));
    assert_eq!(st["current_routine_id"], json!(42));
    assert_eq!(st["active_routine_name"], json!("Bedtime"));
}

#[test]
fn parses_hatch_routines_steps_schedules_and_custom_labels() {
    let raw_custom = json!({
        "id": 153831635,
        "name": "Custom",
        "type": "routine",
        "active": true,
        "enabled": true,
        "startTime": "2025-07-20 19:30:00",
        "endTime": "2025-07-21 07:00:00",
        "daysOfWeek": 127,
        "steps": [
            {
                "name": "Sleep",
                "duration": 1800,
                "sound": { "id": 10137, "v": 29491 },
                "color": { "id": 9999, "r": 65535, "g": 7710, "b": 2570, "i": 16384 }
            }
        ]
    });
    let Some(parsed) = parse_hatch_routine_item(&raw_custom, "routine", &[], &HashMap::new())
    else {
        panic!("routine should parse");
    };
    assert!(parsed.has_schedule);
    assert_eq!(parsed.start_time.as_deref(), Some("7:30 PM"));
    assert_eq!(parsed.end_time.as_deref(), Some("7:00 AM"));
    assert_eq!(parsed.days_label.as_deref(), Some("Every day"));
    assert_eq!(parsed.sound_name.as_deref(), Some("White Noise"));
    assert_eq!(parsed.volume, Some(45));
    assert_eq!(parsed.brightness, Some(25));
    assert_eq!(parsed.duration_minutes, Some(30));
    assert!(parsed.display_name.contains("White Noise 45%"));
    assert!(parsed.display_name.contains("7:30 PM"));
}

#[test]
fn sigv4_encodes_colons_and_builds_iot_wss_url() {
    assert_eq!(
        sigv4_uri_encode("00:11:22:33:44:55-riot"),
        "00%3A11%3A22%3A33%3A44%3A55-riot"
    );
    let sess = AwsSession {
        auth_token: "tok".into(),
        region: "us-east-1".into(),
        endpoint: "example-ats.iot.us-east-1.amazonaws.com".into(),
        access_key: "ASIAEXAMPLE".into(),
        secret_key: "secret".into(),
        session_token: "IQoJ+/=".into(),
        expires_at: Instant::now() + Duration::from_secs(60),
    };
    let url = build_aws_iot_wss_url(&sess, "20261205T235959Z");
    assert!(url.starts_with("wss://example-ats.iot.us-east-1.amazonaws.com/mqtt?"));
    assert!(url.contains("iotdevicegateway"));
    let sig_pos = url.find("&X-Amz-Signature=").unwrap_or(0);
    let tok_pos = url.find("&X-Amz-Security-Token=").unwrap_or(0);
    assert!(sig_pos > 0 && tok_pos > sig_pos);
    assert!(url.ends_with("IQoJ%2B%2F%3D"));
}

#[test]
fn mqtt_packet_codec_roundtrips_publish() {
    let pkt = mqtt_build_publish(
        "$aws/things/00:11:22:33:44:55-riot/shadow/get/accepted",
        br#"{"state":{"reported":{"connected":true}}}"#,
    );
    let Some((hdr, body, used)) = mqtt_decode_packet(&pkt) else {
        panic!("mqtt packet should decode");
    };
    assert_eq!(used, pkt.len());
    assert_eq!(hdr >> 4, 3);
    let Some((topic, pid, payload)) = mqtt_parse_publish(hdr, &body) else {
        panic!("publish should parse");
    };
    assert_eq!(
        topic,
        "$aws/things/00:11:22:33:44:55-riot/shadow/get/accepted"
    );
    assert!(pid.is_none());
    assert_eq!(payload, br#"{"state":{"reported":{"connected":true}}}"#);
}

#[test]
fn parses_riot_scheduled_routine_update_documents_envelope() {
    let bedtime = HatchRoutineDetail {
        id: 292_582_827,
        name: "Calming Melody".into(),
        display_name: "Calming Melody".into(),
        routine_type: "sleep".into(),
        active: true,
        enabled: true,
        display_order: Some(5),
        has_schedule: true,
        start_time: Some("6:45 PM".into()),
        end_time: None,
        start_time_raw: None,
        end_time_raw: None,
        days_of_week: Some(127),
        days_label: Some("Every day".into()),
        sound_id: Some(30468),
        sound_name: Some("Calming Melody".into()),
        volume: Some(45),
        color_name: Some("Orange".into()),
        rgb: Some([255, 173, 50]),
        brightness: Some(40),
        duration_minutes: Some(15),
        steps: vec![
            HatchRoutineStep {
                index: 1,
                name: Some("Calming Melody".into()),
                sound_id: Some(30468),
                sound_name: Some("Calming Melody".into()),
                volume: Some(45),
                color_name: Some("Orange".into()),
                rgb: Some([255, 173, 50]),
                brightness: Some(40),
                duration_minutes: Some(15),
            },
            HatchRoutineStep {
                index: 2,
                name: Some("Brown Noise".into()),
                sound_id: Some(10200),
                sound_name: Some("Brown Noise".into()),
                volume: Some(38),
                color_name: Some("Orange".into()),
                rgb: Some([255, 173, 50]),
                brightness: Some(66),
                duration_minutes: None,
            },
        ],
    };
    let meta = HatchDeviceMeta {
        name: "Nursery Hatch".into(),
        thing_name: "00:11:22:33:44:55-riot".into(),
        mac: "00:11:22:33:44:55".into(),
        product: "riot".into(),
        favorites: vec![],
        routines: vec![bedtime.clone()],
        schedules: vec![bedtime],
        sound_catalog: vec![],
        color_catalog: HashMap::new(),
    };
    // Simulate AWS IoT `update/documents` where `current` only specifies routine/step
    let envelope = json!({
        "current": {
            "state": {
                "reported": {
                    "connected": true,
                    "current": {
                        "playing": "routine",
                        "srId": 292_582_827,
                        "step": 2
                    }
                }
            }
        }
    });
    let st = parse_hatch_shadow(&meta, &envelope);
    assert_eq!(st["on"], json!(true));
    assert_eq!(st["is_playing"], json!(true));
    assert_eq!(st["is_light_on"], json!(true));
    assert_eq!(st["sound_name"], json!("Brown Noise"));
    assert_eq!(st["volume"], json!(38));
    assert_eq!(st["brightness"], json!(66));
}
