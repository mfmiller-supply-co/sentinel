use serde_json::Value;

use sentinel_core::{
    ActorContext, DomainError, DomainResult, IntegrationInstance, IntegrationInstanceId,
    PermissionScope,
};
use sentinel_integrations::{
    LOCAL_STATION_PREF_KEY, PersistedLocalStation, RadarFieldResponse, WeatherForecastResponse,
    WeatherRadarMetaResponse, providers::weather::WeatherConfig,
};

use super::{AppService, map_storage, require_scope};

impl AppService {
    /// Ensures a default enabled `"weather"` integration instance exists in SQLite when
    /// `WeatherProvider` is registered so fresh and upgraded installs immediately poll
    /// outdoor weather telemetry into the Telemetry Bus without manual setup.
    pub async fn ensure_default_weather_integration(
        &self,
    ) -> DomainResult<Option<IntegrationInstance>> {
        if self.registry.get("weather").is_none() {
            return Ok(None);
        }
        let existing = self.store.list_integrations().await.map_err(map_storage)?;
        if let Some(found) = existing.into_iter().find(|i| i.provider_key == "weather") {
            return Ok(Some(found));
        }

        let mut cfg = WeatherConfig::default();
        // Prefer home_location preference if set and env overrides weren't explicitly provided
        let has_env_lat = std::env::var("SENTINEL_WEATHER_LAT")
            .ok()
            .is_some_and(|s| !s.trim().is_empty());
        let has_env_lon = std::env::var("SENTINEL_WEATHER_LON")
            .ok()
            .is_some_and(|s| !s.trim().is_empty());
        if (!has_env_lat || !has_env_lon)
            && let Ok(Some(loc)) = self.store.get_preference("home_location").await
        {
            if !has_env_lat
                && let Some(lat) = loc.get("latitude").and_then(Value::as_f64)
                && lat.is_finite()
                && (-90.0..=90.0).contains(&lat)
            {
                cfg.latitude = lat;
            }
            if !has_env_lon
                && let Some(lon) = loc.get("longitude").and_then(Value::as_f64)
                && lon.is_finite()
                && (-180.0..=180.0).contains(&lon)
            {
                cfg.longitude = lon;
            }
        }

        let cfg_val =
            serde_json::to_value(&cfg).map_err(|e| DomainError::Internal(e.to_string()))?;
        let inst = self
            .store
            .create_integration(
                IntegrationInstanceId::new(),
                "weather".to_string(),
                "Outdoor Weather".to_string(),
                true,
                cfg_val,
            )
            .await
            .map_err(map_storage)?;

        if let Ok(all) = self.store.list_integrations().await {
            self.runtime.set_cached_integrations(all);
        }
        Ok(Some(inst))
    }

    pub async fn weather_forecast(
        &self,
        actor: &ActorContext,
        lat: f64,
        lon: f64,
        use_local_station: bool,
    ) -> DomainResult<WeatherForecastResponse> {
        require_scope(actor, PermissionScope::Observe)?;
        if !lat.is_finite()
            || !lon.is_finite()
            || !(-90.0..=90.0).contains(&lat)
            || !(-180.0..=180.0).contains(&lon)
        {
            return Err(DomainError::Validation(
                "Invalid latitude/longitude coordinates".into(),
            ));
        }

        let persisted = self
            .store
            .get_preference(LOCAL_STATION_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<PersistedLocalStation>(v).ok());

        let resources = self.list_resources(actor).await.unwrap_or_default();
        self.weather
            .get_forecast(lat, lon, persisted, &resources, use_local_station)
            .await
            .map_err(DomainError::IntegrationUnavailable)
    }

    pub async fn weather_ingest_station(
        &self,
        actor: &ActorContext,
        content_type: &str,
        body: &[u8],
    ) -> DomainResult<PersistedLocalStation> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to ingest weather station data".into(),
            ));
        }
        let prev = self
            .store
            .get_preference(LOCAL_STATION_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<PersistedLocalStation>(v).ok());

        let (reading, samples) = self
            .weather
            .ingest_station(content_type, body, prev)
            .await
            .map_err(DomainError::Validation)?;

        let serialized = serde_json::to_value(&reading)
            .map_err(|e| DomainError::Internal(format!("serialize_failed: {e}")))?;
        self.store
            .set_preference(LOCAL_STATION_PREF_KEY.to_string(), serialized)
            .await
            .map_err(map_storage)?;

        if !samples.is_empty() {
            let _ = self.store.insert_telemetry_batch(samples.clone()).await;
            self.runtime.record_persisted_telemetry_observed(samples);
        }

        Ok(reading)
    }

    pub async fn weather_clear_station(&self, actor: &ActorContext) -> DomainResult<()> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "Control or Admin scope required to clear weather station data".into(),
            ));
        }
        self.weather.clear_station().await;
        self.store
            .set_preference(LOCAL_STATION_PREF_KEY.to_string(), Value::Null)
            .await
            .map_err(map_storage)?;
        Ok(())
    }

    pub async fn weather_radar_meta(
        &self,
        actor: &ActorContext,
        lat: Option<f64>,
        lon: Option<f64>,
    ) -> DomainResult<WeatherRadarMetaResponse> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.weather.get_radar_meta(lat, lon).await)
    }

    pub async fn weather_radar_warnings(&self, actor: &ActorContext) -> DomainResult<Value> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.weather.get_storm_warnings_geojson().await)
    }

    pub async fn weather_radar_field(
        &self,
        actor: &ActorContext,
        south: f64,
        west: f64,
        north: f64,
        east: f64,
    ) -> DomainResult<RadarFieldResponse> {
        require_scope(actor, PermissionScope::Observe)?;
        if !south.is_finite() || !west.is_finite() || !north.is_finite() || !east.is_finite() {
            return Err(DomainError::Validation("Invalid viewport bounds".into()));
        }
        self.weather
            .get_surface_field(south, west, north, east)
            .await
            .map_err(DomainError::IntegrationUnavailable)
    }

    pub async fn weather_radar_tile_url(
        &self,
        actor: &ActorContext,
        id: &str,
        z: u8,
        x: u32,
        y: u32,
    ) -> DomainResult<Option<String>> {
        require_scope(actor, PermissionScope::Observe)?;
        Ok(self.weather.resolve_rainviewer_tile_url(id, z, x, y).await)
    }
}
