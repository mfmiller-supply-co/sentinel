pub mod blueair;
pub mod bosch_home_connect;
pub mod ecobee;
pub mod ev_vehicle;
pub mod frigidaire;
pub mod govee;
pub mod hatch_rest;
pub mod home_assistant;
pub mod lg_thinq;
pub mod lifx;
pub mod locks_garage;
pub mod matter;
pub mod media_hub;
pub mod mqtt_bridge;
pub mod philips_hue;
pub mod rtsp_cameras;
pub mod smart_outlets;
pub mod tuya_smart_life;
pub mod unifi_network;
pub mod weather;
pub mod weather_radar;

pub use blueair::BlueairProvider;
pub use bosch_home_connect::BoschHomeConnectProvider;
pub use ecobee::EcobeeProvider;
pub use ev_vehicle::EvVehicleProvider;
pub use frigidaire::FrigidaireProvider;
pub use govee::{
    DiscoveredGoveeLight, GoveeConfig, GoveeProvider, discover_govee_lights,
    is_likely_govee_lan_client,
};
pub use hatch_rest::HatchRestProvider;
pub use home_assistant::HomeAssistantProvider;
pub use lg_thinq::LgThinQProvider;
pub use lifx::{
    DiscoveredLifxBulb, LifxConfig, LifxProvider, ParsedMatterQr, build_set_access_point_packet,
    discover_lifx_bulbs, migrate_lifx_bulb_wifi, parse_matter_qr_payload,
    provision_lifx_softap_wifi,
};
pub use locks_garage::LocksGarageProvider;
pub use matter::{
    DEFAULT_MATTER_SIDECAR_URL, MatterBleBridgeInfo, MatterConfig, MatterNodeSummary,
    MatterProvider, MatterSidecarHealth,
};
pub use media_hub::MediaHubProvider;
pub use mqtt_bridge::{MqttBridgeProvider, parse_mqtt_payload_to_state_patch};
pub use philips_hue::{HuePairingResult, PhilipsHueProvider, pair_hue_bridge};
pub use rtsp_cameras::RtspCamerasProvider;
pub use smart_outlets::SmartOutletsProvider;
pub use tuya_smart_life::TuyaSmartLifeProvider;
pub use unifi_network::UniFiNetworkProvider;
pub use weather::{
    LOCAL_STATION_PREF_KEY, LocalWeatherStationReading, PersistedLocalStation, WeatherAirQuality,
    WeatherCurrentConditions, WeatherDailyPoint, WeatherForecastResponse, WeatherHourlyPoint,
    WeatherMinutelyPoint, WeatherProvider,
};
pub use weather_radar::{
    RadarFieldPoint, RadarFieldResponse, RadarFrame, WeatherAlertItem, WeatherRadarMetaResponse,
    is_safe_rv_path,
};
