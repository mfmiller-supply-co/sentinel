use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, mpsc};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    CapabilityKind, IntegrationInstanceId, MetricValue, ResourceKind, StreamSource, metrics,
};
use sentinel_integrations::providers::mqtt_bridge::{
    decode_publish_body, encode_publish, extract_mqtt_telemetry_samples,
    parse_mqtt_payload_to_state_patch,
};
use sentinel_integrations::{
    AlderRidgeDemoProvider, IntegrationProvider, IntegrationRegistry, MockHouseholdProvider,
    MqttBridgeProvider, RtspCamerasProvider, WeatherProvider, register_builtin_providers,
};

// ── Minimal Pure-Rust Mock MQTT 3.1.1 Broker Helpers ─────────────────────────

async fn read_packet(stream: &mut TcpStream) -> std::io::Result<(u8, Vec<u8>)> {
    let mut first = [0u8; 1];
    stream.read_exact(&mut first).await?;
    let header = first[0];
    let mut mult: usize = 1;
    let mut rem_len: usize = 0;
    for _ in 0..4 {
        let mut b = [0u8; 1];
        stream.read_exact(&mut b).await?;
        rem_len += ((b[0] & 0x7f) as usize) * mult;
        if (b[0] & 0x80) == 0 {
            break;
        }
        mult *= 128;
    }
    let mut body = vec![0u8; rem_len];
    if rem_len > 0 {
        stream.read_exact(&mut body).await?;
    }
    Ok((header, body))
}

fn decode_connect_client_id(body: &[u8]) -> Option<String> {
    if body.len() < 2 {
        return None;
    }
    let proto_len = u16::from_be_bytes([body[0], body[1]]) as usize;
    let mut idx = 2 + proto_len + 4; // proto_name + level(1) + flags(1) + keepalive(2)
    if body.len() < idx + 2 {
        return None;
    }
    let cid_len = u16::from_be_bytes([body[idx], body[idx + 1]]) as usize;
    idx += 2;
    if body.len() < idx + cid_len {
        return None;
    }
    Some(String::from_utf8_lossy(&body[idx..idx + cid_len]).to_string())
}

fn decode_subscribe_topics(body: &[u8]) -> Option<(u16, Vec<String>)> {
    if body.len() < 2 {
        return None;
    }
    let packet_id = u16::from_be_bytes([body[0], body[1]]);
    let mut idx = 2;
    let mut topics = Vec::new();
    while idx + 2 <= body.len() {
        let tlen = u16::from_be_bytes([body[idx], body[idx + 1]]) as usize;
        idx += 2;
        if idx + tlen + 1 > body.len() {
            break;
        }
        topics.push(String::from_utf8_lossy(&body[idx..idx + tlen]).to_string());
        idx += tlen + 1; // topic + QoS byte
    }
    Some((packet_id, topics))
}

fn encode_suback(packet_id: u16, count: usize) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(4 + count);
    pkt.push(0x90); // SUBACK
    pkt.push((2 + count) as u8);
    pkt.extend_from_slice(&packet_id.to_be_bytes());
    pkt.extend(std::iter::repeat_n(0x00u8, count));
    pkt
}

// ── 1. MQTT Payload Electrical Extraction & Telemetry Tests ──────────────────

#[test]
fn mqtt_payload_extracts_power_energy_voltage_current_and_telemetry() {
    // Variant A: power, energy, voltage, current
    let payload_a =
        br#"{"state":"ON","power":142.5,"energy":12.34,"voltage":120.4,"current":1.18}"#;
    let patch_a = parse_mqtt_payload_to_state_patch("switch", payload_a, None);
    assert_eq!(patch_a["on"], json!(true));
    assert_eq!(patch_a["power_w"], json!(142.5));
    assert_eq!(patch_a["energy_kwh"], json!(12.34));
    assert_eq!(patch_a["voltage_v"], json!(120.4));
    assert_eq!(patch_a["current_a"], json!(1.18));

    let instance_id = IntegrationInstanceId::new();
    let samples_a = extract_mqtt_telemetry_samples(
        &patch_a,
        "mqtt:plug_a",
        "zigbee2mqtt/plug_a",
        Some(instance_id),
    );
    assert!(samples_a.iter().any(|s| {
        s.metric == metrics::POWER_W
            && s.value == MetricValue::Number(142.5)
            && s.unit.as_deref() == Some("W")
            && s.integration_instance_id == Some(instance_id.as_uuid())
            && s.tags.get("external_id").map(String::as_str) == Some("mqtt:plug_a")
            && s.tags.get("topic").map(String::as_str) == Some("zigbee2mqtt/plug_a")
    }));
    assert!(samples_a.iter().any(|s| {
        s.metric == metrics::ENERGY_KWH
            && s.value == MetricValue::Number(12.34)
            && s.unit.as_deref() == Some("kWh")
    }));
    assert!(samples_a.iter().any(|s| {
        s.metric == metrics::VOLTAGE_V
            && s.value == MetricValue::Number(120.4)
            && s.unit.as_deref() == Some("V")
    }));
    assert!(samples_a.iter().any(|s| {
        s.metric == metrics::CURRENT_A
            && s.value == MetricValue::Number(1.18)
            && s.unit.as_deref() == Some("A")
    }));

    // Variant B: watts + energy_kwh + stringified numbers
    let payload_b = br#"{"state":"OFF","watts":"88.25","energy_kwh":"4.75","voltage":"119.8","current":"0.74"}"#;
    let patch_b = parse_mqtt_payload_to_state_patch("switch", payload_b, None);
    assert_eq!(patch_b["on"], json!(false));
    assert_eq!(patch_b["power_w"], json!(88.25));
    assert_eq!(patch_b["energy_kwh"], json!(4.75));
    assert_eq!(patch_b["voltage_v"], json!(119.8));
    assert_eq!(patch_b["current_a"], json!(0.74));

    let samples_b =
        extract_mqtt_telemetry_samples(&patch_b, "mqtt:plug_b", "shelly/plug_b/status", None);
    assert_eq!(samples_b.len(), 4);
    assert!(
        samples_b
            .iter()
            .any(|s| s.metric == metrics::POWER_W && s.value == MetricValue::Number(88.25))
    );
    assert!(
        samples_b
            .iter()
            .any(|s| s.metric == metrics::ENERGY_KWH && s.value == MetricValue::Number(4.75))
    );

    // Variant C: active_power + total_energy (no voltage/current)
    let payload_c = br#"{"active_power":512.0,"total_energy":99.1}"#;
    let patch_c = parse_mqtt_payload_to_state_patch("energy_sensor", payload_c, None);
    assert_eq!(patch_c["power_w"], json!(512.0));
    assert_eq!(patch_c["energy_kwh"], json!(99.1));
    assert!(patch_c.get("voltage_v").is_none());
    assert!(patch_c.get("current_a").is_none());

    let samples_c =
        extract_mqtt_telemetry_samples(&patch_c, "mqtt:meter_c", "esphome/meter/state", None);
    assert_eq!(samples_c.len(), 2);
    assert!(
        samples_c
            .iter()
            .any(|s| s.metric == metrics::POWER_W && s.value == MetricValue::Number(512.0))
    );
    assert!(
        samples_c
            .iter()
            .any(|s| s.metric == metrics::ENERGY_KWH && s.value == MetricValue::Number(99.1))
    );
}

// ── 2. MQTT Auto-Discovered HA Discovery & Zigbee2MQTT Live Dispatch ─────────

#[tokio::test]
async fn mqtt_auto_discovered_ha_and_z2m_dispatch_live_updates_telemetry_and_commands() {
    let listener = match TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => l,
        Err(e) => panic!("bind mock mqtt broker: {e}"),
    };
    let port = match listener.local_addr() {
        Ok(a) => a.port(),
        Err(e) => panic!("local_addr: {e}"),
    };

    let subscribed_topics: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
    let published_commands: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let (live_tx, live_rx) = mpsc::channel::<(String, Vec<u8>)>(32);
    let live_rx = Arc::new(Mutex::new(live_rx));

    let sub_topics_srv = Arc::clone(&subscribed_topics);
    let pub_cmds_srv = Arc::clone(&published_commands);
    let live_rx_srv = Arc::clone(&live_rx);

    let broker_cancel = CancellationToken::new();
    let broker_cancel_srv = broker_cancel.clone();

    let broker_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = broker_cancel_srv.cancelled() => break,
                accepted = listener.accept() => {
                    let Ok((mut stream, _)) = accepted else {
                        break;
                    };
                    let sub_topics_conn = Arc::clone(&sub_topics_srv);
                    let pub_cmds_conn = Arc::clone(&pub_cmds_srv);
                    let live_rx_conn = Arc::clone(&live_rx_srv);
                    let cancel_conn = broker_cancel_srv.clone();
                    tokio::spawn(async move {
                        let Ok((hdr, body)) = read_packet(&mut stream).await else {
                            return;
                        };
                        if (hdr >> 4) != 1 {
                            return;
                        }
                        let cid = decode_connect_client_id(&body).unwrap_or_default();
                        if stream.write_all(&[0x20, 0x02, 0x00, 0x00]).await.is_err() {
                            return;
                        }
                        if cid.ends_with("-sub") {
                            if let Ok((shdr, sbody)) = read_packet(&mut stream).await
                                && (shdr >> 4) == 8
                                && let Some((pid, topics)) = decode_subscribe_topics(&sbody)
                            {
                                {
                                    let mut guard = sub_topics_conn.lock().await;
                                    for t in &topics {
                                        guard.insert(t.clone());
                                    }
                                }
                                let _ = stream.write_all(&encode_suback(pid, topics.len())).await;
                            }

                            let mut rx_guard = live_rx_conn.lock().await;
                            loop {
                                tokio::select! {
                                    _ = cancel_conn.cancelled() => break,
                                    msg = rx_guard.recv() => {
                                        let Some((topic, payload)) = msg else {
                                            break;
                                        };
                                        let pkt = encode_publish(&topic, &payload, false);
                                        if stream.write_all(&pkt).await.is_err() {
                                            break;
                                        }
                                    }
                                    pkt = read_packet(&mut stream) => {
                                        let Ok((phdr, pbody)) = pkt else {
                                            break;
                                        };
                                        let ptype = phdr >> 4;
                                        if ptype == 8 {
                                            if let Some((pid, topics)) = decode_subscribe_topics(&pbody) {
                                                {
                                                    let mut guard = sub_topics_conn.lock().await;
                                                    for t in &topics {
                                                        guard.insert(t.clone());
                                                    }
                                                }
                                                let _ = stream.write_all(&encode_suback(pid, topics.len())).await;
                                            }
                                        } else if ptype == 12 {
                                            let _ = stream.write_all(&[0xD0, 0x00]).await;
                                        } else if ptype == 14 {
                                            break;
                                        }
                                    }
                                }
                            }
                        } else if cid.ends_with("-cmd") {
                            while let Ok((phdr, pbody)) = read_packet(&mut stream).await {
                                let ptype = phdr >> 4;
                                if ptype == 3 {
                                    if let Some((topic, payload)) = decode_publish_body(phdr & 0x0f, &pbody) {
                                        let text = String::from_utf8_lossy(&payload).to_string();
                                        pub_cmds_conn.lock().await.push((topic, text));
                                    }
                                } else if ptype == 14 {
                                    break;
                                }
                            }
                        }
                    });
                }
            }
        }
    });

    let provider = MqttBridgeProvider::new();
    let (telemetry_tx, mut telemetry_rx) = mpsc::channel(64);
    provider.attach_telemetry_sink(telemetry_tx);

    // Crucial: cfg.devices is EMPTY so only auto-discovered devices exist.
    let config = json!({
        "host": "127.0.0.1",
        "port": port,
        "client_id": "sentinel-test-bus",
        "discovery_prefix": "homeassistant",
        "enable_ha_discovery": true,
        "enable_zigbee2mqtt": true,
        "devices": []
    });

    let instance_id = IntegrationInstanceId::new();
    let (event_tx, mut event_rx) = mpsc::channel(64);
    let sub_cancel = CancellationToken::new();

    let sub_provider = provider.clone();
    let sub_config = config.clone();
    let sub_cancel_task = sub_cancel.clone();
    let sub_task = tokio::spawn(async move {
        sub_provider
            .subscribe_events(instance_id, &sub_config, event_tx, sub_cancel_task)
            .await
    });

    // Wait until initial discovery wildcards are subscribed by the provider.
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let guard = subscribed_topics.lock().await;
            if guard.contains("homeassistant/+/+/config")
                && guard.contains("zigbee2mqtt/bridge/devices")
            {
                break;
            }
            drop(guard);
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for initial MQTT discovery subscriptions"));

    // 1) Send HA Discovery switch config (custom topic outside zigbee2mqtt/+ and not in cfg.devices)
    let ha_switch_cfg = br#"{
        "name": "Garage Workbench",
        "unique_id": "garage_workbench",
        "state_topic": "shelly/garage_wb/status",
        "command_topic": "shelly/garage_wb/cmd",
        "payload_on": "ON",
        "payload_off": "OFF"
    }"#;
    if let Err(e) = live_tx
        .send((
            "homeassistant/switch/garage_workbench/config".to_string(),
            ha_switch_cfg.to_vec(),
        ))
        .await
    {
        panic!("send ha switch config: {e}");
    }

    // 2) Send HA Discovery power sensor config
    let ha_sensor_cfg = br#"{
        "name": "Sump Pump Power",
        "unique_id": "sump_pump_power",
        "device_class": "power",
        "state_topic": "esphome/sump/state"
    }"#;
    if let Err(e) = live_tx
        .send((
            "homeassistant/sensor/sump_pump/power/config".to_string(),
            ha_sensor_cfg.to_vec(),
        ))
        .await
    {
        panic!("send ha sensor config: {e}");
    }

    // 3) Send Zigbee2MQTT bridge/devices catalog (Coordinator + Smart Outlet)
    let z2m_catalog = br#"[
        {
            "ieee_address": "0x00124b0000000001",
            "friendly_name": "Coordinator",
            "type": "Coordinator"
        },
        {
            "ieee_address": "0x00158d00aa11bb22",
            "friendly_name": "office_outlet",
            "type": "Router",
            "manufacturer": "Sonoff",
            "definition": {
                "model": "S31 Lite zb",
                "exposes": [{ "type": "switch" }]
            }
        }
    ]"#;
    if let Err(e) = live_tx
        .send((
            "zigbee2mqtt/bridge/devices".to_string(),
            z2m_catalog.to_vec(),
        ))
        .await
    {
        panic!("send z2m catalog: {e}");
    }

    // Collect the 3 discovery events and verify dynamic topic subscriptions landed on the broker
    let mut discovered_ids = HashSet::new();
    tokio::time::timeout(Duration::from_secs(3), async {
        while discovered_ids.len() < 3 {
            let Some(ev) = event_rx.recv().await else {
                panic!("event stream closed before all discoveries arrived");
            };
            if ev.event_type == "mqtt.device_discovered"
                && let Some(ext_id) = ev.external_resource_id
            {
                discovered_ids.insert(ext_id);
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for mqtt.device_discovered events"));

    assert!(discovered_ids.contains("mqtt:garage_workbench"));
    assert!(discovered_ids.contains("mqtt:sump_pump_power"));
    assert!(discovered_ids.contains("mqtt:z2m:0x00158d00aa11bb22"));
    assert!(!discovered_ids.contains("mqtt:z2m:Coordinator"));

    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let guard = subscribed_topics.lock().await;
            if guard.contains("shelly/garage_wb/status")
                && guard.contains("esphome/sump/state")
                && guard.contains("zigbee2mqtt/office_outlet")
            {
                break;
            }
            drop(guard);
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .unwrap_or_else(|_| {
        panic!("timed out waiting for dynamic SUBSCRIBE on auto-discovered topics")
    });

    // Now publish live state + electrical payloads on all 3 auto-discovered state_topics
    let live_payloads = vec![
        (
            "shelly/garage_wb/status".to_string(),
            br#"{"state":"ON","power":310.5,"energy":4.2,"voltage":120.8,"current":2.57}"#.to_vec(),
        ),
        (
            "esphome/sump/state".to_string(),
            br#"{"active_power":520.0,"energy_kwh":18.75,"voltage":119.5,"current":4.35}"#.to_vec(),
        ),
        (
            "zigbee2mqtt/office_outlet".to_string(),
            br#"{"state":"OFF","watts":12.4,"energy":0.85,"voltage":121.0,"current":0.10}"#
                .to_vec(),
        ),
    ];

    for (topic, payload) in live_payloads {
        if let Err(e) = live_tx.send((topic, payload)).await {
            panic!("send live payload: {e}");
        }
    }

    // Expect all 3 live mqtt.state_changed events without dropping any updates
    let mut state_events = std::collections::HashMap::new();
    tokio::time::timeout(Duration::from_secs(3), async {
        while state_events.len() < 3 {
            let Some(ev) = event_rx.recv().await else {
                panic!("event stream closed before live state updates arrived");
            };
            if ev.event_type == "mqtt.state_changed"
                && let Some(ext_id) = ev.external_resource_id
                && let Some(patch) = ev.state_patch
            {
                state_events.insert(ext_id, patch);
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for all 3 auto-discovered state_changed events"));

    let wb_patch = state_events
        .get("mqtt:garage_workbench")
        .unwrap_or_else(|| panic!("missing garage_workbench state patch"));
    assert_eq!(wb_patch["on"], json!(true));
    assert_eq!(wb_patch["power_w"], json!(310.5));
    assert_eq!(wb_patch["energy_kwh"], json!(4.2));
    assert_eq!(wb_patch["voltage_v"], json!(120.8));
    assert_eq!(wb_patch["current_a"], json!(2.57));

    let sump_patch = state_events
        .get("mqtt:sump_pump_power")
        .unwrap_or_else(|| panic!("missing sump_pump_power state patch"));
    assert_eq!(sump_patch["power_w"], json!(520.0));
    assert_eq!(sump_patch["energy_kwh"], json!(18.75));
    assert_eq!(sump_patch["voltage_v"], json!(119.5));
    assert_eq!(sump_patch["current_a"], json!(4.35));

    let z2m_patch = state_events
        .get("mqtt:z2m:0x00158d00aa11bb22")
        .unwrap_or_else(|| panic!("missing z2m office_outlet state patch"));
    assert_eq!(z2m_patch["on"], json!(false));
    assert_eq!(z2m_patch["power_w"], json!(12.4));
    assert_eq!(z2m_patch["energy_kwh"], json!(0.85));
    assert_eq!(z2m_patch["voltage_v"], json!(121.0));
    assert_eq!(z2m_patch["current_a"], json!(0.1));

    // Expect 12 TelemetrySamples (4 electrical metrics x 3 auto-discovered devices)
    let mut collected_samples = Vec::new();
    tokio::time::timeout(Duration::from_secs(3), async {
        while collected_samples.len() < 12 {
            let Some(sample) = telemetry_rx.recv().await else {
                panic!("telemetry channel closed early");
            };
            collected_samples.push(sample);
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for 12 TelemetrySamples"));

    assert!(collected_samples.iter().any(|s| {
        s.tags.get("external_id").map(String::as_str) == Some("mqtt:garage_workbench")
            && s.metric == metrics::POWER_W
            && s.value == MetricValue::Number(310.5)
    }));
    assert!(collected_samples.iter().any(|s| {
        s.tags.get("external_id").map(String::as_str) == Some("mqtt:sump_pump_power")
            && s.metric == metrics::POWER_W
            && s.value == MetricValue::Number(520.0)
    }));
    assert!(collected_samples.iter().any(|s| {
        s.tags.get("external_id").map(String::as_str) == Some("mqtt:z2m:0x00158d00aa11bb22")
            && s.metric == metrics::POWER_W
            && s.value == MetricValue::Number(12.4)
    }));

    // Verify execute_command resolves auto-discovered command_topics (even though cfg.devices is empty)
    let cmd1 = provider
        .execute_command(
            instance_id,
            &config,
            "mqtt:garage_workbench",
            "switch.set_state",
            &json!({ "on": true }),
        )
        .await;
    let Ok(res1) = cmd1 else {
        panic!("execute_command failed for HA-discovered switch: {cmd1:?}");
    };
    assert!(res1.confirmed);
    assert_eq!(res1.output["topic"], json!("shelly/garage_wb/cmd"));
    assert_eq!(res1.output["payload"], json!("ON"));

    let cmd2 = provider
        .execute_command(
            instance_id,
            &config,
            "mqtt:z2m:0x00158d00aa11bb22",
            "switch.set_state",
            &json!({ "on": false }),
        )
        .await;
    let Ok(res2) = cmd2 else {
        panic!("execute_command failed for Z2M-discovered switch: {cmd2:?}");
    };
    assert!(res2.confirmed);
    assert_eq!(res2.output["topic"], json!("zigbee2mqtt/office_outlet/set"));
    assert_eq!(res2.output["payload"], json!("OFF"));

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let guard = published_commands.lock().await;
            if guard.len() >= 2 {
                break;
            }
            drop(guard);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("broker did not receive both command PUBLISH packets"));

    let cmds = published_commands.lock().await.clone();
    assert!(cmds.contains(&("shelly/garage_wb/cmd".to_string(), "ON".to_string())));
    assert!(cmds.contains(&(
        "zigbee2mqtt/office_outlet/set".to_string(),
        "OFF".to_string()
    )));

    sub_cancel.cancel();
    broker_cancel.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(2), sub_task).await;
    let _ = tokio::time::timeout(Duration::from_secs(2), broker_task).await;
}

#[tokio::test]
async fn mqtt_discover_and_sync_populates_discovered_topics_and_emits_telemetry() {
    let listener = match TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => l,
        Err(e) => panic!("bind mock mqtt broker: {e}"),
    };
    let port = match listener.local_addr() {
        Ok(a) => a.port(),
        Err(e) => panic!("local_addr: {e}"),
    };

    let published_commands: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let pub_cmds_srv = Arc::clone(&published_commands);
    let broker_cancel = CancellationToken::new();
    let broker_cancel_srv = broker_cancel.clone();

    let broker_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = broker_cancel_srv.cancelled() => break,
                accepted = listener.accept() => {
                    let Ok((mut stream, _)) = accepted else {
                        break;
                    };
                    let Ok((hdr, body)) = read_packet(&mut stream).await else {
                        continue;
                    };
                    if (hdr >> 4) != 1 {
                        continue;
                    }
                    let cid = decode_connect_client_id(&body).unwrap_or_default();
                    if stream.write_all(&[0x20, 0x02, 0x00, 0x00]).await.is_err() {
                        continue;
                    }
                    if cid.ends_with("-sync") {
                        // Read initial SUBSCRIBE, send SUBACK + retained HA config + retained state
                        if let Ok((shdr, sbody)) = read_packet(&mut stream).await
                            && (shdr >> 4) == 8
                            && let Some((pid, topics)) = decode_subscribe_topics(&sbody)
                        {
                            let _ = stream.write_all(&encode_suback(pid, topics.len())).await;
                            let ha_cfg = br#"{"name":"Dryer Monitor","unique_id":"dryer_mon","state_topic":"home/dryer/state","command_topic":"home/dryer/cmd"}"#;
                            let _ = stream.write_all(&encode_publish("homeassistant/switch/dryer_mon/config", ha_cfg, true)).await;
                            let retained_state = br#"{"state":"ON","watts":2150.0,"energy":7.5,"voltage":240.0,"current":8.96}"#;
                            let _ = stream.write_all(&encode_publish("home/dryer/state", retained_state, true)).await;
                            // Wait briefly so provider processes both packets before closing or timing out
                            while let Ok(Ok((phdr, pbody))) = tokio::time::timeout(Duration::from_millis(800), read_packet(&mut stream)).await {
                                if (phdr >> 4) == 8 && let Some((dpid, dtopics)) = decode_subscribe_topics(&pbody) {
                                    let _ = stream.write_all(&encode_suback(dpid, dtopics.len())).await;
                                } else if (phdr >> 4) == 14 {
                                    break;
                                }
                            }
                        }
                    } else if cid.ends_with("-cmd") {
                        while let Ok((phdr, pbody)) = read_packet(&mut stream).await {
                            if (phdr >> 4) == 3 {
                                if let Some((topic, payload)) = decode_publish_body(phdr & 0x0f, &pbody) {
                                    pub_cmds_srv.lock().await.push((topic, String::from_utf8_lossy(&payload).to_string()));
                                }
                            } else if (phdr >> 4) == 14 {
                                break;
                            }
                        }
                    }
                }
            }
        }
    });

    let provider = MqttBridgeProvider::new();
    let (telemetry_tx, mut telemetry_rx) = mpsc::channel(32);
    provider.attach_telemetry_sink(telemetry_tx);

    let config = json!({
        "host": "127.0.0.1",
        "port": port,
        "client_id": "sentinel-sync-test",
        "devices": []
    });
    let instance_id = IntegrationInstanceId::new();

    let discovered = match provider.discover_and_sync(instance_id, &config).await {
        Ok(res) => res,
        Err(e) => panic!("discover_and_sync failed: {e}"),
    };
    assert_eq!(discovered.len(), 1);
    let dryer = &discovered[0];
    assert_eq!(dryer.external_id, "mqtt:dryer_mon");
    assert_eq!(dryer.state["power_w"], json!(2150.0));
    assert_eq!(dryer.state["energy_kwh"], json!(7.5));
    assert_eq!(dryer.state["voltage_v"], json!(240.0));
    assert_eq!(dryer.state["current_a"], json!(8.96));

    let mut seen_metrics = HashSet::new();
    while let Ok(sample) = telemetry_rx.try_recv() {
        seen_metrics.insert(sample.metric);
    }
    assert!(seen_metrics.contains(metrics::POWER_W));
    assert!(seen_metrics.contains(metrics::ENERGY_KWH));
    assert!(seen_metrics.contains(metrics::VOLTAGE_V));
    assert!(seen_metrics.contains(metrics::CURRENT_A));

    // Verify discover_and_sync populated discovered_topics for command dispatch
    let cmd_res = provider
        .execute_command(
            instance_id,
            &config,
            "mqtt:dryer_mon",
            "switch.set_state",
            &json!({ "on": false }),
        )
        .await;
    assert!(cmd_res.is_ok(), "command failed: {cmd_res:?}");

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if !published_commands.lock().await.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("expected command publish after discover_and_sync"));

    let cmds = published_commands.lock().await.clone();
    assert_eq!(
        cmds,
        vec![("home/dryer/cmd".to_string(), "OFF".to_string())]
    );

    broker_cancel.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(2), broker_task).await;
}

// ── 3. WeatherProvider Registry, Resource Synthesis & PWS Telemetry Tests ────

async fn spawn_mock_weather_http_server() -> (String, CancellationToken, tokio::task::JoinHandle<()>)
{
    let listener = match TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => l,
        Err(e) => panic!("bind mock weather server: {e}"),
    };
    let port = match listener.local_addr() {
        Ok(a) => a.port(),
        Err(e) => panic!("local_addr: {e}"),
    };
    let cancel = CancellationToken::new();
    let cancel_srv = cancel.clone();

    let handle = tokio::spawn(async move {
        let forecast_body = json!({
            "timezone": "America/Los_Angeles",
            "current": {
                "time": "2026-12-14T10:00",
                "temperature_2m": 51.2,
                "apparent_temperature": 49.0,
                "relative_humidity_2m": 74.0,
                "dew_point_2m": 43.1,
                "weather_code": 2,
                "is_day": 1,
                "precipitation": 0.02,
                "cloud_cover": 45.0,
                "pressure_msl": 1015.6,
                "wind_speed_10m": 7.4,
                "wind_gusts_10m": 12.1,
                "wind_direction_10m": 215.0,
                "visibility": 16093.4,
                "uv_index": 2.1
            },
            "hourly": { "time": [] },
            "daily": { "time": [] }
        })
        .to_string();

        let aqi_body = json!({
            "current": {
                "time": "2026-12-14T10:00",
                "us_aqi": 28,
                "european_aqi": 20,
                "pm2_5": 6.4,
                "pm10": 11.2,
                "ozone": 38.0
            }
        })
        .to_string();

        loop {
            tokio::select! {
                _ = cancel_srv.cancelled() => break,
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break;
                    };
                    let f_body = forecast_body.clone();
                    let a_body = aqi_body.clone();
                    tokio::spawn(async move {
                        let mut reader = BufReader::new(stream);
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).await.is_err() {
                            return;
                        }
                        loop {
                            let mut hdr = String::new();
                            if reader.read_line(&mut hdr).await.is_err() || hdr.trim().is_empty() {
                                break;
                            }
                        }
                        let body = if request_line.contains("/v1/air-quality") {
                            a_body
                        } else {
                            f_body
                        };
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let mut inner = reader.into_inner();
                        let _ = inner.write_all(resp.as_bytes()).await;
                    });
                }
            }
        }
    });

    (format!("http://127.0.0.1:{port}"), cancel, handle)
}

#[tokio::test]
async fn weather_provider_registers_synthesizes_resource_and_emits_pws_telemetry() {
    // 1. Registration in IntegrationRegistry & built-in registry
    let mut standalone = IntegrationRegistry::new();
    standalone.register(Arc::new(WeatherProvider::new()));
    assert!(standalone.get("weather").is_some());

    let mut builtin = IntegrationRegistry::new();
    register_builtin_providers(&mut builtin, true);
    let Some(weather_from_reg) = builtin.get("weather") else {
        panic!("weather provider must be registered in register_builtin_providers");
    };

    let desc = weather_from_reg.descriptor();
    assert_eq!(desc.provider_key, "weather");
    assert_eq!(desc.ui_schema["category"], json!("weather"));
    assert!(desc.ui_schema["fields"].is_object());
    assert!(!desc.setup_flows.is_empty());
    assert_eq!(desc.setup_flows[0].id, "weather_location_form");
    assert!(
        desc.supported_capabilities
            .contains(&CapabilityKind::TemperatureSensing)
    );
    assert!(
        desc.supported_capabilities
            .contains(&CapabilityKind::HumiditySensing)
    );
    assert!(
        desc.supported_capabilities
            .contains(&CapabilityKind::BarometricPressure)
    );

    assert!(
        weather_from_reg
            .validate_config(&json!({ "latitude": 45.5, "longitude": -122.6 }))
            .is_ok()
    );
    assert!(
        weather_from_reg
            .validate_config(&json!({ "latitude": 120.0, "longitude": -122.6 }))
            .is_err()
    );

    // 2. Local PWS ingestion via ingest_station emits canonical TelemetrySamples
    let provider = WeatherProvider::new();
    let (tx, mut rx) = mpsc::channel(64);
    provider.attach_telemetry_sink(tx);

    let pws_json = br#"{
        "station_name": "Garden Tempest",
        "station_type": "Tempest",
        "temp_f": 62.4,
        "humidity_pct": 58.0,
        "pressure_hpa": 1017.8,
        "wind_speed_mph": 6.5,
        "wind_gust_mph": 12.0,
        "rain_rate_in": 0.08,
        "uv_index": 3.4
    }"#;
    let ingest_res = provider
        .ingest_station("application/json", pws_json, None)
        .await;
    let Ok((persisted, returned_samples)) = ingest_res else {
        panic!("ingest_station failed: {ingest_res:?}");
    };
    assert_eq!(persisted.station_name, "Garden Tempest");
    assert_eq!(persisted.temp_f, Some(62.4));
    assert!(!returned_samples.is_empty());

    let mut emitted = Vec::new();
    while let Ok(sample) = rx.try_recv() {
        emitted.push(sample);
    }

    let has_metric = |samples: &[sentinel_core::TelemetrySample], key: &str| -> bool {
        samples.iter().any(|s| {
            s.metric == key
                && s.provider_key == "weather"
                && matches!(s.value, MetricValue::Number(v) if v.is_finite())
        })
    };
    assert!(has_metric(&emitted, metrics::OUTDOOR_TEMP_F));
    assert!(has_metric(&emitted, metrics::OUTDOOR_HUMIDITY_PCT));
    assert!(has_metric(&emitted, metrics::BAROMETER_HPA));
    assert!(has_metric(&emitted, metrics::WIND_SPEED_MPH));
    assert!(has_metric(&emitted, metrics::WIND_GUST_MPH));
    assert!(has_metric(&emitted, metrics::PRECIP_IN));
    assert!(has_metric(&emitted, metrics::UV_INDEX));
    assert!(has_metric(&emitted, metrics::DEW_POINT_F));

    // Also verify Ecowitt form-urlencoded PWS ingestion
    let ecowitt_form = b"stationtype=GW2000A&tempf=48.2&humidity=72&baromrelin=30.05&windspeedmph=4.1&windgustmph=8.5&rainratein=0.03&uv=1.2";
    let form_res = provider
        .ingest_station("application/x-www-form-urlencoded", ecowitt_form, None)
        .await;
    assert!(form_res.is_ok(), "ecowitt ingest failed: {form_res:?}");
    let mut form_metrics = HashSet::new();
    while let Ok(sample) = rx.try_recv() {
        form_metrics.insert(sample.metric);
    }
    assert!(form_metrics.contains(metrics::OUTDOOR_TEMP_F));
    assert!(form_metrics.contains(metrics::OUTDOOR_HUMIDITY_PCT));
    assert!(form_metrics.contains(metrics::BAROMETER_HPA));
    assert!(form_metrics.contains(metrics::WIND_SPEED_MPH));
    assert!(form_metrics.contains(metrics::PRECIP_IN));

    // 3. Resource synthesis via discover_and_sync (backed by local mock Open-Meteo server)
    let (base_url, srv_cancel, srv_task) = spawn_mock_weather_http_server().await;
    let instance_id = IntegrationInstanceId::new();
    let weather_cfg = json!({
        "latitude": 45.5152,
        "longitude": -122.6784,
        "station_name": "Alder Ridge Weather Station",
        "use_local_station": true,
        "forecast_base_url": base_url,
        "aqi_base_url": base_url
    });

    let resources = match provider.discover_and_sync(instance_id, &weather_cfg).await {
        Ok(r) => r,
        Err(e) => panic!("weather discover_and_sync failed: {e}"),
    };
    assert_eq!(resources.len(), 1);
    let station = &resources[0];
    assert_eq!(station.external_id, "weather:station");
    assert_eq!(station.name, "Alder Ridge Weather Station");
    assert_eq!(station.kind, ResourceKind::Sensor);

    let cap_kinds: Vec<CapabilityKind> = station.capabilities.iter().map(|c| c.kind).collect();
    assert!(cap_kinds.contains(&CapabilityKind::TemperatureSensing));
    assert!(cap_kinds.contains(&CapabilityKind::HumiditySensing));
    assert!(cap_kinds.contains(&CapabilityKind::BarometricPressure));
    assert!(cap_kinds.contains(&CapabilityKind::HealthReporting));

    // Blended local PWS temp (48.2°F) overrides regional Open-Meteo temp while AQI comes from AQI API
    assert_eq!(station.state["source"], json!("local_pws"));
    assert_eq!(station.state["outdoor_temp_f"], json!(48.2));
    assert_eq!(station.state["aqi"], json!(28));
    assert!(station.state["barometer_hpa"].as_f64().is_some());

    let mut sync_metrics = HashSet::new();
    while let Ok(sample) = rx.try_recv() {
        sync_metrics.insert(sample.metric);
    }
    assert!(sync_metrics.contains(metrics::OUTDOOR_TEMP_F));
    assert!(sync_metrics.contains(metrics::BAROMETER_HPA));
    assert!(sync_metrics.contains(metrics::AQI));

    // Clearing local PWS falls back to Open-Meteo values on refresh
    let clear_res = provider
        .execute_command(
            instance_id,
            &weather_cfg,
            "weather:station",
            "weather.clear_station",
            &json!({}),
        )
        .await;
    assert!(clear_res.is_ok());

    let refresh_res = match provider
        .execute_command(
            instance_id,
            &weather_cfg,
            "weather:station",
            "weather.refresh",
            &json!({}),
        )
        .await
    {
        Ok(r) => r,
        Err(e) => panic!("weather.refresh failed: {e}"),
    };
    assert!(refresh_res.confirmed);
    assert_eq!(refresh_res.output["source"], json!("open_meteo"));
    assert_eq!(refresh_res.output["outdoor_temp_f"], json!(51.2));

    srv_cancel.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(2), srv_task).await;
}

// ── 4. CameraMediaProvider Sub-Trait Checks ──────────────────────────────────

#[tokio::test]
async fn camera_media_provider_lane_distinguishes_camera_and_non_camera_providers() {
    let mut registry = IntegrationRegistry::new();
    register_builtin_providers(&mut registry, true);

    let mock_provider = MockHouseholdProvider::new();
    let demo_provider = AlderRidgeDemoProvider::default();
    let rtsp_provider = RtspCamerasProvider::new();

    assert!(mock_provider.as_media_provider().is_some());
    assert!(demo_provider.as_media_provider().is_some());
    assert!(rtsp_provider.as_media_provider().is_some());

    let expected_media_keys: HashSet<&str> = ["mock_household", "alder_ridge_demo", "rtsp_cameras"]
        .into_iter()
        .collect();

    for p in registry.providers() {
        let key = p.descriptor().provider_key;
        if expected_media_keys.contains(key.as_str()) {
            assert!(
                p.as_media_provider().is_some(),
                "expected CameraMediaProvider for '{key}'"
            );
        } else {
            assert!(
                p.as_media_provider().is_none(),
                "expected non-camera provider '{key}' to return None from as_media_provider()"
            );
        }
    }

    // Exercise CameraMediaProvider operations on MockHouseholdProvider & AlderRidgeDemoProvider
    let iid = IntegrationInstanceId::new();
    let empty_cfg = json!({});

    let Some(mock_media) = mock_provider.as_media_provider() else {
        panic!("MockHouseholdProvider should implement CameraMediaProvider");
    };
    let snap = match mock_media
        .fetch_snapshot(iid, &empty_cfg, "front-door-cam", "main")
        .await
    {
        Ok(bytes) => bytes,
        Err(e) => panic!("mock fetch_snapshot failed: {e}"),
    };
    assert!(snap.starts_with(&[0xFF, 0xD8]));

    let stream = match mock_media
        .provision_stream(iid, &empty_cfg, "front-door-cam", "main", "high")
        .await
    {
        Ok(ep) => ep,
        Err(e) => panic!("mock provision_stream failed: {e}"),
    };
    assert_eq!(stream.lens_id, "main");
    assert!(matches!(stream.source, StreamSource::Rtsp { .. }));
    assert!(stream.source.rtsp_url().is_some());

    let Some(demo_media) = demo_provider.as_media_provider() else {
        panic!("AlderRidgeDemoProvider should implement CameraMediaProvider");
    };
    let pkg_stream = match demo_media
        .provision_stream(iid, &empty_cfg, "cam.doorbell", "package", "high")
        .await
    {
        Ok(ep) => ep,
        Err(e) => panic!("demo package provision_stream failed: {e}"),
    };
    assert_eq!(pkg_stream.lens_id, "package");
    assert_eq!(
        pkg_stream.source.rtsp_url(),
        Some("rtsp://127.0.0.1:7447/demo/cam.doorbell/package")
    );

    let now = Utc::now();
    let timeline = match demo_media
        .list_camera_timeline(
            iid,
            &empty_cfg,
            "cam.doorbell",
            now - chrono::Duration::hours(2),
            now,
        )
        .await
    {
        Ok(tl) => tl,
        Err(e) => panic!("demo list_camera_timeline failed: {e}"),
    };
    assert!(!timeline.is_empty());

    let demo_resources = match demo_provider.discover_and_sync(iid, &empty_cfg).await {
        Ok(r) => r,
        Err(e) => panic!("demo discover_and_sync failed: {e}"),
    };
    let doorbell = demo_resources
        .iter()
        .find(|r| r.external_id == "cam.doorbell")
        .unwrap_or_else(|| panic!("demo should include cam.doorbell"));
    assert!(
        doorbell
            .capabilities
            .iter()
            .any(|c| c.kind == CapabilityKind::MultiLens)
    );
}
