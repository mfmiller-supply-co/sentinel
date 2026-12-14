use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AutomationDefinition, AutomationId, AutomationRun, AutomationRunStatus,
    AutomationStatsSummary, CapabilityKind, CommandRequest, CorrelationId, DomainError,
    DomainEvent, DomainResult, DryRunResult, LiveResourceState, MetricValue, NormalizedLanClient,
    PermissionScope, Relationship, RelationshipId, RelationshipKind, Resource, ResourceId,
    RuntimeIntrospection, Space, SpaceId, SpaceKind, TelemetrySample, canonicalize_metric_name,
};
use sentinel_homekit::{HomeKitMediaDelegate, HomeKitStatus};
use sentinel_integrations::{CameraClipExport, CameraTimelineEvent, StreamEndpoint};
use sentinel_storage::{
    AuditRecord, HomeKitPairingRecord, HomeKitPublishedAccessory, TelemetryPointRow,
    TelemetrySeriesQuery,
};

use crate::runtime_state::ArchitectureTopology;

use super::{AppService, map_storage, require_scope};

impl AppService {
    pub async fn list_resources(&self, actor: &ActorContext) -> DomainResult<Vec<Resource>> {
        require_scope(actor, PermissionScope::Observe)?;
        let all = self.store.list_resources().await.map_err(map_storage)?;
        self.filter_resources_for_actor(actor, all).await
    }

    pub async fn get_resource(
        &self,
        actor: &ActorContext,
        id: ResourceId,
    ) -> DomainResult<Resource> {
        require_scope(actor, PermissionScope::Observe)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let kind_str = serde_json::to_value(res.kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));
        let dec = self
            .evaluate_access_for_actor(
                actor,
                "resource",
                Some(res.id.to_string()),
                kind_str,
                "view",
                true,
            )
            .await?;
        if !dec.allowed {
            return Err(DomainError::Forbidden(dec.reason));
        }
        Ok(res)
    }

    /// Warm in-memory live state query (no SQLite read required).
    pub async fn list_live_states(
        &self,
        actor: &ActorContext,
        filter_ids: &[ResourceId],
    ) -> DomainResult<Vec<LiveResourceState>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.runtime.snapshot_live_states(filter_ids).await)
    }

    pub async fn fetch_resource_snapshot(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        lens_id: Option<&str>,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let kind_str = serde_json::to_value(res.kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));
        let dec = self
            .evaluate_access_for_actor(
                actor,
                "resource",
                Some(res.id.to_string()),
                kind_str,
                "view",
                true,
            )
            .await?;
        if !dec.allowed {
            return Err(DomainError::Forbidden(dec.reason));
        }
        if !res.has_capability(CapabilityKind::Streamable) {
            return Err(DomainError::CapabilityMissing("streamable".into()));
        }
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        let lens = lens_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("main");
        let bytes = media
            .fetch_snapshot(inst.id, &cfg, &res.external_id, lens)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(bytes)
    }

    pub async fn fetch_resource_snapshot_lens(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        package_lens: bool,
    ) -> DomainResult<Vec<u8>> {
        self.fetch_resource_snapshot(
            actor,
            id,
            Some(if package_lens { "package" } else { "main" }),
        )
        .await
    }

    pub async fn provision_resource_stream(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        lens_id: Option<&str>,
        quality: Option<&str>,
    ) -> DomainResult<StreamEndpoint> {
        require_scope(actor, PermissionScope::Security)?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        if !res.has_capability(CapabilityKind::Streamable) {
            return Err(DomainError::CapabilityMissing("streamable".into()));
        }
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        let lens = lens_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("main");
        let qual = quality
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("high");
        let ep = media
            .provision_stream(inst.id, &cfg, &res.external_id, lens, qual)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(ep)
    }

    pub async fn resolve_resource_stream_url(
        &self,
        actor: &ActorContext,
        id: ResourceId,
    ) -> DomainResult<String> {
        self.resolve_resource_stream_url_lens(actor, id, false)
            .await
    }

    pub async fn resolve_resource_stream_url_lens(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        package_lens: bool,
    ) -> DomainResult<String> {
        let ep = self
            .provision_resource_stream(
                actor,
                id,
                Some(if package_lens { "package" } else { "main" }),
                Some("high"),
            )
            .await?;
        Ok(ep
            .source
            .rtsp_url()
            .unwrap_or_else(|| ep.source.url())
            .to_string())
    }

    pub async fn list_camera_timeline(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        start_ms: i64,
        end_ms: i64,
    ) -> DomainResult<Vec<CameraTimelineEvent>> {
        require_scope(actor, PermissionScope::Security)?;
        if end_ms <= start_ms || end_ms - start_ms > 7 * 24 * 60 * 60 * 1000 {
            return Err(DomainError::Validation(
                "timeline window must be positive and at most 7 days".into(),
            ));
        }
        let start = DateTime::from_timestamp_millis(start_ms)
            .ok_or_else(|| DomainError::Validation("invalid start timestamp".into()))?;
        let end = DateTime::from_timestamp_millis(end_ms)
            .ok_or_else(|| DomainError::Validation("invalid end timestamp".into()))?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        media
            .list_camera_timeline(inst.id, &cfg, &res.external_id, start, end)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn fetch_resource_snapshot_at(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        lens_id: Option<&str>,
        ts_ms: i64,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        let ts = DateTime::from_timestamp_millis(ts_ms)
            .ok_or_else(|| DomainError::Validation("invalid snapshot timestamp".into()))?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        let lens = lens_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("main");
        let bytes = media
            .fetch_snapshot_at(inst.id, &cfg, &res.external_id, lens, ts)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(bytes)
    }

    pub async fn fetch_camera_event_thumbnail(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        event_id: &str,
    ) -> DomainResult<Vec<u8>> {
        require_scope(actor, PermissionScope::Security)?;
        if event_id.trim().is_empty()
            || !event_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(DomainError::Validation("invalid event_id".into()));
        }
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        media
            .fetch_event_thumbnail(inst.id, &cfg, &res.external_id, event_id)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))
    }

    pub async fn export_camera_clip(
        &self,
        actor: &ActorContext,
        id: ResourceId,
        start_ms: i64,
        end_ms: i64,
    ) -> DomainResult<CameraClipExport> {
        require_scope(actor, PermissionScope::Security)?;
        // Cap individual clip playback window to 5 minutes so export & Range scrubbing stay fast
        if end_ms <= start_ms || end_ms - start_ms > 5 * 60 * 1000 {
            return Err(DomainError::Validation(
                "clip window must be positive and at most 5 minutes".into(),
            ));
        }
        let start = DateTime::from_timestamp_millis(start_ms)
            .ok_or_else(|| DomainError::Validation("invalid start timestamp".into()))?;
        let end = DateTime::from_timestamp_millis(end_ms)
            .ok_or_else(|| DomainError::Validation("invalid end timestamp".into()))?;
        let res = self.store.get_resource(id).await.map_err(map_storage)?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await
            .map_err(map_storage)?;
        let provider = self
            .registry
            .get(&inst.provider_key)
            .ok_or_else(|| DomainError::IntegrationUnavailable(inst.provider_key.clone()))?;
        let media = provider.as_media_provider().ok_or_else(|| {
            DomainError::CapabilityMissing(format!(
                "provider '{}' does not support camera media",
                inst.provider_key
            ))
        })?;
        let clip = media
            .export_camera_clip(inst.id, &cfg, &res.external_id, start, end)
            .await
            .map_err(|e| DomainError::IntegrationUnavailable(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(clip)
    }

    pub async fn list_spaces(&self, actor: &ActorContext) -> DomainResult<Vec<Space>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_spaces().await.map_err(map_storage)
    }

    pub async fn create_space(
        &self,
        actor: &ActorContext,
        name: String,
        kind: SpaceKind,
        parent_id: Option<SpaceId>,
        description: Option<String>,
    ) -> DomainResult<Space> {
        require_scope(actor, PermissionScope::Admin)?;
        if name.trim().is_empty() {
            return Err(DomainError::Validation("space name cannot be empty".into()));
        }
        let now = Utc::now();
        let space = Space {
            id: SpaceId::new(),
            name: name.trim().to_string(),
            kind,
            parent_id,
            description,
            metadata: BTreeMap::new(),
            created_at: now,
            updated_at: now,
        };
        self.store.create_space(space).await.map_err(map_storage)
    }

    pub async fn list_relationships(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<Relationship>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_relationships().await.map_err(map_storage)
    }

    pub async fn create_relationship(
        &self,
        actor: &ActorContext,
        source_id: String,
        target_id: String,
        kind: RelationshipKind,
    ) -> DomainResult<Relationship> {
        require_scope(actor, PermissionScope::Admin)?;
        let rel = Relationship {
            id: RelationshipId::new(),
            source_id,
            target_id,
            kind,
            metadata: BTreeMap::new(),
            created_at: Utc::now(),
        };
        self.store
            .upsert_relationship(rel)
            .await
            .map_err(map_storage)
    }

    pub async fn list_events(
        &self,
        actor: &ActorContext,
        resource_id: Option<ResourceId>,
        correlation_id: Option<CorrelationId>,
        limit: i64,
    ) -> DomainResult<Vec<DomainEvent>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_events(resource_id, correlation_id, limit)
            .await
            .map_err(map_storage)
    }

    pub async fn list_audit_records(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<AuditRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_audit_records(limit)
            .await
            .map_err(map_storage)
    }

    pub async fn list_automations(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AutomationDefinition>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store.list_automations().await.map_err(map_storage)
    }

    pub async fn save_automation(
        &self,
        actor: &ActorContext,
        def: AutomationDefinition,
    ) -> DomainResult<AutomationDefinition> {
        require_scope(actor, PermissionScope::Admin)?;
        let dry = self.automations.dry_run(&def, self).await;
        if !dry.valid {
            let msg = dry
                .issues
                .into_iter()
                .map(|i| i.message)
                .collect::<Vec<_>>()
                .join("; ");
            return Err(DomainError::Validation(msg));
        }
        let saved = self
            .store
            .upsert_automation(&def)
            .await
            .map_err(map_storage)?;
        if let Ok(all) = self.store.list_automations().await {
            self.runtime
                .set_cached_enabled_automations(all.into_iter().filter(|a| a.enabled).count());
        }
        self.record_audit(
            actor,
            "automation.save",
            "automation",
            Some(saved.id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"name": saved.name, "enabled": saved.enabled}),
        )
        .await;
        Ok(saved)
    }

    pub async fn delete_automation(
        &self,
        actor: &ActorContext,
        id: AutomationId,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .delete_automation(id)
            .await
            .map_err(map_storage)?;
        if let Ok(all) = self.store.list_automations().await {
            self.runtime
                .set_cached_enabled_automations(all.into_iter().filter(|a| a.enabled).count());
        }
        self.record_audit(
            actor,
            "automation.delete",
            "automation",
            Some(id.to_string()),
            "succeeded",
            CorrelationId::new(),
            json!({"automation_id": id}),
        )
        .await;
        Ok(())
    }

    pub async fn dry_run_automation(
        &self,
        actor: &ActorContext,
        def: &AutomationDefinition,
    ) -> DomainResult<DryRunResult> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.automations.dry_run(def, self).await)
    }

    pub async fn list_automation_runs(
        &self,
        actor: &ActorContext,
        limit: i64,
    ) -> DomainResult<Vec<AutomationRun>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_automation_runs(limit)
            .await
            .map_err(map_storage)
    }

    pub async fn homekit_status(&self, actor: &ActorContext) -> DomainResult<HomeKitStatus> {
        require_scope(actor, PermissionScope::Observe)?;
        self.homekit
            .status()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))
    }

    pub async fn homekit_pairings(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HomeKitPairingRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_homekit_pairings()
            .await
            .map_err(map_storage)
    }

    pub async fn homekit_published(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<HomeKitPublishedAccessory>> {
        require_scope(actor, PermissionScope::Observe)?;
        self.store
            .list_homekit_published()
            .await
            .map_err(map_storage)
    }

    pub async fn remove_homekit_pairing(
        &self,
        actor: &ActorContext,
        controller_id: String,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store
            .remove_homekit_pairing(controller_id)
            .await
            .map_err(map_storage)?;
        self.homekit.refresh_mdns().await;
        Ok(())
    }

    pub async fn runtime_introspection(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<RuntimeIntrospection> {
        require_scope(actor, PermissionScope::Observe)?;
        let defs = self.store.list_automations().await.map_err(map_storage)?;
        let runs = self
            .store
            .list_automation_runs(100)
            .await
            .map_err(map_storage)?;
        let stats = AutomationStatsSummary {
            total_defined: defs.len(),
            enabled: defs.iter().filter(|d| d.enabled).count(),
            recent_succeeded: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Succeeded)
                .count(),
            recent_failed: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Failed)
                .count(),
            recent_skipped: runs
                .iter()
                .filter(|r| r.status == AutomationRunStatus::Skipped)
                .count(),
        };
        Ok(self.runtime.introspection(stats).await)
    }

    pub async fn ingest_telemetry(
        &self,
        actor: &ActorContext,
        samples: Vec<TelemetrySample>,
    ) -> DomainResult<Vec<String>> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to ingest telemetry".into(),
            ));
        }
        if samples.len() > 500 {
            return Err(DomainError::Validation(
                "at most 500 telemetry samples may be ingested per request".into(),
            ));
        }
        if samples.is_empty() {
            return Ok(Vec::new());
        }

        let mut normalized = Vec::with_capacity(samples.len());
        let mut ids = Vec::with_capacity(samples.len());
        for mut s in samples {
            let metric = canonicalize_metric_name(&s.metric).into_owned();
            if metric.trim().is_empty() {
                return Err(DomainError::Validation(
                    "telemetry sample metric cannot be empty".into(),
                ));
            }
            if let MetricValue::Number(v) = s.value
                && !v.is_finite()
            {
                return Err(DomainError::Validation(format!(
                    "telemetry metric '{metric}' value must be finite"
                )));
            }
            if s.id.trim().is_empty() {
                s.id = Uuid::now_v7().to_string();
            }
            if s.provider_key.trim().is_empty() {
                s.provider_key = "external".to_string();
            }
            if s.resolution.trim().is_empty() {
                s.resolution = "raw".to_string();
            }
            s.metric = metric;
            ids.push(s.id.clone());
            normalized.push(s);
        }

        self.store
            .insert_telemetry_batch(normalized.clone())
            .await
            .map_err(map_storage)?;
        self.runtime.record_persisted_telemetry_observed(normalized);
        Ok(ids)
    }

    pub async fn query_telemetry_series(
        &self,
        actor: &ActorContext,
        query: TelemetrySeriesQuery,
    ) -> DomainResult<Vec<TelemetryPointRow>> {
        require_scope(actor, PermissionScope::Observe)?;
        if query.from > query.to {
            return Err(DomainError::Validation(
                "telemetry query 'from' must be <= 'to'".into(),
            ));
        }
        self.store
            .query_telemetry_series(query)
            .await
            .map_err(map_storage)
    }

    pub async fn list_lan_clients(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<NormalizedLanClient>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.runtime.list_lan_clients())
    }

    pub async fn architecture_topology(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<ArchitectureTopology> {
        require_scope(actor, PermissionScope::Observe)?;
        if !self.runtime.is_cache_hydrated() {
            let _ = self.hydrate_live_state().await;
        }
        Ok(self
            .runtime
            .architecture_snapshot(
                &self.registry,
                self.commands.len(),
                self.events.receiver_count(),
            )
            .await)
    }
}

#[async_trait::async_trait]
impl HomeKitMediaDelegate for AppService {
    async fn fetch_snapshot(&self, resource_id: ResourceId) -> anyhow::Result<Vec<u8>> {
        self.fetch_snapshot_for_lens(resource_id, "main").await
    }

    async fn fetch_snapshot_for_lens(
        &self,
        resource_id: ResourceId,
        lens_id: &str,
    ) -> anyhow::Result<Vec<u8>> {
        let res = self.store.get_resource(resource_id).await?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await?;
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            anyhow::anyhow!("integration provider {} unavailable", inst.provider_key)
        })?;
        let media = provider.as_media_provider().ok_or_else(|| {
            anyhow::anyhow!(
                "integration provider {} does not support camera media",
                inst.provider_key
            )
        })?;
        let bytes = media
            .fetch_snapshot(inst.id, &cfg, &res.external_id, lens_id)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(bytes)
    }

    async fn resolve_stream_url(&self, resource_id: ResourceId) -> anyhow::Result<String> {
        let ep = self.resolve_stream_endpoint(resource_id, "main").await?;
        ep.source
            .rtsp_url()
            .map(str::to_string)
            .ok_or_else(|| anyhow::anyhow!("stream endpoint does not provide an RTSP URL"))
    }

    async fn resolve_stream_endpoint(
        &self,
        resource_id: ResourceId,
        lens_id: &str,
    ) -> anyhow::Result<StreamEndpoint> {
        let res = self.store.get_resource(resource_id).await?;
        let (inst, cfg) = self
            .store
            .get_integration_decrypted_config(res.integration_instance_id)
            .await?;
        let provider = self.registry.get(&inst.provider_key).ok_or_else(|| {
            anyhow::anyhow!("integration provider {} unavailable", inst.provider_key)
        })?;
        let media = provider.as_media_provider().ok_or_else(|| {
            anyhow::anyhow!(
                "integration provider {} does not support camera media",
                inst.provider_key
            )
        })?;
        let ep = media
            .provision_stream(inst.id, &cfg, &res.external_id, lens_id, "high")
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        self.runtime.record_media_activity(&inst.provider_key);
        Ok(ep)
    }

    async fn execute_characteristic_command(
        &self,
        resource_id: ResourceId,
        command_name: &str,
        input: Value,
    ) -> anyhow::Result<()> {
        let actor = ActorContext::system("homekit-bridge");
        let req = CommandRequest {
            command_name: command_name.to_string(),
            resource_id: Some(resource_id),
            input,
            idempotency_key: None,
            confirmation_token: None,
            deadline_ms: Some(10_000),
            correlation_id: CorrelationId::new(),
        };
        let _ = self
            .execute_command(&actor, req)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(())
    }
}
