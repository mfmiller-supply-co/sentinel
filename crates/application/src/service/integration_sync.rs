use std::collections::{BTreeSet, HashMap, HashSet};

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AppleHomeMode, CorrelationId, DomainError, DomainEvent, DomainResult,
    HouseObservation, IntegrationDescriptor, IntegrationHealthStatus, IntegrationInstance,
    IntegrationInstanceId, PermissionScope, Resource, ResourceHealth, ResourceId, ResourceKind,
    TrustState,
};
use sentinel_homekit::recommended_category;

use super::{AppService, map_storage, require_scope};

impl AppService {
    #[must_use]
    pub fn list_integration_descriptors(&self) -> Vec<IntegrationDescriptor> {
        self.registry.descriptors()
    }

    pub async fn list_integrations(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<IntegrationInstance>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_integrations().await.map_err(map_storage)
    }

    pub async fn create_integration(
        &self,
        actor: &ActorContext,
        provider_key: String,
        name: String,
        enabled: bool,
        config: Value,
    ) -> DomainResult<IntegrationInstance> {
        require_scope(actor, PermissionScope::Admin)?;
        let provider = self
            .registry
            .get(&provider_key)
            .ok_or_else(|| DomainError::Validation(format!("unknown provider '{provider_key}'")))?;
        provider
            .validate_config(&config)
            .map_err(|e| DomainError::Validation(e.to_string()))?;

        let inst = self
            .store
            .create_integration(
                IntegrationInstanceId::new(),
                provider_key,
                name,
                enabled,
                config,
            )
            .await
            .map_err(map_storage)?;

        self.record_audit(
            actor,
            "integration.create",
            "integration",
            Some(inst.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"provider": inst.provider_key, "name": inst.name}),
        )
        .await;

        if inst.enabled {
            let _ = self.sync_integration_instance(inst.id).await;
            self.runtime.request_integration_restart(inst.id);
        }
        Ok(inst)
    }

    pub async fn set_integration_enabled(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
        enabled: bool,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .set_integration_enabled(id, enabled)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            if enabled {
                "integration.enable"
            } else {
                "integration.disable"
            },
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"enabled": enabled}),
        )
        .await;
        Ok(())
    }

    pub async fn restart_integration(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let _ = self
            .store
            .get_integration_decrypted_config(id)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            "integration.restart",
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(())
    }

    pub async fn delete_integration(
        &self,
        actor: &ActorContext,
        id: IntegrationInstanceId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .delete_integration(id)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(id);
        self.record_audit(
            actor,
            "integration.delete",
            "integration",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({}),
        )
        .await;
        Ok(())
    }

    /// Automatically bridges live telemetry from Thermostats, Network Devices, and Smart Outlets
    /// into matching Sentinel House assets so House Registry displays live observations & Connected status.
    pub async fn bridge_resource_to_house_telemetry(&self, resource: &Resource) {
        if !matches!(
            resource.kind,
            ResourceKind::Thermostat | ResourceKind::NetworkDevice | ResourceKind::Outlet
        ) {
            return;
        }
        let Ok(assets) = self.store.list_house_assets(None).await else {
            return;
        };
        if assets.is_empty() {
            return;
        }

        let res_id_str = resource.id.to_string();
        let res_name_lower = resource.name.to_ascii_lowercase();
        let res_model_lower = resource.model.as_deref().unwrap_or("").to_ascii_lowercase();

        // 1. Prefer an explicitly linked House asset; otherwise match intelligently by system + name/role.
        let target_asset = assets
            .iter()
            .find(|a| a.linked_resource_id.as_deref() == Some(res_id_str.as_str()))
            .cloned()
            .or_else(|| match resource.kind {
                ResourceKind::Thermostat => assets
                    .iter()
                    .find(|a| {
                        a.system_id == "sys-hvac"
                            && (a.name.to_ascii_lowercase().contains("thermostat")
                                || a.name.to_ascii_lowercase().contains("ecobee")
                                || a.name.to_ascii_lowercase().contains("zone controller"))
                    })
                    .or_else(|| assets.iter().find(|a| a.system_id == "sys-hvac"))
                    .cloned(),
                ResourceKind::NetworkDevice => {
                    let role = resource
                        .state
                        .get("device_role")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    assets
                        .iter()
                        .find(|a| {
                            a.system_id == "sys-network"
                                && (a.name.to_ascii_lowercase().contains(&res_name_lower)
                                    || (!res_model_lower.is_empty()
                                        && a.model
                                            .as_deref()
                                            .unwrap_or("")
                                            .to_ascii_lowercase()
                                            .contains(&res_model_lower))
                                    || ((role == "udm" || role == "ugw" || role == "uxg")
                                        && a.name.to_ascii_lowercase().contains("gateway"))
                                    || (role == "usw"
                                        && a.name.to_ascii_lowercase().contains("switch"))
                                    || (role == "uap"
                                        && (a.name.to_ascii_lowercase().contains("access point")
                                            || a.name.to_ascii_lowercase().contains("ap"))))
                        })
                        .cloned()
                }
                ResourceKind::Outlet => assets
                    .iter()
                    .find(|a| {
                        a.name.to_ascii_lowercase().contains(&res_name_lower)
                            || res_name_lower.contains(&a.name.to_ascii_lowercase())
                    })
                    .cloned(),
                _ => None,
            });

        let Some(mut asset) = target_asset else {
            return;
        };

        let desired_conn = match resource.health {
            ResourceHealth::Healthy => "connected",
            ResourceHealth::Degraded => "degraded",
            ResourceHealth::Unreachable => "not_connected",
            ResourceHealth::Unknown => "unknown",
        };
        if asset.linked_resource_id.as_deref() != Some(res_id_str.as_str())
            || asset.connectivity_status != desired_conn
        {
            asset.linked_resource_id = Some(res_id_str);
            asset.connectivity_status = desired_conn.to_string();
            asset.updated_at = Utc::now();
            let _ = self.store.upsert_house_asset(&asset).await;
        }

        let now = Utc::now();
        let source = format!("sentinel:{}", resource.name);
        let mut metrics: Vec<(&str, Value, Option<&str>)> = Vec::new();
        if let Some(obj) = resource.state.as_object() {
            for (key, unit) in [
                ("current_temp_f", Some("°F")),
                ("target_temp_f", Some("°F")),
                ("humidity_pct", Some("%")),
                ("hvac_state", None),
                ("air_quality", None),
                ("poe_watts", Some("W")),
                ("power_watts", Some("W")),
                ("connected_clients", Some("clients")),
                ("wan_latency_ms", Some("ms")),
            ] {
                if let Some(val) = obj.get(key)
                    && !val.is_null()
                {
                    metrics.push((key, val.clone(), unit));
                }
            }
        }

        for (metric, value, unit) in metrics {
            let obs = HouseObservation {
                id: format!("obs-{}", Uuid::now_v7()),
                asset_id: asset.id.clone(),
                metric: metric.to_string(),
                value,
                unit: unit.map(str::to_string),
                source: source.clone(),
                quality: "live".into(),
                observed_at: now,
                stale: false,
                metadata: json!({"resource_id": resource.id}),
            };
            let _ = self.store.insert_house_observation(&obs).await;
        }
    }

    /// Runs discovery & state reconciliation for a single integration instance,
    /// refreshing both durable SQLite records and the authoritative in-memory live state registry.
    pub async fn sync_integration_instance(
        &self,
        instance_id: IntegrationInstanceId,
    ) -> DomainResult<Vec<Resource>> {
        let (inst, config) = self
            .store
            .get_integration_decrypted_config(instance_id)
            .await
            .map_err(map_storage)?;
        if !inst.enabled {
            return Ok(Vec::new());
        }
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            DomainError::IntegrationUnavailable(format!("provider '{}' missing", inst.provider_key))
        })?;

        match provider.discover_and_sync(instance_id, &config).await {
            Ok(mut discovered) => {
                let existing_all = self.store.list_resources().await.unwrap_or_default();
                let existing_for_inst: HashMap<String, Resource> = existing_all
                    .iter()
                    .filter(|r| r.integration_instance_id == instance_id)
                    .map(|r| (r.external_id.clone(), r.clone()))
                    .collect();

                // Build UniFi live Wi-Fi / VLAN client lookup (by normalized MAC hex + IP)
                // so LIFX bulbs automatically show which Wi-Fi SSID / VLAN they are connected to.
                let mut wifi_by_mac: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
                    HashMap::new();
                let mut wifi_by_ip: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
                    HashMap::new();
                if inst.provider_key == "lifx" {
                    for res in &existing_all {
                        if let Some(clients) =
                            res.state.get("active_clients").and_then(Value::as_array)
                        {
                            for c in clients {
                                let essid = c
                                    .get("essid")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                let network = c
                                    .get("network")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                if essid.is_empty() && network.is_empty() {
                                    continue;
                                }
                                let vlan = c.get("vlan").and_then(Value::as_i64);
                                let signal = c.get("signal").and_then(Value::as_i64);
                                let info = (essid, network, vlan, signal);
                                if let Some(mac) = c.get("mac").and_then(Value::as_str) {
                                    let norm: String = mac
                                        .chars()
                                        .filter(char::is_ascii_hexdigit)
                                        .map(|ch| ch.to_ascii_lowercase())
                                        .collect();
                                    if norm.len() == 12 {
                                        wifi_by_mac.insert(norm, info.clone());
                                    }
                                }
                                if let Some(ip) = c.get("ip").and_then(Value::as_str) {
                                    let clean_ip = ip.trim();
                                    if !clean_ip.is_empty() {
                                        wifi_by_ip.insert(clean_ip.to_string(), info);
                                    }
                                }
                            }
                        }
                    }
                }

                // LIFX identity guard, explicit "No Room" enforcement, & UniFi Wi-Fi enrichment:
                // Never overwrite a bulb's saved name or drop it from its room if a UDP reply timed out!
                let mut confirmed_lifx_light_groups: HashMap<String, String> = HashMap::new();
                let mut restored_room_members: HashMap<String, Vec<String>> = HashMap::new();
                let mut cleared_room_lights: HashSet<String> = HashSet::new();
                if inst.provider_key == "lifx" {
                    for item in &mut discovered {
                        if item.kind != ResourceKind::Light {
                            continue;
                        }
                        let prev = existing_for_inst.get(&item.external_id);
                        let label_confirmed = item
                            .metadata
                            .get("lifx_label_confirmed")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let group_confirmed = item
                            .metadata
                            .get("lifx_group_confirmed")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let user_cleared_room = prev.is_some_and(|p| {
                            p.metadata
                                .get("sentinel_room_cleared")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                        });

                        if !label_confirmed
                            && let Some(prev_res) = prev
                            && !prev_res.name.trim().is_empty()
                        {
                            item.name = prev_res.name.clone();
                        }

                        if user_cleared_room {
                            // User explicitly removed this bulb to "No Room"
                            item.metadata.insert("lifx_room".into(), json!(""));
                            item.metadata.insert("lifx_group_id".into(), json!(""));
                            if let Some(obj) = item.state.as_object_mut() {
                                obj.insert("room_name".into(), json!(""));
                            }
                            cleared_room_lights.insert(item.external_id.clone());
                            confirmed_lifx_light_groups
                                .insert(item.external_id.clone(), String::new());
                        } else if !group_confirmed
                            && let Some(prev_res) = prev
                            && let Some(prev_room) = prev_res
                                .metadata
                                .get("lifx_room")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        {
                            let prev_gid = prev_res
                                .metadata
                                .get("lifx_group_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            item.metadata.insert("lifx_room".into(), json!(prev_room));
                            if !prev_gid.is_empty() {
                                item.metadata
                                    .insert("lifx_group_id".into(), json!(prev_gid));
                                restored_room_members
                                    .entry(format!("group:{prev_gid}"))
                                    .or_default()
                                    .push(item.external_id.clone());
                            }
                            if let Some(obj) = item.state.as_object_mut() {
                                obj.insert("room_name".into(), json!(prev_room));
                            }
                        } else if group_confirmed {
                            let cur_gid = item
                                .metadata
                                .get("lifx_group_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            confirmed_lifx_light_groups.insert(item.external_id.clone(), cur_gid);
                        }

                        // Attach live UniFi Wi-Fi SSID / VLAN / signal (matched by serial MAC or IP)
                        let serial_hex = item
                            .metadata
                            .get("lifx_serial")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let ip_str = item
                            .metadata
                            .get("lifx_ip")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        if let Some((essid, network, vlan, signal)) = wifi_by_mac
                            .get(&serial_hex)
                            .or_else(|| wifi_by_ip.get(ip_str))
                        {
                            if !essid.is_empty() {
                                item.metadata.insert("wifi_ssid".into(), json!(essid));
                                if let Some(obj) = item.state.as_object_mut() {
                                    obj.insert("wifi_ssid".into(), json!(essid));
                                }
                            }
                            if !network.is_empty() {
                                item.metadata.insert("wifi_network".into(), json!(network));
                                if let Some(obj) = item.state.as_object_mut() {
                                    obj.insert("wifi_network".into(), json!(network));
                                }
                            }
                            if let Some(v) = vlan {
                                item.metadata.insert("wifi_vlan".into(), json!(v));
                            }
                            if let Some(sig) = signal {
                                item.metadata.insert("wifi_signal_dbm".into(), json!(sig));
                            }
                        } else if let Some(prev_res) = prev {
                            // Keep last known Wi-Fi network until UniFi refreshes
                            for key in ["wifi_ssid", "wifi_network", "wifi_vlan", "wifi_signal_dbm"]
                            {
                                if let Some(val) = prev_res.metadata.get(key) {
                                    item.metadata.insert(key.into(), val.clone());
                                }
                            }
                        }
                    }

                    // Strip explicitly room-cleared bulbs from emitted LIFX LightGroups
                    // and drop any LightGroup that becomes empty as a result.
                    if !cleared_room_lights.is_empty() {
                        discovered.retain_mut(|item| {
                            if item.kind != ResourceKind::LightGroup {
                                return true;
                            }
                            let filtered: Vec<String> = item
                                .metadata
                                .get("member_light_external_ids")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|v| v.as_str().map(str::to_string))
                                        .filter(|ext| !cleared_room_lights.contains(ext))
                                        .collect()
                                })
                                .unwrap_or_default();
                            if filtered.is_empty() {
                                return false;
                            }
                            item.metadata
                                .insert("member_light_external_ids".into(), json!(filtered));
                            true
                        });
                    }

                    // Preserve offline / mid-VLAN-move LIFX bulbs inside their existing LightGroup
                    // so moving a bulb to IoT or flipping a switch NEVER drops it out of its room!
                    let discovered_light_exts: HashSet<String> = discovered
                        .iter()
                        .filter(|i| i.kind == ResourceKind::Light)
                        .map(|i| i.external_id.clone())
                        .collect();
                    for (prev_ext, prev_res) in &existing_for_inst {
                        if prev_res.kind != ResourceKind::Light
                            || discovered_light_exts.contains(prev_ext)
                        {
                            continue;
                        }
                        if prev_res
                            .metadata
                            .get("sentinel_room_cleared")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let prev_gid = prev_res
                            .metadata
                            .get("lifx_group_id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        if !prev_gid.is_empty() {
                            restored_room_members
                                .entry(format!("group:{prev_gid}"))
                                .or_default()
                                .push(prev_ext.clone());
                        }
                    }

                    // Ensure restored unconfirmed OR temporarily offline bulbs remain listed inside
                    // any matching emitted LightGroup so rooms never flicker empty!
                    if !restored_room_members.is_empty() {
                        for item in &mut discovered {
                            if item.kind != ResourceKind::LightGroup {
                                continue;
                            }
                            if let Some(extra) = restored_room_members.get(&item.external_id) {
                                let mut list: Vec<String> = item
                                    .metadata
                                    .get("member_light_external_ids")
                                    .and_then(Value::as_array)
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|v| v.as_str().map(str::to_string))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                for ext in extra {
                                    if !list.contains(ext) {
                                        list.push(ext.clone());
                                    }
                                }
                                item.metadata
                                    .insert("member_light_external_ids".into(), json!(list));
                            }
                        }
                    }
                }

                let already_published: BTreeSet<ResourceId> = self
                    .store
                    .list_homekit_published()
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|p| p.published)
                    .map(|p| p.resource_id)
                    .collect();
                let mut homekit_changed = false;
                let mut synced = Vec::with_capacity(discovered.len());
                let mut synced_group_ext_ids: HashSet<String> = HashSet::new();
                for item in discovered {
                    if item.kind == ResourceKind::LightGroup {
                        synced_group_ext_ids.insert(item.external_id.clone());
                    }
                    let mut res = self
                        .store
                        .upsert_resource_by_external_id(
                            instance_id,
                            item.external_id,
                            item.name,
                            item.kind,
                            item.manufacturer,
                            item.model,
                            item.firmware_version,
                            item.health,
                            TrustState::Authorized,
                            item.default_apple_home_mode,
                            item.capabilities,
                            item.state,
                            item.metadata,
                        )
                        .await
                        .map_err(map_storage)?;
                    let should_auto_bridge =
                        res.apple_home_mode == AppleHomeMode::BridgedBySentinel;
                    if should_auto_bridge
                        && !already_published.contains(&res.id)
                        && let Some(cat) = recommended_category(&res)
                        && self
                            .store
                            .set_homekit_published(res.id, cat, true, json!({}))
                            .await
                            .is_ok()
                    {
                        res.apple_home_mode = AppleHomeMode::BridgedBySentinel;
                        homekit_changed = true;
                    }
                    self.runtime
                        .record_observed_resource(&res, None, true)
                        .await;
                    self.bridge_resource_to_house_telemetry(&res).await;
                    synced.push(res);
                }

                // Prune stale LightGroups so moving/removing the last bulb out of a room NEVER
                // leaves a ghost duplicate room in SQLite!
                if inst.provider_key == "lifx" && !confirmed_lifx_light_groups.is_empty() {
                    for (ext_id, old_res) in &existing_for_inst {
                        if old_res.kind != ResourceKind::LightGroup
                            || synced_group_ext_ids.contains(ext_id)
                        {
                            continue;
                        }
                        let old_gid = old_res
                            .metadata
                            .get("lifx_group_id")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let old_members: Vec<&str> = old_res
                            .metadata
                            .get("member_light_external_ids")
                            .and_then(Value::as_array)
                            .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                            .unwrap_or_default();
                        let all_members_moved = old_members.is_empty()
                            || old_members.iter().all(|member_ext| {
                                confirmed_lifx_light_groups
                                    .get(*member_ext)
                                    .is_some_and(|new_gid| new_gid != old_gid)
                            });
                        if all_members_moved {
                            let _ = self.store.delete_resource(old_res.id).await;
                        }
                    }
                } else if inst.provider_key == "philips_hue"
                    && synced.iter().any(|r| r.kind == ResourceKind::Light)
                {
                    // When a Hue Room loses its last bulb, the Bridge removes its `grouped_light`
                    // service; delete stale Hue LightGroups no longer returned by the Bridge.
                    for (ext_id, old_res) in &existing_for_inst {
                        if old_res.kind == ResourceKind::LightGroup
                            && !synced_group_ext_ids.contains(ext_id)
                        {
                            let _ = self.store.delete_resource(old_res.id).await;
                        }
                    }
                }
                if homekit_changed {
                    self.homekit.refresh_mdns().await;
                }
                self.store
                    .update_integration_health(
                        instance_id,
                        IntegrationHealthStatus::Healthy,
                        None,
                        0,
                        true,
                    )
                    .await
                    .map_err(map_storage)?;
                self.runtime
                    .emit_integration_lifecycle(
                        instance_id,
                        IntegrationHealthStatus::Healthy,
                        0,
                        None,
                    )
                    .await;
                self.events
                    .publish(DomainEvent::new(
                        "integration.synced",
                        format!("integration:{}", inst.provider_key),
                        None,
                        json!({"instance_id": instance_id, "resource_count": synced.len()}),
                    ))
                    .await;
                Ok(synced)
            }
            Err(err) => {
                self.store
                    .update_integration_health(
                        instance_id,
                        IntegrationHealthStatus::Degraded,
                        Some(err.to_string()),
                        inst.reconnect_attempts + 1,
                        false,
                    )
                    .await
                    .map_err(map_storage)?;
                self.runtime
                    .emit_integration_lifecycle(
                        instance_id,
                        IntegrationHealthStatus::Degraded,
                        inst.reconnect_attempts + 1,
                        Some(err.to_string()),
                    )
                    .await;
                Err(DomainError::IntegrationUnavailable(err.to_string()))
            }
        }
    }
}
