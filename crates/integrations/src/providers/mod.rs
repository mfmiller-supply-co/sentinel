pub mod blueair;
pub mod bosch_home_connect;
pub mod ecobee;
pub mod ev_vehicle;
pub mod frigidaire;
pub mod hatch_rest;
pub mod home_assistant;
pub mod lg_thinq;
pub mod lifx;
pub mod locks_garage;
pub mod media_hub;
pub mod mqtt_bridge;
pub mod philips_hue;
pub mod rtsp_cameras;
pub mod smart_outlets;
pub mod tuya_smart_life;
pub mod unifi_network;

pub use blueair::BlueairProvider;
pub use bosch_home_connect::BoschHomeConnectProvider;
pub use ecobee::EcobeeProvider;
pub use ev_vehicle::EvVehicleProvider;
pub use frigidaire::FrigidaireProvider;
pub use hatch_rest::HatchRestProvider;
pub use home_assistant::HomeAssistantProvider;
pub use lg_thinq::LgThinQProvider;
pub use lifx::{
    DiscoveredLifxBulb, LifxConfig, LifxProvider, ParsedMatterQr, build_set_access_point_packet,
    discover_lifx_bulbs, migrate_lifx_bulb_wifi, parse_matter_qr_payload,
    provision_lifx_softap_wifi,
};
pub use locks_garage::LocksGarageProvider;
pub use media_hub::MediaHubProvider;
pub use mqtt_bridge::MqttBridgeProvider;
pub use philips_hue::{HuePairingResult, PhilipsHueProvider, pair_hue_bridge};
pub use rtsp_cameras::RtspCamerasProvider;
pub use smart_outlets::SmartOutletsProvider;
pub use tuya_smart_life::TuyaSmartLifeProvider;
pub use unifi_network::UniFiNetworkProvider;
