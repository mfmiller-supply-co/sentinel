use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, AppleHomeMode, CommandRequest, CorrelationId, DiscoveredNetworkDevice,
    DomainError, DomainResult, IntegrationInstance, IntegrationInstanceId, PermissionScope,
    ResourceId,
};

use super::{AppService, map_storage, require_scope};

impl AppService {
    pub async fn list_discovered_devices(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<DiscoveredNetworkDevice>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.runtime.list_discovered_devices().await)
    }

    pub async fn trigger_discovery_scan(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<DiscoveredNetworkDevice>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.runtime.trigger_discovery_scan();
        // Give active LAN probes (Kasa UDP + mDNS refresh) a short window to report back
        tokio::time::sleep(Duration::from_millis(1400)).await;
        Ok(self.runtime.list_discovered_devices().await)
    }

    /// Executes 1-step local HomeKit HAP-IP Pair-Setup (e.g. Ecobee Smart Thermostat Premium)
    /// and immediately persists the encrypted integration and syncs its accessories.
    pub async fn pair_hap_integration(
        &self,
        actor: &ActorContext,
        host: String,
        port: u16,
        setup_code: String,
        name: Option<String>,
        provider_key: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_host = host.trim().to_string();
        if clean_host.is_empty() || port == 0 {
            return Err(DomainError::Validation(
                "host and port are required for local HAP pairing".into(),
            ));
        }
        let creds = sentinel_homekit::pair_setup(&clean_host, port, &setup_code)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        let prov = provider_key
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "ecobee".into());
        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Ecobee Thermostat ({clean_host})"));
        let config =
            serde_json::to_value(&creds).map_err(|e| DomainError::Internal(e.to_string()))?;

        let inst = self
            .create_integration(actor, prov, display_name, true, config)
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }

    /// Executes 1-tap Philips Hue Bridge Link-Button pairing and immediately creates & syncs the integration.
    pub async fn pair_hue_integration(
        &self,
        actor: &ActorContext,
        host: String,
        name: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let paired = sentinel_integrations::pair_hue_bridge(&host)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Philips Hue Bridge ({})", paired.host));
        let config = json!({
            "host": paired.host,
            "api_key": paired.api_key,
        });

        let inst = self
            .create_integration(actor, "philips_hue".into(), display_name, true, config)
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }

    /// Scans canonical LAN clients (`RuntimeHub::list_lan_clients`) for any LIFX clients
    /// (`D0:73:D5:*` OUI or LIFX hostname/vendor) plus any IoT VLAN `/24` subnets so LIFX
    /// discovery works seamlessly across VLANs where UDP broadcast does not cross.
    async fn collect_unifi_lifx_hints(&self) -> (Vec<String>, Vec<String>) {
        let mut extra_ips: Vec<String> = Vec::new();
        let mut iot_subnets: Vec<String> = Vec::new();
        for cl in self.runtime.list_lan_clients() {
            let ip = cl.ip.as_deref().unwrap_or("").trim();
            if ip.is_empty() {
                continue;
            }
            let mac = cl.mac.to_ascii_lowercase();
            let host = cl.hostname.as_deref().unwrap_or("").to_ascii_lowercase();
            let vendor = cl.vendor.as_deref().unwrap_or("").to_ascii_lowercase();
            let ssid = cl.ssid.as_deref().unwrap_or("").to_ascii_lowercase();
            let vlan_name = cl.vlan_name.as_deref().unwrap_or("").to_ascii_lowercase();
            if (mac.starts_with("d0:73:d5")
                || host.contains("lifx")
                || vendor.contains("lifx")
                || vendor.contains("lifi"))
                && !extra_ips.iter().any(|x| x == ip)
            {
                extra_ips.push(ip.to_string());
            }
            if (ssid.contains("iot") || vlan_name.contains("iot"))
                && let Ok(v4) = ip.parse::<std::net::Ipv4Addr>()
            {
                let o = v4.octets();
                let cidr = format!("{}.{}.{}.0/24", o[0], o[1], o[2]);
                if !iot_subnets.iter().any(|s| s == &cidr) {
                    iot_subnets.push(cidr);
                }
            }
        }
        (extra_ips, iot_subnets)
    }

    pub async fn discover_lifx_bulbs(
        &self,
        actor: &ActorContext,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
    ) -> DomainResult<Vec<sentinel_integrations::DiscoveredLifxBulb>> {
        require_scope(actor, PermissionScope::Observe)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;

        let mut merged_ips = target_ips;
        for ip in unifi_ips {
            if !merged_ips.iter().any(|x| x == &ip) {
                merged_ips.push(ip);
            }
        }
        let mut merged_subnets = scan_subnets;
        for sub in unifi_iot_subnets {
            if !merged_subnets.iter().any(|s| s == &sub) {
                merged_subnets.push(sub);
            }
        }

        // Also include any already-saved LIFX integration IPs/subnets
        if let Ok(list) = self.store.list_integrations().await
            && let Some(existing) = list.into_iter().find(|i| i.provider_key == "lifx")
            && let Ok((_, raw_cfg)) = self
                .store
                .get_integration_decrypted_config(existing.id)
                .await
            && let Ok(saved) = serde_json::from_value::<sentinel_integrations::LifxConfig>(raw_cfg)
        {
            for ip in saved.target_ips {
                if !merged_ips.iter().any(|x| x == &ip) {
                    merged_ips.push(ip);
                }
            }
            for sub in saved.scan_subnets {
                if !merged_subnets.iter().any(|s| s == &sub) {
                    merged_subnets.push(sub);
                }
            }
        }

        let cfg = sentinel_integrations::LifxConfig {
            broadcast_addrs: vec!["255.255.255.255".into()],
            target_ips: merged_ips,
            scan_subnets: merged_subnets,
            ..Default::default()
        };
        sentinel_integrations::discover_lifx_bulbs(&cfg, &[], 1500)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn connect_lifx_integration(
        &self,
        actor: &ActorContext,
        name: Option<String>,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
        bulb_matter_codes: BTreeMap<String, String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        let existing = self
            .store
            .list_integrations()
            .await
            .map_err(map_storage)?
            .into_iter()
            .find(|i| i.provider_key == "lifx");

        let mut cfg = if let Some(ref ex) = existing
            && let Ok((_, raw)) = self.store.get_integration_decrypted_config(ex.id).await
        {
            serde_json::from_value::<sentinel_integrations::LifxConfig>(raw).unwrap_or_default()
        } else {
            sentinel_integrations::LifxConfig::default()
        };

        for ip in target_ips.into_iter().chain(unifi_ips) {
            let clean = ip.trim().to_string();
            if !clean.is_empty() && !cfg.target_ips.iter().any(|x| x == &clean) {
                cfg.target_ips.push(clean);
            }
        }
        for sub in scan_subnets.into_iter().chain(unifi_iot_subnets) {
            let clean = sub.trim().to_string();
            if !clean.is_empty() && !cfg.scan_subnets.iter().any(|x| x == &clean) {
                cfg.scan_subnets.push(clean);
            }
        }
        for (serial, code) in bulb_matter_codes {
            if !serial.trim().is_empty() && !code.trim().is_empty() {
                cfg.bulb_matter_codes
                    .insert(serial.trim().to_ascii_lowercase(), code.trim().to_string());
            }
        }

        let live_clients = self.runtime.list_lan_clients();
        self.registry.broadcast_lan_clients(&live_clients);

        let cfg_val =
            serde_json::to_value(&cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        let inst = if let Some(ex) = existing {
            let updated = self
                .store
                .update_integration_config(ex.id, cfg_val)
                .await
                .map_err(map_storage)?;
            let _ = self.sync_integration_instance(updated.id).await;
            self.runtime.request_integration_restart(updated.id);
            updated
        } else {
            let display_name = name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "LIFX Wi-Fi Lights".into());
            let created = self
                .create_integration(actor, "lifx".into(), display_name, true, cfg_val)
                .await?;
            let _ = self.sync_integration_instance(created.id).await;
            created
        };
        Ok(inst)
    }

    async fn collect_unifi_govee_hints(&self) -> (Vec<String>, Vec<String>) {
        let mut extra_ips: Vec<String> = Vec::new();
        let mut iot_subnets: Vec<String> = Vec::new();
        for cl in self.runtime.list_lan_clients() {
            let ip = cl.ip.as_deref().unwrap_or("").trim();
            if ip.is_empty() {
                continue;
            }
            if sentinel_integrations::is_likely_govee_lan_client(&cl)
                && !extra_ips.iter().any(|x| x == ip)
            {
                extra_ips.push(ip.to_string());
            }
            let ssid = cl.ssid.as_deref().unwrap_or("").to_ascii_lowercase();
            let vlan_name = cl.vlan_name.as_deref().unwrap_or("").to_ascii_lowercase();
            if (ssid.contains("iot") || vlan_name.contains("iot"))
                && let Ok(v4) = ip.parse::<std::net::Ipv4Addr>()
            {
                let o = v4.octets();
                let cidr = format!("{}.{}.{}.0/24", o[0], o[1], o[2]);
                if !iot_subnets.iter().any(|s| s == &cidr) {
                    iot_subnets.push(cidr);
                }
            }
        }
        (extra_ips, iot_subnets)
    }

    pub async fn discover_govee_lights(
        &self,
        actor: &ActorContext,
        api_key: Option<String>,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
    ) -> DomainResult<Vec<sentinel_integrations::DiscoveredGoveeLight>> {
        require_scope(actor, PermissionScope::Observe)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_govee_hints().await;
        let mut merged_ips = target_ips;
        for ip in unifi_ips {
            if !merged_ips.iter().any(|x| x == &ip) {
                merged_ips.push(ip);
            }
        }
        let mut merged_subnets = scan_subnets;
        for sub in unifi_iot_subnets {
            if !merged_subnets.iter().any(|s| s == &sub) {
                merged_subnets.push(sub);
            }
        }
        let mut resolved_key = api_key.filter(|s| !s.trim().is_empty());

        if let Ok(list) = self.store.list_integrations().await
            && let Some(existing) = list.into_iter().find(|i| i.provider_key == "govee")
            && let Ok((_, raw_cfg)) = self
                .store
                .get_integration_decrypted_config(existing.id)
                .await
            && let Ok(saved) = serde_json::from_value::<sentinel_integrations::GoveeConfig>(raw_cfg)
        {
            if resolved_key.is_none() {
                resolved_key = saved.api_key;
            }
            for ip in saved.target_ips {
                if !merged_ips.iter().any(|x| x == &ip) {
                    merged_ips.push(ip);
                }
            }
            for sub in saved.scan_subnets {
                if !merged_subnets.iter().any(|s| s == &sub) {
                    merged_subnets.push(sub);
                }
            }
        }

        let cfg = sentinel_integrations::GoveeConfig {
            api_key: resolved_key,
            target_ips: merged_ips,
            scan_subnets: merged_subnets,
            ..Default::default()
        };
        let hints = self.runtime.list_lan_clients();
        Ok(sentinel_integrations::discover_govee_lights(&cfg, &hints).await)
    }

    pub async fn connect_govee_integration(
        &self,
        actor: &ActorContext,
        name: Option<String>,
        api_key: Option<String>,
        target_ips: Vec<String>,
        scan_subnets: Vec<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let (unifi_ips, unifi_iot_subnets) = self.collect_unifi_govee_hints().await;
        let existing = self
            .store
            .list_integrations()
            .await
            .map_err(map_storage)?
            .into_iter()
            .find(|i| i.provider_key == "govee");

        let mut cfg = if let Some(ref ex) = existing
            && let Ok((_, raw)) = self.store.get_integration_decrypted_config(ex.id).await
        {
            serde_json::from_value::<sentinel_integrations::GoveeConfig>(raw).unwrap_or_default()
        } else {
            sentinel_integrations::GoveeConfig::default()
        };

        if let Some(key) = api_key {
            let trimmed = key.trim().to_string();
            if !trimmed.is_empty() {
                cfg.api_key = Some(trimmed);
            }
        }
        for ip in target_ips.into_iter().chain(unifi_ips) {
            let clean = ip.trim().to_string();
            if !clean.is_empty() && !cfg.target_ips.iter().any(|x| x == &clean) {
                cfg.target_ips.push(clean);
            }
        }
        for sub in scan_subnets.into_iter().chain(unifi_iot_subnets) {
            let clean = sub.trim().to_string();
            if !clean.is_empty() && !cfg.scan_subnets.iter().any(|s| s == &clean) {
                cfg.scan_subnets.push(clean);
            }
        }

        let live_clients = self.runtime.list_lan_clients();
        self.registry.broadcast_lan_clients(&live_clients);

        let cfg_val =
            serde_json::to_value(&cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        let inst = if let Some(ex) = existing {
            let updated = self
                .store
                .update_integration_config(ex.id, cfg_val)
                .await
                .map_err(map_storage)?;
            let _ = self.sync_integration_instance(updated.id).await;
            self.runtime.request_integration_restart(updated.id);
            updated
        } else {
            let display_name = name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Govee Lights".into());
            let created = self
                .create_integration(actor, "govee".into(), display_name, true, cfg_val)
                .await?;
            let _ = self.sync_integration_instance(created.id).await;
            created
        };
        Ok(inst)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn configure_lifx_bulb(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        ip: Option<String>,
        name: Option<String>,
        room_name: Option<String>,
        matter_code: Option<String>,
        identify: bool,
        clear_room: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;

        // Resolve serial + ip either from an existing resource or direct parameters
        let mut resolved_serial = serial
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let mut resolved_ip = ip.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            if resolved_serial.is_none() {
                resolved_serial = res
                    .external_id
                    .strip_prefix("light:")
                    .map(str::to_string)
                    .or_else(|| {
                        res.metadata
                            .get("serial")
                            .or_else(|| res.metadata.get("lifx_serial"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
            }
            if resolved_ip.is_none() {
                // Prefer live LAN client IP from gateway (e.g. right after moving to IoT VLAN)
                let live_lan_ip = resolved_serial.as_deref().and_then(|s| {
                    let norm_s: String = s
                        .chars()
                        .filter(char::is_ascii_hexdigit)
                        .map(|c| c.to_ascii_lowercase())
                        .collect();
                    if norm_s.len() != 12 {
                        return None;
                    }
                    self.runtime.list_lan_clients().into_iter().find_map(|c| {
                        let norm_mac: String = c
                            .mac
                            .chars()
                            .filter(char::is_ascii_hexdigit)
                            .map(|ch| ch.to_ascii_lowercase())
                            .collect();
                        if norm_mac == norm_s {
                            c.ip.as_deref()
                                .map(str::trim)
                                .filter(|ip| !ip.is_empty())
                                .map(str::to_string)
                        } else {
                            None
                        }
                    })
                });
                resolved_ip = live_lan_ip.or_else(|| {
                    res.state
                        .get("ip")
                        .and_then(Value::as_str)
                        .or_else(|| res.metadata.get("ip").and_then(Value::as_str))
                        .or_else(|| res.metadata.get("lifx_ip").and_then(Value::as_str))
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            }
        }

        let bulb_serial = resolved_serial.ok_or_else(|| {
            DomainError::Validation("LIFX bulb serial or resource_id is required".into())
        })?;
        let external_id = format!("light:{bulb_serial}");

        // Reuse existing LIFX integration WITHOUT triggering an extra concurrent restart/sync storm
        // right before SetLabel/SetGroup (which previously caused UDP packet collisions!).
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let existing_lifx = integrations.into_iter().find(|i| i.provider_key == "lifx");
        let mut added_new_target_ip = false;

        let inst = if let Some(ex) = existing_lifx {
            let (_, cur_cfg) = self
                .store
                .get_integration_decrypted_config(ex.id)
                .await
                .map_err(map_storage)?;
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            let mut cfg_changed = false;
            if let Some(ref ip_str) = resolved_ip
                && !lifx_cfg.target_ips.iter().any(|x| x == ip_str)
            {
                lifx_cfg.target_ips.push(ip_str.clone());
                cfg_changed = true;
                added_new_target_ip = true;
            }
            if let Some(ref mc) = matter_code
                && !mc.trim().is_empty()
                && lifx_cfg
                    .bulb_matter_codes
                    .get(&bulb_serial)
                    .map(String::as_str)
                    != Some(mc.trim())
            {
                lifx_cfg
                    .bulb_matter_codes
                    .insert(bulb_serial.clone(), mc.trim().to_string());
                cfg_changed = true;
            }
            if cfg_changed {
                let cfg_val = serde_json::to_value(&lifx_cfg)
                    .map_err(|e| DomainError::Internal(e.to_string()))?;
                self.store
                    .update_integration_config(ex.id, cfg_val)
                    .await
                    .map_err(map_storage)?
            } else {
                ex
            }
        } else {
            let mut matter_map = BTreeMap::new();
            if let Some(ref mc) = matter_code
                && !mc.trim().is_empty()
            {
                matter_map.insert(bulb_serial.clone(), mc.trim().to_string());
            }
            let target_ips: Vec<String> = resolved_ip.clone().into_iter().collect();
            self.connect_lifx_integration(actor, None, target_ips, vec![], matter_map)
                .await?
        };

        // Ensure the target resource exists so all lighting commands flow through the canonical Command Bus
        let target_rid = if let Some(rid) = resource_id {
            rid
        } else if let Ok(Some(res)) = self
            .store
            .find_resource_by_external_id(inst.id, external_id.clone())
            .await
        {
            res.id
        } else {
            let synced_init = self.sync_integration_instance(inst.id).await?;
            synced_init
                .into_iter()
                .find(|r| r.external_id == external_id)
                .map(|r| r.id)
                .ok_or_else(|| {
                    DomainError::NotFound(format!("LIFX bulb '{external_id}' not found"))
                })?
        };

        if identify {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(target_rid),
                    command_name: "light.identify".into(),
                    input: json!({}),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            return Ok(json!({
                "ok": true,
                "identified": true,
                "integration_id": inst.id,
                "serial": bulb_serial,
            }));
        }

        // Apply on-bulb label and/or room via the canonical Command Bus
        let mut wrote_bulb_nvram = false;
        let clean_name = name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let clean_room = room_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if let Some(ref next_name) = clean_name {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(target_rid),
                    command_name: "light.set_label".into(),
                    input: json!({ "name": next_name }),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            wrote_bulb_nvram = true;
        }
        if clear_room {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(target_rid),
                    command_name: "light.set_room".into(),
                    input: json!({ "room_name": "", "clear_room": true }),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            // Persist user-owned flag so even Matter 4.x firmware that ignores empty group labels
            // stays cleanly in "No Room" across future syncs until reassigned.
            let _ = self
                .store
                .set_resource_metadata_key(
                    target_rid,
                    "sentinel_room_cleared".into(),
                    Some(json!(true)),
                )
                .await;
            let _ = self
                .store
                .set_resource_metadata_key(target_rid, "sentinel_room_name".into(), None)
                .await;
            wrote_bulb_nvram = true;
        } else if let Some(ref next_room) = clean_room {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(target_rid),
                    command_name: "light.set_room".into(),
                    input: json!({ "room_name": next_room }),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            let _ = self
                .store
                .set_resource_metadata_key(target_rid, "sentinel_room_cleared".into(), None)
                .await;
            let _ = self
                .store
                .set_resource_metadata_key(
                    target_rid,
                    "sentinel_room_name".into(),
                    Some(json!(next_room)),
                )
                .await;
            wrote_bulb_nvram = true;
        }

        // Give bulb flash NVRAM a brief beat to settle after ACK before reading back full state
        if wrote_bulb_nvram {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }

        // Resync LIFX cleanly so renamed bulb, updated LightGroup rooms, and auto Apple HomeKit publishing apply live!
        let synced = self.sync_integration_instance(inst.id).await?;
        if added_new_target_ip {
            self.runtime.request_integration_restart(inst.id);
        }
        let homekit_published = synced
            .iter()
            .find(|r| r.external_id == external_id)
            .is_some_and(|r| r.apple_home_mode == AppleHomeMode::BridgedBySentinel);
        Ok(json!({
            "integration_id": inst.id,
            "serial": bulb_serial,
            "name": clean_name,
            "room_name": clean_room,
            "synced_resources": synced.len(),
            "homekit_published": homekit_published,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn migrate_lifx_bulb_wifi(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        bulb_ip: Option<String>,
        ssid: String,
        password: Option<String>,
        security: u8,
        target_subnet: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;

        let clean_ssid = ssid.trim().to_string();
        if clean_ssid.is_empty() {
            return Err(DomainError::Validation("Wi-Fi SSID is required".into()));
        }

        // Resolve serial + current IP from resource_id if provided
        let mut resolved_serial = serial
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let mut resolved_ip = bulb_ip
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            if resolved_serial.is_none() {
                resolved_serial = res
                    .metadata
                    .get("serial")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .or_else(|| res.external_id.strip_prefix("light:").map(str::to_string));
            }
            if resolved_ip.is_none() {
                resolved_ip = res
                    .state
                    .get("ip")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
        }

        // If password was omitted, try auto-resolving the Wi-Fi passphrase from UniFi Network server-side
        let mut resolved_password = password.unwrap_or_default();
        let mut resolved_security = security;
        if resolved_password.is_empty()
            && let Ok(integrations) = self.store.list_integrations().await
            && let Some(unifi_inst) = integrations
                .into_iter()
                .find(|i| i.provider_key == "unifi_network" && i.enabled)
            && let Ok((_, unifi_cfg)) = self
                .store
                .get_integration_decrypted_config(unifi_inst.id)
                .await
            && let Some(unifi_provider) = self.registry.get("unifi_network")
            && let Ok(cmd_res) = unifi_provider
                .execute_command(
                    unifi_inst.id,
                    &unifi_cfg,
                    "gateway",
                    "network.get_guest_wifi",
                    &json!({}),
                )
                .await
            && let Some(wlans) = cmd_res.output.get("wlans").and_then(Value::as_array)
            && let Some(matched) = wlans.iter().find(|w| {
                w.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.eq_ignore_ascii_case(&clean_ssid))
            })
        {
            if let Some(pass) = matched.get("passphrase").and_then(Value::as_str) {
                resolved_password = pass.to_string();
            }
            if resolved_security == 0 {
                let sec = matched
                    .get("security")
                    .and_then(Value::as_str)
                    .unwrap_or("wpapsk");
                resolved_security =
                    if sec.eq_ignore_ascii_case("open") || resolved_password.is_empty() {
                        1
                    } else {
                        5
                    };
            }
        }

        // Persist target IoT subnet (and any UniFi-detected IoT subnets) AND saved Wi-Fi password
        // into the encrypted LIFX config so the user never has to re-enter it.
        let mut extra_subnets: Vec<String> = Vec::new();
        if let Some(sub) = target_subnet
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            extra_subnets.push(sub);
        }
        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !extra_subnets.iter().any(|x| x == &s) {
                extra_subnets.push(s);
            }
        }
        if !extra_subnets.is_empty() {
            let _ = self
                .connect_lifx_integration(
                    actor,
                    None,
                    vec![],
                    extra_subnets.clone(),
                    BTreeMap::new(),
                )
                .await;
        }
        if !resolved_password.is_empty() {
            let _ = self
                .save_lifx_wifi_profile(
                    actor,
                    clean_ssid.clone(),
                    Some(resolved_password.clone()),
                    extra_subnets.first().cloned(),
                )
                .await;
        }

        let mut out = sentinel_integrations::migrate_lifx_bulb_wifi(
            resolved_serial.as_deref(),
            resolved_ip.as_deref(),
            &clean_ssid,
            &resolved_password,
            resolved_security,
        )
        .await
        .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        if let Some(obj) = out.as_object_mut() {
            obj.insert("saved_subnets".into(), json!(extra_subnets));
            obj.insert(
                "used_unifi_passphrase".into(),
                json!(!resolved_password.is_empty()),
            );
        }
        Ok(out)
    }

    /// Returns saved (encrypted) LIFX Wi-Fi onboarding credentials merged with UniFi WLAN
    /// passphrases so admins never have to re-type their IoT Wi-Fi password and can edit it anytime.
    pub async fn get_lifx_wifi_profile(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;

        let mut passwords_by_ssid: BTreeMap<String, String> = BTreeMap::new();
        let mut unifi_default_ssid: Option<String> = None;

        // 1. Auto-populate from UniFi Network WLANs (server-side, Admin-only)
        if let Some(unifi_inst) = integrations
            .iter()
            .find(|i| i.provider_key == "unifi_network" && i.enabled)
            && let Ok((_, unifi_cfg)) = self
                .store
                .get_integration_decrypted_config(unifi_inst.id)
                .await
            && let Some(unifi_provider) = self.registry.get("unifi_network")
            && let Ok(cmd_res) = unifi_provider
                .execute_command(
                    unifi_inst.id,
                    &unifi_cfg,
                    "gateway",
                    "network.get_guest_wifi",
                    &json!({}),
                )
                .await
            && let Some(wlans) = cmd_res.output.get("wlans").and_then(Value::as_array)
        {
            for w in wlans {
                if w.get("enabled").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                let Some(name) = w
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if let Some(pass) = w.get("passphrase").and_then(Value::as_str)
                    && !pass.is_empty()
                {
                    passwords_by_ssid.insert(name.to_string(), pass.to_string());
                }
                let lower = name.to_ascii_lowercase();
                if unifi_default_ssid.is_none()
                    && (lower.contains("iot") || lower.contains("smart") || lower.contains("vlan"))
                {
                    unifi_default_ssid = Some(name.to_string());
                }
            }
        }

        // 2. Overlay any user-saved passwords from the encrypted LIFX integration config
        let mut saved_ssids: Vec<String> = Vec::new();
        let mut default_ssid: Option<String> = None;
        let mut scan_subnets: Vec<String> = Vec::new();
        if let Some(lifx_inst) = integrations.iter().find(|i| i.provider_key == "lifx")
            && let Ok((_, lifx_raw)) = self
                .store
                .get_integration_decrypted_config(lifx_inst.id)
                .await
        {
            let lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(lifx_raw).unwrap_or_default();
            default_ssid = lifx_cfg.default_wifi_ssid.filter(|s| !s.trim().is_empty());
            scan_subnets = lifx_cfg.scan_subnets;
            for (k, v) in lifx_cfg.saved_wifi_passwords {
                if !v.is_empty() {
                    saved_ssids.push(k.clone());
                    passwords_by_ssid.insert(k, v);
                }
            }
        }

        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !scan_subnets.iter().any(|x| x == &s) {
                scan_subnets.push(s);
            }
        }

        Ok(json!({
            "default_ssid": default_ssid.or(unifi_default_ssid).unwrap_or_default(),
            "passwords_by_ssid": passwords_by_ssid,
            "saved_ssids": saved_ssids,
            "scan_subnets": scan_subnets,
        }))
    }

    /// Saves or updates a Wi-Fi SSID + password (encrypted at rest in the LIFX integration config)
    /// and optional IoT scan subnet so admins never have to re-type credentials and can update
    /// them anytime if their Wi-Fi password changes.
    pub async fn save_lifx_wifi_profile(
        &self,
        actor: &ActorContext,
        ssid: String,
        password: Option<String>,
        target_subnet: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_ssid = ssid.trim().to_string();
        if clean_ssid.is_empty() {
            return Err(DomainError::Validation("Wi-Fi SSID is required".into()));
        }

        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let existing_lifx = integrations.into_iter().find(|i| i.provider_key == "lifx");
        let inst = if let Some(ex) = existing_lifx {
            ex
        } else {
            self.connect_lifx_integration(
                actor,
                None,
                vec![],
                target_subnet.clone().into_iter().collect(),
                BTreeMap::new(),
            )
            .await?
        };

        let (_, cur_cfg) = self
            .store
            .get_integration_decrypted_config(inst.id)
            .await
            .map_err(map_storage)?;
        let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
            serde_json::from_value(cur_cfg).unwrap_or_default();

        lifx_cfg.default_wifi_ssid = Some(clean_ssid.clone());
        if let Some(pw) = password {
            if pw.is_empty() {
                lifx_cfg.saved_wifi_passwords.remove(&clean_ssid);
            } else {
                lifx_cfg.saved_wifi_passwords.insert(clean_ssid.clone(), pw);
            }
        }
        let mut added_subnet = false;
        if let Some(sub) = target_subnet
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            && !lifx_cfg.scan_subnets.iter().any(|x| x == &sub)
        {
            lifx_cfg.scan_subnets.push(sub);
            added_subnet = true;
        }
        let (_, unifi_iot_subnets) = self.collect_unifi_lifx_hints().await;
        for s in unifi_iot_subnets {
            if !lifx_cfg.scan_subnets.iter().any(|x| x == &s) {
                lifx_cfg.scan_subnets.push(s);
                added_subnet = true;
            }
        }

        let cfg_val =
            serde_json::to_value(&lifx_cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        self.store
            .update_integration_config(inst.id, cfg_val)
            .await
            .map_err(map_storage)?;
        if added_subnet {
            self.runtime.request_integration_restart(inst.id);
        }

        Ok(json!({
            "saved": true,
            "ssid": clean_ssid,
            "password_saved": lifx_cfg.saved_wifi_passwords.contains_key(&clean_ssid),
            "scan_subnets": lifx_cfg.scan_subnets,
        }))
    }

    /// Moves any Wi-Fi bulb (e.g. LIFX) directly onto a target UniFi VLAN (such as IoT)
    /// using UniFi Virtual Network Override + wireless reconnect — zero bulb reset, zero
    /// switch flipping, zero password re-entry, and works even when the bulb is flipped off.
    #[allow(clippy::too_many_arguments)]
    pub async fn move_bulb_to_unifi_vlan(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        serial: Option<String>,
        mac: Option<String>,
        network_id: Option<String>,
        network_name: Option<String>,
        clear: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;

        let mut resolved_mac = mac.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let mut bulb_name: Option<String> = None;
        let mut previous_ip: Option<String> = None;

        if resolved_mac.is_none()
            && let Some(s) = serial
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        {
            resolved_mac = Some(s);
        }

        if let Some(rid) = resource_id
            && let Ok(res) = self.store.get_resource(rid).await
        {
            bulb_name = Some(res.name.clone());
            previous_ip = res
                .state
                .get("ip")
                .and_then(Value::as_str)
                .or_else(|| res.metadata.get("ip").and_then(Value::as_str))
                .or_else(|| res.metadata.get("lifx_ip").and_then(Value::as_str))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if resolved_mac.is_none() {
                resolved_mac = res
                    .metadata
                    .get("serial")
                    .or_else(|| res.metadata.get("lifx_serial"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| res.external_id.strip_prefix("light:").map(str::to_string));
            }
        }

        let target_mac = resolved_mac.ok_or_else(|| {
            DomainError::Validation("Bulb MAC address, serial, or resource_id is required".into())
        })?;
        let target_serial_hex: String = target_mac
            .chars()
            .filter(char::is_ascii_hexdigit)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        let target_light_ext = format!("light:{target_serial_hex}");

        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let unifi_inst = integrations
            .iter()
            .find(|i| i.provider_key == "unifi_network" && i.enabled)
            .cloned()
            .ok_or_else(|| {
                DomainError::IntegrationUnavailable(
                    "UniFi Network integration is not connected".into(),
                )
            })?;
        let (_, unifi_cfg) = self
            .store
            .get_integration_decrypted_config(unifi_inst.id)
            .await
            .map_err(map_storage)?;
        let unifi_provider = self
            .registry
            .get("unifi_network")
            .ok_or_else(|| DomainError::IntegrationUnavailable("unifi_network".into()))?;

        let cmd_res = unifi_provider
            .execute_command(
                unifi_inst.id,
                &unifi_cfg,
                "gateway",
                "network.set_client_vlan_override",
                &json!({
                    "mac": target_mac,
                    "network_id": network_id,
                    "network_name": network_name,
                    "clear": clear,
                    "reconnect": true,
                    "name": bulb_name,
                }),
            )
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        // Ensure LIFX watches the target VLAN's /24 subnet so Sentinel discovers the bulb's new IP immediately
        let target_subnet = cmd_res
            .output
            .get("subnet")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let lifx_inst = integrations
            .iter()
            .find(|i| i.provider_key == "lifx" && i.enabled)
            .cloned();

        let mut lifx_cfg_updated = false;
        if let Some(ref lifx) = lifx_inst
            && let Some(ref sub) = target_subnet
            && let Ok((_, cur_cfg)) = self.store.get_integration_decrypted_config(lifx.id).await
        {
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            if !lifx_cfg.scan_subnets.iter().any(|x| x == sub) {
                lifx_cfg.scan_subnets.push(sub.clone());
                if let Ok(cfg_val) = serde_json::to_value(&lifx_cfg) {
                    let _ = self.store.update_integration_config(lifx.id, cfg_val).await;
                    lifx_cfg_updated = true;
                }
            }
        }

        // Immediately persist the target VLAN network & ID on the bulb's SQLite metadata
        // so refreshes never flicker back to the old VLAN while DHCP renews!
        let resolved_net_name = cmd_res
            .output
            .get("network_name")
            .and_then(Value::as_str)
            .unwrap_or("Default")
            .to_string();
        let resolved_vlan = cmd_res.output.get("vlan").and_then(Value::as_i64);
        if let Some(rid) = resource_id {
            let _ = self
                .store
                .set_resource_metadata_key(
                    rid,
                    "wifi_network".into(),
                    Some(json!(resolved_net_name)),
                )
                .await;
            let _ = self
                .store
                .set_resource_metadata_key(rid, "wifi_vlan".into(), resolved_vlan.map(|v| json!(v)))
                .await;
        }
        if let Some(ref lifx) = lifx_inst
            && lifx_cfg_updated
        {
            self.runtime.request_integration_restart(lifx.id);
        }

        let mut out = cmd_res.output;
        if let Some(obj) = out.as_object_mut() {
            obj.insert("unifi_instance_id".into(), json!(unifi_inst.id));
            if let Some(ref lifx) = lifx_inst {
                obj.insert("lifx_instance_id".into(), json!(lifx.id));
            }
            obj.insert("target_light_ext".into(), json!(target_light_ext));
            if let Some(ref prev) = previous_ip {
                obj.insert("previous_ip".into(), json!(prev));
            }
        }
        Ok(out)
    }

    /// Background reconciliation helper called asynchronously after `move_bulb_to_unifi_vlan`
    /// returns to the client: waits for the bulb to renew DHCP on the new VLAN (up to ~34s),
    /// discovers its new IP, updates `lifx.target_ips`, and resyncs UniFi + LIFX so every
    /// connected client receives the live `Healthy` + new VLAN IP update automatically.
    pub async fn reconcile_lifx_vlan_move(
        &self,
        unifi_instance_id: IntegrationInstanceId,
        lifx_instance_id: Option<IntegrationInstanceId>,
        target_light_ext: String,
        previous_ip: Option<String>,
    ) {
        let target_serial_hex: String = target_light_ext
            .strip_prefix("light:")
            .unwrap_or(&target_light_ext)
            .chars()
            .filter(char::is_ascii_hexdigit)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        let mut discovered_ip: Option<String> = None;
        let wait_schedule_ms = [3000u64, 3000, 4000, 4000, 5000, 5000, 5000, 5000];
        for wait_ms in wait_schedule_ms {
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            let _ = self.sync_integration_instance(unifi_instance_id).await;

            // Check live gateway LAN client table first: UDP broadcast doesn't cross VLANs,
            // so the moment UniFi reports the bulb's new IoT IP we immediately inject it into
            // `lifx.target_ips` BEFORE syncing LIFX so unicast probing finds the bulb right away!
            if target_serial_hex.len() == 12
                && let Some(lan_ip) = self.runtime.list_lan_clients().into_iter().find_map(|c| {
                    let norm_mac: String = c
                        .mac
                        .chars()
                        .filter(char::is_ascii_hexdigit)
                        .map(|ch| ch.to_ascii_lowercase())
                        .collect();
                    if norm_mac == target_serial_hex {
                        c.ip.as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    } else {
                        None
                    }
                })
                && previous_ip.as_deref() != Some(lan_ip.as_str())
            {
                discovered_ip = Some(lan_ip.clone());
                if let Some(lifx_id) = lifx_instance_id
                    && let Ok((_, cur_cfg)) =
                        self.store.get_integration_decrypted_config(lifx_id).await
                {
                    let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                        serde_json::from_value(cur_cfg).unwrap_or_default();
                    if let Some(ref old_ip) = previous_ip {
                        lifx_cfg.target_ips.retain(|x| x != old_ip);
                    }
                    if !lifx_cfg.target_ips.iter().any(|x| x == &lan_ip) {
                        lifx_cfg.target_ips.push(lan_ip);
                    }
                    if let Ok(cfg_val) = serde_json::to_value(&lifx_cfg) {
                        let _ = self.store.update_integration_config(lifx_id, cfg_val).await;
                    }
                }
            }

            if let Some(lifx_id) = lifx_instance_id
                && let Ok(synced) = self.sync_integration_instance(lifx_id).await
                && let Some(found) = synced.iter().find(|r| r.external_id == target_light_ext)
            {
                let cur_ip = found
                    .state
                    .get("ip")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if let Some(ref ip) = cur_ip
                    && previous_ip.as_deref() != Some(ip.as_str())
                {
                    discovered_ip = Some(ip.clone());
                    break;
                }
            }
        }
        if let Some(lifx_id) = lifx_instance_id
            && let Some(ref new_ip) = discovered_ip
            && previous_ip.as_deref() != Some(new_ip.as_str())
            && let Ok((_, cur_cfg)) = self.store.get_integration_decrypted_config(lifx_id).await
        {
            let mut lifx_cfg: sentinel_integrations::providers::lifx::LifxConfig =
                serde_json::from_value(cur_cfg).unwrap_or_default();
            if let Some(ref old_ip) = previous_ip {
                lifx_cfg.target_ips.retain(|x| x != old_ip);
            }
            if !lifx_cfg.target_ips.iter().any(|x| x == new_ip) {
                lifx_cfg.target_ips.push(new_ip.clone());
            }
            if let Ok(cfg_val) = serde_json::to_value(&lifx_cfg) {
                let _ = self.store.update_integration_config(lifx_id, cfg_val).await;
                self.runtime.request_integration_restart(lifx_id);
            }
            let _ = self.sync_integration_instance(unifi_instance_id).await;
            let _ = self.sync_integration_instance(lifx_id).await;
        }
    }

    /// Renames, moves to another room (creating it on the Bridge if needed), removes from room,
    /// or blinks/identifies a Philips Hue light directly against the local Hue Bridge CLIP v2 API.
    pub async fn configure_hue_bulb(
        &self,
        actor: &ActorContext,
        resource_id: ResourceId,
        name: Option<String>,
        room_name: Option<String>,
        identify: bool,
        clear_room: bool,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Control)?;

        let res = self
            .store
            .get_resource(resource_id)
            .await
            .map_err(map_storage)?;
        let (inst, _cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        if inst.provider_key != "philips_hue" {
            return Err(DomainError::Validation(
                "Selected resource does not belong to Philips Hue".into(),
            ));
        }

        if identify {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(res.id),
                    command_name: "light.identify".into(),
                    input: json!({}),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            return Ok(json!({
                "ok": true,
                "identified": true,
                "resource_id": res.id,
                "name": res.name,
            }));
        }

        let mut updated_name: Option<String> = None;
        if let Some(next_name) = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(res.id),
                    command_name: "light.set_label".into(),
                    input: json!({ "name": next_name }),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            updated_name = Some(next_name);
        }

        let mut updated_room: Option<String> = None;
        let mut created_room = false;
        if clear_room {
            self.execute_command(
                actor,
                CommandRequest {
                    resource_id: Some(res.id),
                    command_name: "light.set_room".into(),
                    input: json!({ "room_name": "", "clear_room": true }),
                    idempotency_key: None,
                    confirmation_token: None,
                    deadline_ms: Some(10_000),
                    correlation_id: CorrelationId::new(),
                },
            )
            .await?;
            updated_room = Some(String::new());
        } else if let Some(next_room) = room_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            let room_exec = self
                .execute_command(
                    actor,
                    CommandRequest {
                        resource_id: Some(res.id),
                        command_name: "light.set_room".into(),
                        input: json!({ "room_name": next_room }),
                        idempotency_key: None,
                        confirmation_token: None,
                        deadline_ms: Some(10_000),
                        correlation_id: CorrelationId::new(),
                    },
                )
                .await?;
            created_room = room_exec
                .output
                .as_ref()
                .and_then(|o| o.get("created_room"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            updated_room = Some(next_room);
        }

        let synced = self.sync_integration_instance(inst.id).await?;
        Ok(json!({
            "ok": true,
            "resource_id": res.id,
            "name": updated_name,
            "room_name": updated_room,
            "created_room": created_room,
            "synced_resources": synced.len(),
        }))
    }

    pub async fn provision_lifx_softap_wifi(
        &self,
        actor: &ActorContext,
        ssid: String,
        password: String,
        security: u8,
        bulb_ap_ip: Option<String>,
    ) -> DomainResult<Value> {
        self.migrate_lifx_bulb_wifi(
            actor,
            None,
            None,
            bulb_ap_ip,
            ssid,
            Some(password),
            security,
            None,
        )
        .await
    }

    /// Creates a `unifi_network` integration server-side by reusing the already-encrypted
    /// UniFi OS host and credentials from an existing `unifi_protect` integration (zero secret exposure).
    pub async fn connect_unifi_network_from_protect(
        &self,
        actor: &ActorContext,
        name: Option<String>,
        site: Option<String>,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let integrations = self.store.list_integrations().await.map_err(map_storage)?;
        let protect = integrations
            .into_iter()
            .find(|i| i.provider_key == "unifi_protect")
            .ok_or_else(|| {
                DomainError::NotFound(
                    "No existing UniFi Protect integration found to reuse credentials from".into(),
                )
            })?;
        let (_, protect_cfg) = self
            .store
            .get_integration_decrypted_config(protect.id)
            .await
            .map_err(map_storage)?;

        let host = protect_cfg
            .get("host")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_string();
        if host.is_empty() {
            return Err(DomainError::Validation(
                "Existing UniFi Protect integration has no host configured".into(),
            ));
        }
        let accept_invalid = protect_cfg
            .get("accept_invalid_certs")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let mut net_cfg = serde_json::Map::new();
        net_cfg.insert("host".into(), json!(host));
        net_cfg.insert(
            "site".into(),
            json!(
                site.filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "default".into())
            ),
        );
        net_cfg.insert("verify_tls".into(), json!(!accept_invalid));
        if let Some(u) = protect_cfg.get("username").and_then(Value::as_str)
            && !u.is_empty()
        {
            net_cfg.insert("username".into(), json!(u));
        }
        if let Some(p) = protect_cfg.get("password").and_then(Value::as_str)
            && !p.is_empty()
        {
            net_cfg.insert("password".into(), json!(p));
        }
        if let Some(k) = protect_cfg.get("api_key").and_then(Value::as_str)
            && !k.is_empty()
        {
            net_cfg.insert("api_key".into(), json!(k));
        }

        let display_name = name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("UniFi Network ({host})"));
        let inst = self
            .create_integration(
                actor,
                "unifi_network".into(),
                display_name,
                true,
                Value::Object(net_cfg),
            )
            .await?;
        self.runtime.trigger_discovery_scan();
        Ok(inst)
    }
}
