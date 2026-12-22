pub mod contract;
pub mod demo;
pub mod mock;
pub mod providers;

use std::sync::Arc;

pub use contract::{
    CameraClipExport, CameraMediaProvider, CameraTimelineEvent, DetectedObjectBox,
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationRegistry,
    IntegrationResult, MetricValue, NormalizedLanClient, ProviderCommandResult, ProviderEvent,
    StreamEndpoint, StreamSource, TelemetrySample, canonicalize_metric_name, metrics,
};
pub use demo::AlderRidgeDemoProvider;
pub use mock::MockHouseholdProvider;
pub use providers::{
    BlueairProvider, BoschHomeConnectProvider, DiscoveredGoveeLight, DiscoveredLifxBulb,
    EcobeeProvider, EvVehicleProvider, FrigidaireProvider, GoveeConfig, GoveeProvider,
    HatchRestProvider, HomeAssistantProvider, HuePairingResult, LOCAL_STATION_PREF_KEY,
    LgThinQProvider, LifxConfig, LifxProvider, LocalWeatherStationReading, LocksGarageProvider,
    MatterBleBridgeInfo, MatterConfig, MatterNodeSummary, MatterProvider, MatterSidecarHealth,
    MediaHubProvider, MqttBridgeProvider, ParsedMatterQr, PersistedLocalStation,
    PhilipsHueProvider, RadarFieldPoint, RadarFieldResponse, RadarFrame, RtspCamerasProvider,
    SmartOutletsProvider, TuyaSmartLifeProvider, UniFiNetworkProvider, WeatherAirQuality,
    WeatherAlertItem, WeatherCurrentConditions, WeatherDailyPoint, WeatherForecastResponse,
    WeatherHourlyPoint, WeatherMinutelyPoint, WeatherProvider, WeatherRadarMetaResponse,
    build_set_access_point_packet, discover_govee_lights, discover_lifx_bulbs,
    is_likely_govee_lan_client, is_safe_rv_path, migrate_lifx_bulb_wifi, pair_hue_bridge,
    parse_matter_qr_payload, parse_mqtt_payload_to_state_patch, provision_lifx_softap_wifi,
};

/// Register all built-in integration providers into `registry`.
/// Note: `UniFiProtectProvider` lives in `sentinel-integration-protect` and is registered separately.
pub fn register_builtin_providers(registry: &mut IntegrationRegistry, include_demo: bool) {
    if include_demo {
        registry.register(Arc::new(AlderRidgeDemoProvider::default()));
        registry.register(Arc::new(MockHouseholdProvider::default()));
    }
    registry.register(Arc::new(UniFiNetworkProvider::new()));
    registry.register(Arc::new(EcobeeProvider::new()));
    registry.register(Arc::new(PhilipsHueProvider::new()));
    registry.register(Arc::new(LifxProvider::new()));
    registry.register(Arc::new(GoveeProvider::new()));
    registry.register(Arc::new(MatterProvider::new()));
    registry.register(Arc::new(HatchRestProvider::new()));
    registry.register(Arc::new(RtspCamerasProvider::new()));
    registry.register(Arc::new(SmartOutletsProvider::new()));
    registry.register(Arc::new(TuyaSmartLifeProvider::new()));
    registry.register(Arc::new(MqttBridgeProvider::new()));
    registry.register(Arc::new(WeatherProvider::new()));
    registry.register(Arc::new(BlueairProvider::new()));
    registry.register(Arc::new(BoschHomeConnectProvider::new()));
    registry.register(Arc::new(EvVehicleProvider::new()));
    registry.register(Arc::new(FrigidaireProvider::new()));
    registry.register(Arc::new(HomeAssistantProvider::new()));
    registry.register(Arc::new(LgThinQProvider::new()));
    registry.register(Arc::new(LocksGarageProvider::new()));
    registry.register(Arc::new(MediaHubProvider::new()));
}
