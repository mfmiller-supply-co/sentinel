//! Continuous intelligent LAN auto-discovery engine.
//!
//! Discovers local household devices automatically via:
//! - mDNS / DNS-SD (`_hap._tcp.local.`, `_hue._tcp.local.`, `_shelly._tcp.local.`,
//!   `_http._tcp.local.`, `_matter._tcp.local.`, `_matterc._udp.local.`)
//! - TP-Link Kasa local UDP port 9999 XOR-cipher discovery broadcast
//! - Cross-integration hints (e.g. UniFi OS Network console co-located with UniFi Protect)

use std::collections::{BTreeMap, HashSet};
use std::net::IpAddr;
use std::time::Duration;

use chrono::Utc;
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde_json::{Value, json};
use tokio::net::UdpSocket;
use tokio_util::sync::CancellationToken;

use sentinel_application::AppService;
use sentinel_core::{DiscoveredNetworkDevice, DomainEvent, TaskLifecycleState};

const MDNS_SERVICE_TYPES: &[&str] = &[
    "_hap._tcp.local.",
    "_hue._tcp.local.",
    "_home-assistant._tcp.local.",
    "_shelly._tcp.local.",
    "_http._tcp.local.",
    "_matter._tcp.local.",
    "_matterc._udp.local.",
    "_meshcop._udp.local.",
];

/// Runs the supervised LAN auto-discovery task: passive mDNS browsers + active UDP/gateway scans.
pub async fn run_lan_discovery_loop(app: AppService, cancel: CancellationToken) {
    app.runtime()
        .upsert_task(
            "lan-discovery",
            "discovery",
            TaskLifecycleState::Running,
            vec!["mdns".into(), "event-bus".into()],
            None,
            false,
        )
        .await;

    let daemon = match ServiceDaemon::new() {
        Ok(d) => Some(d),
        Err(err) => {
            tracing::warn!(error = %err, "mDNS discovery daemon failed to start; falling back to active LAN scans");
            None
        }
    };

    // Spawn a lightweight receiver task per mDNS service type.
    let mut mdns_handles = Vec::new();
    if let Some(ref mdns) = daemon {
        for &svc_type in MDNS_SERVICE_TYPES {
            match mdns.browse(svc_type) {
                Ok(rx) => {
                    let app_c = app.clone();
                    let cancel_c = cancel.child_token();
                    let st = svc_type.to_string();
                    mdns_handles.push(tokio::spawn(async move {
                        loop {
                            let recv_fut = rx.recv_async();
                            tokio::select! {
                                _ = cancel_c.cancelled() => break,
                                ev = recv_fut => {
                                    match ev {
                                        Ok(ServiceEvent::ServiceResolved(info)) => {
                                            if let Some(dev) = classify_mdns_service(&st, &info) {
                                                record_discovered(&app_c, dev).await;
                                            }
                                        }
                                        Ok(_) => {}
                                        Err(_) => break,
                                    }
                                }
                            }
                        }
                    }));
                }
                Err(err) => {
                    tracing::debug!(service = svc_type, error = %err, "Failed to browse mDNS service type");
                }
            }
        }
    }

    // Immediate startup active scan (Kasa UDP + UniFi co-location + configured status refresh)
    run_active_lan_scan(&app).await;

    let mut scan_rx = app.runtime().subscribe_discovery_scans();
    let mut periodic = tokio::time::interval(Duration::from_secs(90));
    periodic.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    periodic.tick().await;

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = periodic.tick() => {
                run_active_lan_scan(&app).await;
                app.runtime().prune_stale_discovered_devices(3600).await;
            }
            res = scan_rx.recv() => {
                if res.is_ok() {
                    run_active_lan_scan(&app).await;
                }
            }
        }
    }

    for h in mdns_handles {
        h.abort();
    }
    if let Some(mdns) = daemon {
        let _ = mdns.shutdown();
    }

    app.runtime()
        .upsert_task(
            "lan-discovery",
            "discovery",
            TaskLifecycleState::Stopped,
            vec![],
            None,
            false,
        )
        .await;
}

/// Runs active LAN probes (TP-Link Kasa UDP 9999 broadcast + UniFi OS co-location check)
/// and refreshes `already_configured` flags for all discovered devices.
pub async fn run_active_lan_scan(app: &AppService) {
    let configured_hosts = collect_configured_hosts(app).await;

    // 1. TP-Link Kasa local UDP port 9999 broadcast scan
    for mut dev in scan_kasa_udp(Duration::from_millis(1200)).await {
        dev.already_configured = is_device_configured(&configured_hosts, &dev);
        record_discovered_with_hosts(app, dev, &configured_hosts).await;
    }

    // 2. Suggest UniFi Network if UniFi Protect is already configured on a UniFi OS host
    if let Ok(integrations) = app.store().list_integrations().await {
        let has_unifi_network = integrations
            .iter()
            .any(|i| i.provider_key == "unifi_network");
        for inst in integrations
            .iter()
            .filter(|i| i.provider_key == "unifi_protect")
        {
            if let Some(host) = extract_host_from_config(&inst.config_redacted) {
                let now = Utc::now();
                let dev = DiscoveredNetworkDevice {
                    id: format!("unifi-network:{host}"),
                    provider_key: "unifi_network".into(),
                    display_name: format!("UniFi Network Console ({host})"),
                    host: host.clone(),
                    port: 443,
                    manufacturer: Some("Ubiquiti".into()),
                    model: Some("UniFi OS Network".into()),
                    protocol: "unifi_os".into(),
                    mdns_type: None,
                    category: "network".into(),
                    setup_flow: "unifi_credentials".into(),
                    setup_hint: "Co-located on the same UniFi OS console as UniFi Protect. Connect to stream live WAN, switch PoE wattage, AP health, and client counts into Sentinel & House Registry.".into(),
                    already_configured: has_unifi_network,
                    paired_in_homekit: None,
                    txt_records: BTreeMap::from([("source".into(), "unifi_protect_host".into())]),
                    first_seen_at: now,
                    last_seen_at: now,
                };
                record_discovered_with_hosts(app, dev, &configured_hosts).await;
            }
        }
    }

    // 3. Re-evaluate already_configured for all cached mDNS devices
    let existing = app.runtime().list_discovered_devices().await;
    for mut dev in existing {
        let configured = is_device_configured(&configured_hosts, &dev);
        if dev.already_configured != configured {
            dev.already_configured = configured;
            app.runtime().upsert_discovered_device(dev).await;
        }
    }
}

async fn record_discovered(app: &AppService, dev: DiscoveredNetworkDevice) {
    let configured_hosts = collect_configured_hosts(app).await;
    record_discovered_with_hosts(app, dev, &configured_hosts).await;
}

async fn record_discovered_with_hosts(
    app: &AppService,
    mut dev: DiscoveredNetworkDevice,
    configured_hosts: &HashSet<(String, String)>,
) {
    dev.already_configured = is_device_configured(configured_hosts, &dev);
    let is_new = app.runtime().upsert_discovered_device(dev.clone()).await;
    if is_new && !dev.already_configured {
        app.events()
            .publish(DomainEvent::new(
                "discovery.device_found",
                "lan-discovery",
                None,
                json!({
                    "id": dev.id,
                    "provider_key": dev.provider_key,
                    "display_name": dev.display_name,
                    "host": dev.host,
                    "port": dev.port,
                    "category": dev.category,
                    "protocol": dev.protocol,
                }),
            ))
            .await;
    }
}

async fn collect_configured_hosts(app: &AppService) -> HashSet<(String, String)> {
    let mut set = HashSet::new();
    let Ok(integrations) = app.store().list_integrations().await else {
        return set;
    };
    for inst in integrations {
        if let Some(host) = extract_host_from_config(&inst.config_redacted) {
            set.insert((inst.provider_key.clone(), host.to_ascii_lowercase()));
        }
        if let Some(arr) = inst
            .config_redacted
            .get("devices")
            .and_then(Value::as_array)
        {
            for item in arr {
                if let Some(host) = item.get("host").and_then(Value::as_str) {
                    set.insert((
                        inst.provider_key.clone(),
                        normalize_host(host).to_ascii_lowercase(),
                    ));
                }
            }
        }
    }
    set
}

fn is_device_configured(
    configured: &HashSet<(String, String)>,
    dev: &DiscoveredNetworkDevice,
) -> bool {
    dev.setup_flow == "info_only"
        || configured.contains(&(dev.provider_key.clone(), dev.host.to_ascii_lowercase()))
}

fn extract_host_from_config(cfg: &Value) -> Option<String> {
    for key in ["host", "bridge_ip", "bridge_host", "base_url", "ip"] {
        if let Some(raw) = cfg.get(key).and_then(Value::as_str) {
            let norm = normalize_host(raw);
            if !norm.is_empty() {
                return Some(norm);
            }
        }
    }
    None
}

fn normalize_host(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    let host_port = trimmed.split('/').next().unwrap_or(trimmed);
    host_port
        .split(':')
        .next()
        .unwrap_or(host_port)
        .trim()
        .to_string()
}

fn pick_best_ip(info: &mdns_sd::ResolvedService) -> Option<String> {
    // Prefer IPv4 addresses, then routable/ULA IPv6 (e.g. Thread fdxx::), then link-local IPv6
    let mut v6_ula_or_global = None;
    let mut v6_link_local = None;
    for addr in info.get_addresses() {
        let ip = addr.to_ip_addr();
        match ip {
            IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() => {
                return Some(v4.to_string());
            }
            IpAddr::V6(v6) if !v6.is_loopback() => {
                let first_seg = v6.segments()[0];
                let is_link_local = (first_seg & 0xffc0) == 0xfe80;
                if !is_link_local && v6_ula_or_global.is_none() {
                    v6_ula_or_global = Some(v6.to_string());
                } else if is_link_local && v6_link_local.is_none() {
                    v6_link_local = Some(v6.to_string());
                }
            }
            _ => {}
        }
    }
    v6_ula_or_global.or(v6_link_local)
}

fn classify_mdns_service(
    service_type: &str,
    info: &mdns_sd::ResolvedService,
) -> Option<DiscoveredNetworkDevice> {
    let host = pick_best_ip(info)?;
    let port = info.get_port();
    let fullname = info.get_fullname().to_string();
    let instance_name = fullname
        .split('.')
        .next()
        .unwrap_or(&fullname)
        .trim()
        .to_string();

    let mut txt = BTreeMap::new();
    for prop in info.get_properties().iter() {
        let key = prop.key().to_string();
        let val = prop.val_str().to_string();
        txt.insert(key, val);
    }

    let lower_name = instance_name.to_ascii_lowercase();
    let md = txt.get("md").cloned().unwrap_or_default();
    let lower_md = md.to_ascii_lowercase();
    let now = Utc::now();

    // Ignore Sentinel's own HomeKit bridge
    if lower_name.contains("sentinel") || lower_md.contains("sentinel") {
        return None;
    }

    match service_type {
        "_hap._tcp.local." => {
            let ci = txt.get("ci").map(String::as_str).unwrap_or("");
            let sf: u32 = txt.get("sf").and_then(|s| s.parse().ok()).unwrap_or(0);
            let unpaired = (sf & 1) == 1;
            let paired_in_homekit = Some(!unpaired);
            let hap_id = txt.get("id").cloned().unwrap_or_else(|| host.clone());

            // Apple Home Hubs (HomePod / Apple TV) — managed exclusively by Apple Home, no HAP PIN
            if lower_md.contains("audioaccessory")
                || lower_md.contains("homepod")
                || lower_name.contains("homepod")
                || lower_md.contains("appletv")
                || ci == "26"
                || ci == "31"
            {
                return Some(DiscoveredNetworkDevice {
                    id: format!("apple-hub:{hap_id}"),
                    provider_key: "apple_home_hub".into(),
                    display_name: if instance_name.is_empty() {
                        format!("Apple Home Hub ({host})")
                    } else {
                        instance_name
                    },
                    host,
                    port,
                    manufacturer: Some("Apple".into()),
                    model: if md.is_empty() {
                        Some("HomePod / Apple TV".into())
                    } else {
                        Some(md)
                    },
                    protocol: "hap_hub".into(),
                    mdns_type: Some(service_type.into()),
                    category: "apple_home_hub".into(),
                    setup_flow: "info_only".into(),
                    setup_hint: "Apple Home Hub — already managed by Apple Home (no 8-digit pairing code; provides remote access for Sentinel's HomeKit Bridge).".into(),
                    already_configured: true,
                    paired_in_homekit: Some(true),
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }

            // Hue Bridge also advertises _hap._tcp — let _hue._tcp own it so we don't duplicate
            if lower_md.starts_with("bsb")
                || lower_name.contains("philips hue")
                || lower_md.contains("philips hue")
            {
                return Some(DiscoveredNetworkDevice {
                    id: format!("hue:{host}"),
                    provider_key: "philips_hue".into(),
                    display_name: if instance_name.is_empty() {
                        format!("Philips Hue Bridge ({host})")
                    } else {
                        instance_name
                    },
                    host,
                    port: 443,
                    manufacturer: Some("Signify / Philips Hue".into()),
                    model: if md.is_empty() {
                        Some("Hue Bridge".into())
                    } else {
                        Some(md)
                    },
                    protocol: "hue_v2".into(),
                    mdns_type: Some(service_type.into()),
                    category: "lighting_bridge".into(),
                    setup_flow: "hue_link_button".into(),
                    setup_hint: "Press the physical round Link button on your Hue Bridge, then click Pair in Sentinel.".into(),
                    already_configured: false,
                    paired_in_homekit,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }

            // Ecobee thermostats (including Ecobee Smart Thermostat Premium) & HomeKit thermostats
            if lower_md.contains("ecobee")
                || lower_name.contains("ecobee")
                || ci == "9"
            {
                let manufacturer = if lower_md.contains("ecobee") || lower_name.contains("ecobee") {
                    Some("ecobee".into())
                } else {
                    Some("HomeKit".into())
                };
                let setup_hint = if unpaired {
                    "Ready for 100% local HomeKit pairing! Tap Set Up and enter the 8-digit HomeKit code shown on your Ecobee screen (no cloud API key needed).".into()
                } else {
                    "Detected on your LAN (currently paired to Apple Home). To give Sentinel native local control, disconnect HomeKit once on the Ecobee (Main Menu → Settings → Reset → Disconnect from HomeKit) so its 8-digit code appears, then pair directly in Sentinel.".into()
                };
                return Some(DiscoveredNetworkDevice {
                    id: format!("hap:{hap_id}"),
                    provider_key: "ecobee".into(),
                    display_name: if instance_name.is_empty() {
                        format!("Ecobee Thermostat ({host})")
                    } else {
                        instance_name
                    },
                    host,
                    port,
                    manufacturer,
                    model: if md.is_empty() {
                        Some("Smart Thermostat".into())
                    } else {
                        Some(md)
                    },
                    protocol: "hap_ip".into(),
                    mdns_type: Some(service_type.into()),
                    category: "thermostat".into(),
                    setup_flow: "hap_pin".into(),
                    setup_hint,
                    already_configured: false,
                    paired_in_homekit,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }

            // HomeKit Smart Outlets / Switches
            if ci == "7" || ci == "8" {
                let setup_hint = if unpaired {
                    "HomeKit outlet/switch ready for local HAP pairing via its 8-digit setup code.".into()
                } else {
                    "HomeKit outlet/switch detected on LAN (currently paired to Apple Home).".into()
                };
                return Some(DiscoveredNetworkDevice {
                    id: format!("hap:{hap_id}"),
                    provider_key: "smart_outlets".into(),
                    display_name: instance_name,
                    host,
                    port,
                    manufacturer: Some("HomeKit".into()),
                    model: if md.is_empty() { None } else { Some(md) },
                    protocol: "hap_ip".into(),
                    mdns_type: Some(service_type.into()),
                    category: "outlet".into(),
                    setup_flow: "hap_pin".into(),
                    setup_hint,
                    already_configured: false,
                    paired_in_homekit,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }

            // Other HomeKit accessories (lights, locks, sensors, bridges)
            let cat_label = match ci {
                "2" => "bridge",
                "5" => "light",
                "6" => "lock",
                "10" => "sensor",
                "17" | "18" => "camera",
                _ => "homekit_device",
            };
            Some(DiscoveredNetworkDevice {
                id: format!("hap:{hap_id}"),
                provider_key: "ecobee".into(), // generic HAP-IP accessories can pair via HAP flow
                display_name: instance_name,
                host,
                port,
                manufacturer: Some("HomeKit Accessory".into()),
                model: if md.is_empty() { None } else { Some(md) },
                protocol: "hap_ip".into(),
                mdns_type: Some(service_type.into()),
                category: cat_label.into(),
                setup_flow: "hap_pin".into(),
                setup_hint: if unpaired {
                    "HomeKit IP accessory ready for local HAP pairing.".into()
                } else {
                    "HomeKit IP accessory detected on your LAN (paired with Apple Home).".into()
                },
                already_configured: false,
                paired_in_homekit,
                txt_records: txt,
                first_seen_at: now,
                last_seen_at: now,
            })
        }
        "_hue._tcp.local." => Some(DiscoveredNetworkDevice {
            id: format!("hue:{host}"),
            provider_key: "philips_hue".into(),
            display_name: if instance_name.is_empty() {
                format!("Philips Hue Bridge ({host})")
            } else {
                instance_name
            },
            host,
            port: 443,
            manufacturer: Some("Signify / Philips Hue".into()),
            model: txt
                .get("modelid")
                .cloned()
                .or_else(|| Some("Hue Bridge".into())),
            protocol: "hue_v2".into(),
            mdns_type: Some(service_type.into()),
            category: "lighting_bridge".into(),
            setup_flow: "hue_link_button".into(),
            setup_hint: "Press the physical round Link button on your Hue Bridge, then tap Pair in Sentinel.".into(),
            already_configured: false,
            paired_in_homekit: None,
            txt_records: txt,
            first_seen_at: now,
            last_seen_at: now,
        }),
        "_home-assistant._tcp.local." => Some(DiscoveredNetworkDevice {
            id: format!("home_assistant:{host}"),
            provider_key: "home_assistant".into(),
            display_name: if instance_name.is_empty() {
                format!("Home Assistant ({host})")
            } else {
                instance_name
            },
            host,
            port: if port == 0 { 8123 } else { port },
            manufacturer: Some("Home Assistant".into()),
            model: txt
                .get("version")
                .map(|v| format!("Core {v}"))
                .or_else(|| Some("Home Assistant".into())),
            protocol: "ha_ws".into(),
            mdns_type: Some(service_type.into()),
            category: "bridge".into(),
            setup_flow: "token".into(),
            setup_hint: "Home Assistant detected on LAN — paste a Long-Lived Access Token to bridge Blueair, Frigidaire, Dyson, and 3,000+ other integrations.".into(),
            already_configured: false,
            paired_in_homekit: None,
            txt_records: txt,
            first_seen_at: now,
            last_seen_at: now,
        }),
        "_shelly._tcp.local." => Some(DiscoveredNetworkDevice {
            id: format!("shelly:{host}"),
            provider_key: "smart_outlets".into(),
            display_name: if instance_name.is_empty() {
                format!("Shelly Outlet ({host})")
            } else {
                instance_name
            },
            host,
            port: if port == 0 { 80 } else { port },
            manufacturer: Some("Shelly".into()),
            model: txt.get("app").cloned().or_else(|| txt.get("gen").cloned()),
            protocol: "shelly_rpc".into(),
            mdns_type: Some(service_type.into()),
            category: "outlet".into(),
            setup_flow: "local_outlet".into(),
            setup_hint: "Shelly local RPC plug/relay detected — 1-click setup with real-time wattage monitoring.".into(),
            already_configured: false,
            paired_in_homekit: None,
            txt_records: txt,
            first_seen_at: now,
            last_seen_at: now,
        }),
        "_http._tcp.local." => {
            if lower_name.starts_with("shelly") {
                return Some(DiscoveredNetworkDevice {
                    id: format!("shelly:{host}"),
                    provider_key: "smart_outlets".into(),
                    display_name: instance_name,
                    host,
                    port: if port == 0 { 80 } else { port },
                    manufacturer: Some("Shelly".into()),
                    model: txt.get("app").cloned(),
                    protocol: "shelly_rpc".into(),
                    mdns_type: Some(service_type.into()),
                    category: "outlet".into(),
                    setup_flow: "local_outlet".into(),
                    setup_hint: "Shelly smart plug/relay detected on LAN.".into(),
                    already_configured: false,
                    paired_in_homekit: None,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
            if lower_name.contains("unifi")
                || lower_name.contains("udm")
                || lower_name.contains("ucg")
                || lower_name.contains("unvr")
            {
                return Some(DiscoveredNetworkDevice {
                    id: format!("unifi-network:{host}"),
                    provider_key: "unifi_network".into(),
                    display_name: format!("UniFi OS ({instance_name})"),
                    host,
                    port: 443,
                    manufacturer: Some("Ubiquiti".into()),
                    model: Some("UniFi OS Console".into()),
                    protocol: "unifi_os".into(),
                    mdns_type: Some(service_type.into()),
                    category: "network".into(),
                    setup_flow: "unifi_credentials".into(),
                    setup_hint: "UniFi OS console discovered on LAN. Connect for live WAN, PoE switch, AP, and client telemetry.".into(),
                    already_configured: false,
                    paired_in_homekit: None,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
            if lower_name.contains("philips-hue") || lower_name.contains("hue bridge") {
                return Some(DiscoveredNetworkDevice {
                    id: format!("hue:{host}"),
                    provider_key: "philips_hue".into(),
                    display_name: instance_name,
                    host,
                    port: 443,
                    manufacturer: Some("Signify / Philips Hue".into()),
                    model: Some("Hue Bridge".into()),
                    protocol: "hue_v2".into(),
                    mdns_type: Some(service_type.into()),
                    category: "lighting_bridge".into(),
                    setup_flow: "hue_link_button".into(),
                    setup_hint: "Press the Link button on your Hue Bridge, then tap Pair.".into(),
                    already_configured: false,
                    paired_in_homekit: None,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
            None
        }
        "_meshcop._udp.local." => {
            let vendor = txt
                .get("vn")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let model_name = txt
                .get("mn")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let thread_net = txt
                .get("nn")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let thread_ver = txt
                .get("tv")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let model_display = match (model_name, thread_ver) {
                (Some(m), Some(tv)) => Some(format!("{m} · Thread {tv}")),
                (Some(m), None) => Some(m),
                (None, Some(tv)) => Some(format!("Thread Border Router ({tv})")),
                (None, None) => Some("Thread Border Router".into()),
            };
            let hint = match thread_net {
                Some(ref nn) => format!(
                    "Active Thread Border Router bridging mesh \"{nn}\" onto your IPv6 LAN (discovered by UniFi Network 11, Apple Home, and Home Assistant)."
                ),
                None => "Active Thread Border Router bridging Thread/Matter mesh devices onto your IPv6 LAN.".into(),
            };
            let br_key = txt
                .get("id")
                .or_else(|| txt.get("xp"))
                .cloned()
                .unwrap_or_else(|| host.clone());
            Some(DiscoveredNetworkDevice {
                id: format!("thread-br:{br_key}:{instance_name}"),
                provider_key: "thread_border_router".into(),
                display_name: if instance_name.is_empty() {
                    format!("Thread Border Router ({host})")
                } else {
                    instance_name
                },
                host,
                port,
                manufacturer: vendor.or_else(|| Some("Thread".into())),
                model: model_display,
                protocol: "thread_meshcop".into(),
                mdns_type: Some(service_type.into()),
                category: "thread_border_router".into(),
                setup_flow: "info_only".into(),
                setup_hint: hint,
                already_configured: true,
                paired_in_homekit: None,
                txt_records: txt,
                first_seen_at: now,
                last_seen_at: now,
            })
        }
        "_matter._tcp.local." | "_matterc._udp.local." => {
            let commissioned = service_type == "_matter._tcp.local.";
            let dn = txt
                .get("DN")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let display = dn.unwrap_or_else(|| {
                if instance_name.is_empty() {
                    format!("Matter Device ({host})")
                } else {
                    format!("Matter {instance_name}")
                }
            });
            let setup_hint = if commissioned {
                "Commissioned Matter node active on your LAN. Share a multi-admin pairing code into UniFi Network 11 for mesh/battery monitoring, and control via Home Assistant or Apple Home.".into()
            } else {
                "Matter device ready for commissioning. Pair via Apple Home or Home Assistant, then share a Matter multi-admin code with UniFi Network 11 for topology & link health telemetry.".into()
            };
            Some(DiscoveredNetworkDevice {
                id: format!("matter:{instance_name}:{host}"),
                provider_key: "matter".into(),
                display_name: display,
                host,
                port,
                manufacturer: Some("Matter".into()),
                model: txt
                    .get("DT")
                    .or_else(|| txt.get("VP"))
                    .cloned(),
                protocol: if commissioned {
                    "matter".into()
                } else {
                    "matter_commissioning".into()
                },
                mdns_type: Some(service_type.into()),
                category: "matter_device".into(),
                setup_flow: "info_only".into(),
                setup_hint,
                already_configured: commissioned,
                paired_in_homekit: None,
                txt_records: txt,
                first_seen_at: now,
                last_seen_at: now,
            })
        }
        _ => None,
    }
}

/// TP-Link Kasa local autokey XOR cipher (no 4-byte TCP length header for UDP).
fn kasa_xor_encrypt(plain: &[u8]) -> Vec<u8> {
    let mut key: u8 = 171;
    let mut out = Vec::with_capacity(plain.len());
    for &b in plain {
        let enc = key ^ b;
        key = enc;
        out.push(enc);
    }
    out
}

fn kasa_xor_decrypt(cipher: &[u8]) -> Vec<u8> {
    let mut key: u8 = 171;
    let mut out = Vec::with_capacity(cipher.len());
    for &b in cipher {
        let dec = key ^ b;
        key = b;
        out.push(dec);
    }
    out
}

/// Broadcasts a single TP-Link Kasa local UDP discovery probe on port 9999 and collects responses.
async fn scan_kasa_udp(wait: Duration) -> Vec<DiscoveredNetworkDevice> {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else {
        return Vec::new();
    };
    if sock.set_broadcast(true).is_err() {
        return Vec::new();
    }
    let query = kasa_xor_encrypt(br#"{"system":{"get_sysinfo":{}}}"#);
    if sock.send_to(&query, "255.255.255.255:9999").await.is_err() {
        return Vec::new();
    }

    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let deadline = tokio::time::Instant::now() + wait;
    let mut buf = vec![0u8; 4096];

    loop {
        let now_inst = tokio::time::Instant::now();
        if now_inst >= deadline {
            break;
        }
        let rem = deadline - now_inst;
        match tokio::time::timeout(rem, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, addr))) if n > 2 => {
                let host = addr.ip().to_string();
                if !seen.insert(host.clone()) {
                    continue;
                }
                let plain = kasa_xor_decrypt(&buf[..n]);
                let Ok(val) = serde_json::from_slice::<Value>(&plain) else {
                    continue;
                };
                let Some(info) = val.pointer("/system/get_sysinfo") else {
                    continue;
                };
                let alias = info
                    .get("alias")
                    .and_then(Value::as_str)
                    .unwrap_or("Kasa Smart Plug")
                    .to_string();
                let model = info
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let mac = info
                    .get("mac")
                    .and_then(Value::as_str)
                    .unwrap_or(&host)
                    .to_string();
                let has_emeter = info
                    .get("feature")
                    .and_then(Value::as_str)
                    .is_some_and(|f| f.contains("ENE"));
                let mut txt = BTreeMap::new();
                txt.insert("mac".into(), mac.clone());
                txt.insert("has_emeter".into(), has_emeter.to_string());
                let now = Utc::now();
                found.push(DiscoveredNetworkDevice {
                    id: format!("kasa:{mac}"),
                    provider_key: "smart_outlets".into(),
                    display_name: alias,
                    host,
                    port: 9999,
                    manufacturer: Some("TP-Link Kasa".into()),
                    model,
                    protocol: "kasa_local".into(),
                    mdns_type: None,
                    category: "outlet".into(),
                    setup_flow: "local_outlet".into(),
                    setup_hint: if has_emeter {
                        "TP-Link Kasa smart plug with real-time energy monitoring detected — 1-click local setup.".into()
                    } else {
                        "TP-Link Kasa smart plug detected — 1-click 100% local setup.".into()
                    },
                    already_configured: false,
                    paired_in_homekit: None,
                    txt_records: txt,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
            _ => break,
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kasa_xor_roundtrip() {
        let payload = br#"{"system":{"get_sysinfo":{}}}"#;
        let enc = kasa_xor_encrypt(payload);
        assert_ne!(enc.as_slice(), payload);
        let dec = kasa_xor_decrypt(&enc);
        assert_eq!(dec.as_slice(), payload);
    }
}
