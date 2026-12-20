use std::collections::{BTreeSet, HashMap, HashSet};

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AppleHomeMode, CapabilityKind, CorrelationId, DomainError, DomainEvent,
    DomainResult, HouseObservation, IntegrationDescriptor, IntegrationHealthStatus,
    IntegrationInstance, IntegrationInstanceId, MetricValue, PermissionScope, Resource,
    ResourceHealth, ResourceId, ResourceKind, TelemetrySample, TrustState,
    canonicalize_metric_name, metrics,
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

        if let Ok(all_inst) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(all_inst);
        }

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
        if !enabled {
            self.runtime.clear_lan_clients(id.as_uuid());
        }
        if let Ok(all_inst) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(all_inst);
        }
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
        self.runtime.clear_lan_clients(id.as_uuid());
        if let Ok(all_inst) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(all_inst);
        }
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
                    let is_gw = resource.has_capability(CapabilityKind::NetworkGateway)
                        || matches!(role, "gateway" | "udm" | "ugw" | "uxg");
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
                                    || (is_gw && a.name.to_ascii_lowercase().contains("gateway"))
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
                ("temp_f", Some("°F")),
                ("current_temp_f", Some("°F")),
                ("target_temp_f", Some("°F")),
                ("humidity_pct", Some("%")),
                ("hvac_state", None),
                ("air_quality", None),
                ("power_w", Some("W")),
                ("poe_power_w", Some("W")),
                ("poe_watts", Some("W")),
                ("power_watts", Some("W")),
                ("energy_kwh", Some("kWh")),
                ("connected_clients", Some("clients")),
                ("latency_ms", Some("ms")),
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

        // Give the provider the latest Main Bus LAN client snapshot before discovery
        // so cross-VLAN Wi-Fi devices (e.g. IoT bulbs) are probed at their live IPs.
        let current_lan_clients = self.runtime.list_lan_clients();
        if !current_lan_clients.is_empty() {
            provider.observe_lan_clients(&current_lan_clients);
        }

        match provider.discover_and_sync(instance_id, &config).await {
            Ok(mut discovered) => {
                let extracted_clients = provider.extract_lan_clients(&discovered);
                if !extracted_clients.is_empty() {
                    self.runtime
                        .update_lan_clients(instance_id.as_uuid(), extracted_clients);
                    let merged_lan_clients = self.runtime.list_lan_clients();
                    self.registry.broadcast_lan_clients(&merged_lan_clients);
                }

                let existing_for_inst_vec = self
                    .store
                    .list_resources_by_instance(instance_id)
                    .await
                    .unwrap_or_default();
                let existing_for_inst: HashMap<String, Resource> = existing_for_inst_vec
                    .iter()
                    .map(|r| (r.external_id.clone(), r.clone()))
                    .collect();

                let lan_clients = self.runtime.list_lan_clients();
                let stale_external_ids = provider.reconcile_discovery(
                    &existing_for_inst_vec,
                    &lan_clients,
                    &mut discovered,
                );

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
                let mut telemetry_batch = Vec::new();
                for item in discovered {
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
                    telemetry_batch
                        .extend(extract_resource_telemetry_samples(&inst.provider_key, &res));
                    synced.push(res);
                }

                if !telemetry_batch.is_empty() {
                    self.runtime.emit_telemetry_batch(telemetry_batch);
                }

                if !stale_external_ids.is_empty() {
                    let stale_set: HashSet<&str> =
                        stale_external_ids.iter().map(String::as_str).collect();
                    for (ext_id, old_res) in &existing_for_inst {
                        if stale_set.contains(ext_id.as_str()) {
                            let _ = self.store.delete_resource(old_res.id).await;
                        }
                    }
                }
                if homekit_changed {
                    self.homekit.refresh_mdns().await;
                    if let Ok(all_pub) = self.store.list_homekit_published().await {
                        self.runtime.set_cached_homekit_bridged(
                            all_pub.into_iter().filter(|p| p.published).count(),
                        );
                    }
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
                if let Ok(all_inst) = self.store.list_integrations().await {
                    self.runtime.set_cached_integrations(all_inst);
                }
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

/// Extracts canonical `TelemetrySample` records from a resource's normalized `state` object.
#[must_use]
pub fn extract_resource_telemetry_samples(
    provider_key: &str,
    resource: &Resource,
) -> Vec<TelemetrySample> {
    let Some(obj) = resource.state.as_object() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen_metrics = HashSet::new();
    let now = Utc::now();

    const METRIC_FIELDS: &[(&str, Option<&str>)] = &[
        (metrics::POWER_W, Some("W")),
        ("power_watts", Some("W")),
        ("poe_watts", Some("W")),
        (metrics::ENERGY_KWH, Some("kWh")),
        (metrics::VOLTAGE_V, Some("V")),
        (metrics::CURRENT_A, Some("A")),
        (metrics::POE_POWER_W, Some("W")),
        (metrics::TEMP_F, Some("°F")),
        ("current_temp_f", Some("°F")),
        (metrics::TARGET_TEMP_F, Some("°F")),
        (metrics::HUMIDITY_PCT, Some("%")),
        ("humidity", Some("%")),
        (metrics::BATTERY_PCT, Some("%")),
        ("battery", Some("%")),
        (metrics::WAN_DOWN_MBPS, Some("Mbps")),
        (metrics::WAN_UP_MBPS, Some("Mbps")),
        (metrics::LATENCY_MS, Some("ms")),
        ("wan_latency_ms", Some("ms")),
        (metrics::CONNECTED_CLIENTS, Some("clients")),
        (metrics::OUTDOOR_TEMP_F, Some("°F")),
        (metrics::OUTDOOR_HUMIDITY_PCT, Some("%")),
        (metrics::BAROMETER_HPA, Some("hPa")),
        (metrics::WIND_SPEED_MPH, Some("mph")),
        (metrics::WIND_GUST_MPH, Some("mph")),
        (metrics::PRECIP_IN, Some("in")),
        (metrics::UV_INDEX, None),
        (metrics::AQI, None),
        (metrics::DEW_POINT_F, Some("°F")),
    ];

    for (raw_key, unit) in METRIC_FIELDS {
        let Some(val) = obj.get(*raw_key).and_then(Value::as_f64) else {
            continue;
        };
        if !val.is_finite() {
            continue;
        }
        let canonical = canonicalize_metric_name(raw_key).into_owned();
        if !seen_metrics.insert(canonical.clone()) {
            continue;
        }
        let mut sample = TelemetrySample::new(provider_key, canonical, MetricValue::Number(val))
            .with_ts(now)
            .with_resource_id(resource.id.as_uuid())
            .with_integration_instance_id(resource.integration_instance_id.as_uuid());
        if let Some(u) = unit {
            sample = sample.with_unit(*u);
        }
        out.push(sample);
    }

    out
}
