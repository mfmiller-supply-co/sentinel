//! Application-layer Matter commissioning & controller coordination.
//!
//! Bridges Sentinel's encrypted integration store, `sentinel-matter` sidecar,
//! room ownership (`sentinel_room_name`), and optional UniFi IoT VLAN assignment.

use std::time::Duration;

use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, DomainError, DomainResult, IntegrationInstance, IntegrationInstanceId,
    PermissionScope,
};
use sentinel_integrations::{MatterConfig, MatterProvider};

use super::{AppService, map_storage, require_scope};

impl AppService {
    async fn find_matter_instance(
        &self,
    ) -> DomainResult<Option<(IntegrationInstance, MatterConfig)>> {
        let instances = self.store.list_integrations().await.map_err(map_storage)?;
        let Some(inst) = instances.into_iter().find(|i| i.provider_key == "matter") else {
            return Ok(None);
        };
        let (_, cfg_val) = self
            .store
            .get_integration_decrypted_config(inst.id)
            .await
            .map_err(map_storage)?;
        let cfg: MatterConfig = serde_json::from_value(cfg_val).unwrap_or_default();
        Ok(Some((inst, cfg)))
    }

    async fn ensure_matter_instance(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<(IntegrationInstance, MatterConfig)> {
        if let Some(found) = self.find_matter_instance().await? {
            return Ok(found);
        }
        let cfg = MatterConfig::default();
        let cfg_val = serde_json::to_value(&cfg).unwrap_or_else(|_| json!({}));
        let inst = self
            .store
            .create_integration(
                IntegrationInstanceId::new(),
                "matter".into(),
                "Matter Local Controller".into(),
                true,
                cfg_val,
            )
            .await
            .map_err(map_storage)?;
        if let Ok(all_inst) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(all_inst);
        }
        self.runtime.request_integration_restart(inst.id);
        let _ = actor;
        Ok((inst, cfg))
    }

    pub async fn get_matter_status(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        let found = self.find_matter_instance().await?;
        let (inst_id, cfg) = match found {
            Some((inst, cfg)) => (Some(inst.id), cfg),
            None => (None, MatterConfig::default()),
        };

        let controller_url = MatterProvider::base_url(&cfg);
        let provider = MatterProvider::new();
        let health = provider.fetch_health(&cfg).await;

        let wifi_ssid = cfg
            .wifi_ssid
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let has_wifi_password = cfg.wifi_password.as_deref().is_some_and(|p| !p.is_empty());

        match health {
            Ok(h) => Ok(json!({
                "integration_id": inst_id,
                "controller_online": h.ok,
                "ready": h.ready,
                "controller_url": controller_url,
                "node_count": h.node_count,
                "ble_bridges": h.ble_bridges,
                "wifi_ssid": wifi_ssid,
                "has_wifi_password": has_wifi_password,
                "default_vlan_id": cfg.default_vlan_id,
                "default_vlan_name": cfg.default_vlan_name,
                "error": Value::Null,
            })),
            Err(err) => Ok(json!({
                "integration_id": inst_id,
                "controller_online": false,
                "ready": false,
                "controller_url": controller_url,
                "node_count": 0,
                "ble_bridges": [],
                "wifi_ssid": wifi_ssid,
                "has_wifi_password": has_wifi_password,
                "default_vlan_id": cfg.default_vlan_id,
                "default_vlan_name": cfg.default_vlan_name,
                "error": err.to_string(),
            })),
        }
    }

    pub async fn save_matter_wifi_credentials(
        &self,
        actor: &ActorContext,
        wifi_ssid: String,
        wifi_password: Option<String>,
        default_vlan_id: Option<String>,
        default_vlan_name: Option<String>,
        controller_url: Option<String>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_ssid = wifi_ssid.trim().to_string();
        if clean_ssid.is_empty() {
            return Err(DomainError::Validation("Wi-Fi SSID is required".into()));
        }

        let (inst, mut cfg) = self.ensure_matter_instance(actor).await?;
        cfg.wifi_ssid = Some(clean_ssid.clone());
        if let Some(pw) = wifi_password
            && !pw.is_empty()
        {
            cfg.wifi_password = Some(pw);
        }
        if let Some(vid) = default_vlan_id {
            cfg.default_vlan_id = if vid.trim().is_empty() {
                None
            } else {
                Some(vid.trim().to_string())
            };
        }
        if let Some(vname) = default_vlan_name {
            cfg.default_vlan_name = if vname.trim().is_empty() {
                None
            } else {
                Some(vname.trim().to_string())
            };
        }
        if let Some(url) = controller_url
            && !url.trim().is_empty()
        {
            cfg.controller_url = url.trim().trim_end_matches('/').to_string();
        }

        let cfg_val = serde_json::to_value(&cfg).map_err(|e| {
            DomainError::Internal(format!("failed to serialize matter config: {e}"))
        })?;
        self.store
            .update_integration_config(inst.id, cfg_val)
            .await
            .map_err(map_storage)?;
        self.runtime.request_integration_restart(inst.id);

        Ok(json!({
            "ok": true,
            "integration_id": inst.id,
            "wifi_ssid": cfg.wifi_ssid,
            "has_wifi_password": cfg.wifi_password.as_deref().is_some_and(|p| !p.is_empty()),
            "default_vlan_id": cfg.default_vlan_id,
            "default_vlan_name": cfg.default_vlan_name,
            "controller_url": MatterProvider::base_url(&cfg),
        }))
    }

    pub async fn resolve_matter_ble_proxy_ws_url(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<String> {
        require_scope(actor, PermissionScope::Admin)?;
        let cfg = match self.find_matter_instance().await? {
            Some((_, cfg)) => cfg,
            None => MatterConfig::default(),
        };
        Ok(MatterProvider::ws_url(&cfg, "/ble"))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_matter_commission(
        &self,
        actor: &ActorContext,
        pairing_code: String,
        name: Option<String>,
        room_name: Option<String>,
        wifi_ssid: Option<String>,
        wifi_password: Option<String>,
        target_network_id: Option<String>,
        target_network_name: Option<String>,
        prefer_ble: Option<bool>,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_code = pairing_code.trim().to_string();
        if clean_code.is_empty() {
            return Err(DomainError::Validation(
                "Matter QR or 11-digit setup code is required".into(),
            ));
        }

        let (inst, cfg) = self.ensure_matter_instance(actor).await?;
        let effective_ssid = wifi_ssid
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| cfg.wifi_ssid.clone());
        let effective_pw = wifi_password
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| cfg.wifi_password.clone());

        let provider = MatterProvider::new();
        let payload = json!({
            "pairing_code": clean_code,
            "wifi_ssid": effective_ssid,
            "wifi_password": effective_pw,
            "name": name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            "room_name": room_name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            "prefer_ble": prefer_ble,
        });

        let job = provider
            .start_commission(&cfg, &payload)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        // Spawn background post-commission reconciler so the moment Matter finishes joining
        // Sentinel's fabric, we immediately sync the resource, lock in Name + Room + Matter QR,
        // and optionally move its UniFi VLAN or sync LIFX!
        if let Some(job_id) = job
            .get("job_id")
            .and_then(Value::as_str)
            .map(str::to_string)
        {
            let app = self.clone();
            let inst_id = inst.id;
            let cfg_clone = cfg.clone();
            let actor_clone = actor.clone();
            let desired_name = name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let desired_room = room_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            tokio::spawn(async move {
                app.reconcile_matter_commission_job(
                    actor_clone,
                    inst_id,
                    cfg_clone,
                    job_id,
                    clean_code,
                    desired_name,
                    desired_room,
                    target_network_id,
                    target_network_name,
                )
                .await;
            });
        }

        Ok(job)
    }

    pub async fn get_matter_commission_job(
        &self,
        actor: &ActorContext,
        job_id: &str,
    ) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        let cfg = match self.find_matter_instance().await? {
            Some((_, cfg)) => cfg,
            None => MatterConfig::default(),
        };
        let provider = MatterProvider::new();
        let mut job = provider
            .get_commission_job(&cfg, job_id)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;

        // Attach Sentinel resource_id once synced so the UI can navigate/control immediately
        if let Some(node_id) = job.get("node_id").and_then(Value::as_str)
            && let Some((inst, _)) = self.find_matter_instance().await?
            && let Ok(Some(res)) = self
                .store
                .find_resource_by_external_id(inst.id, format!("matter:{node_id}"))
                .await
            && let Some(obj) = job.as_object_mut()
        {
            obj.insert("resource_id".into(), json!(res.id));
        }

        Ok(job)
    }

    #[allow(clippy::too_many_arguments)]
    async fn reconcile_matter_commission_job(
        &self,
        actor: ActorContext,
        matter_instance_id: IntegrationInstanceId,
        cfg: MatterConfig,
        job_id: String,
        pairing_code: String,
        desired_name: Option<String>,
        desired_room: Option<String>,
        target_network_id: Option<String>,
        target_network_name: Option<String>,
    ) {
        let provider = MatterProvider::new();
        for _ in 0..90 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let Ok(job) = provider.get_commission_job(&cfg, &job_id).await else {
                continue;
            };
            if job.get("done").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            if job.get("step").and_then(Value::as_str) != Some("completed") {
                return;
            }
            let Some(node_id) = job.get("node_id").and_then(Value::as_str) else {
                return;
            };

            // 1. Sync Matter integration so the new node is persisted in Sentinel SQLite
            let Ok(synced) = self.sync_integration_instance(matter_instance_id).await else {
                return;
            };
            let ext_id = format!("matter:{node_id}");
            let Some(res) = synced.into_iter().find(|r| r.external_id == ext_id) else {
                return;
            };

            // 2. Persist authoritative name, room (`sentinel_room_name`), and Matter QR backup
            let _ = self
                .store
                .set_resource_metadata_key(
                    res.id,
                    "matter_setup_code".into(),
                    Some(json!(pairing_code)),
                )
                .await;

            if let Some(ref room) = desired_room {
                let _ = self
                    .store
                    .set_resource_metadata_key(res.id, "sentinel_room_cleared".into(), None)
                    .await;
                let _ = self
                    .store
                    .set_resource_metadata_key(
                        res.id,
                        "sentinel_room_name".into(),
                        Some(json!(room)),
                    )
                    .await;
                let _ = self
                    .store
                    .set_resource_metadata_key(res.id, "room_name".into(), Some(json!(room)))
                    .await;
                let _ = self
                    .store
                    .update_resource_state(res.id, json!({ "room_name": room }), None)
                    .await;
            }

            if let Some(ref name) = desired_name {
                let _ = self
                    .store
                    .upsert_resource_by_external_id(
                        res.integration_instance_id,
                        res.external_id.clone(),
                        name.clone(),
                        res.kind,
                        res.manufacturer.clone(),
                        res.model.clone(),
                        res.firmware_version.clone(),
                        res.health,
                        res.trust_state,
                        res.apple_home_mode,
                        res.capabilities.clone(),
                        res.state.clone(),
                        res.metadata.clone(),
                    )
                    .await;
            }

            if let Ok(updated) = self.store.get_resource(res.id).await {
                self.runtime
                    .record_observed_resource(&updated, None, true)
                    .await;
            }

            // 3. If a target UniFi VLAN override was requested and the device exposes a 12-hex MAC/serial,
            //    move it cleanly onto that VLAN via UniFi Network!
            if let Some(ref net_id) = target_network_id
                && !net_id.trim().is_empty()
                && let Some(serial) = res
                    .metadata
                    .get("serial")
                    .and_then(Value::as_str)
                    .map(|s| {
                        s.chars()
                            .filter(char::is_ascii_hexdigit)
                            .map(|c| c.to_ascii_lowercase())
                            .collect::<String>()
                    })
                    .filter(|s| s.len() == 12)
            {
                let _ = self
                    .move_bulb_to_unifi_vlan(
                        &actor,
                        Some(res.id),
                        Some(serial),
                        None,
                        Some(net_id.clone()),
                        target_network_name,
                        false,
                    )
                    .await;
            }
            return;
        }
    }
}
