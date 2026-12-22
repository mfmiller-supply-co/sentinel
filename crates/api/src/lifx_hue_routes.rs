use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, Method};
use serde::Deserialize;
use serde_json::Value;

use sentinel_core::{IntegrationInstance, ResourceId};

use crate::{ApiError, ApiState, ConnectUniFiNetworkFromProtectRequest, authenticate};

#[derive(Debug, Deserialize)]
pub(crate) struct ParseMatterQrRequest {
    raw: String,
}

pub(crate) async fn parse_lifx_matter_qr(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ParseMatterQrRequest>,
) -> Result<Json<sentinel_application::ParsedMatterQr>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(sentinel_application::parse_matter_qr_payload(
        &req.raw,
    )))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct DiscoverLifxRequest {
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
}

pub(crate) async fn discover_lifx_bulbs_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<DiscoverLifxRequest>>,
) -> Result<Json<Vec<sentinel_application::DiscoveredLifxBulb>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let bulbs = state
        .app
        .discover_lifx_bulbs(&actor, req.target_ips, req.scan_subnets)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(bulbs))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ConnectLifxRequest {
    name: Option<String>,
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
    bulb_matter_codes: std::collections::BTreeMap<String, String>,
}

pub(crate) async fn connect_lifx_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ConnectLifxRequest>>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let inst = state
        .app
        .connect_lifx_integration(
            &actor,
            req.name,
            req.target_ips,
            req.scan_subnets,
            req.bulb_matter_codes,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct DiscoverGoveeRequest {
    api_key: Option<String>,
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
}

pub(crate) async fn discover_govee_lights_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<DiscoverGoveeRequest>>,
) -> Result<Json<Vec<sentinel_application::DiscoveredGoveeLight>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let lights = state
        .app
        .discover_govee_lights(&actor, req.api_key, req.target_ips, req.scan_subnets)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(lights))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ConnectGoveeRequest {
    name: Option<String>,
    api_key: Option<String>,
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
}

pub(crate) async fn connect_govee_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ConnectGoveeRequest>>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let inst = state
        .app
        .connect_govee_integration(
            &actor,
            req.name,
            req.api_key,
            req.target_ips,
            req.scan_subnets,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ConfigureLifxBulbRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    ip: Option<String>,
    name: Option<String>,
    room_name: Option<String>,
    matter_code: Option<String>,
    identify: bool,
    clear_room: bool,
}

pub(crate) async fn configure_lifx_bulb_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ConfigureLifxBulbRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .configure_lifx_bulb(
            &actor,
            req.resource_id,
            req.serial,
            req.ip,
            req.name,
            req.room_name,
            req.matter_code,
            req.identify,
            req.clear_room,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ProvisionLifxWifiRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    bulb_ip: Option<String>,
    bulb_ap_ip: Option<String>,
    ssid: String,
    password: Option<String>,
    security: u8,
    target_subnet: Option<String>,
}

pub(crate) async fn provision_lifx_wifi_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ProvisionLifxWifiRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let ip = req.bulb_ip.or(req.bulb_ap_ip);
    let out = state
        .app
        .migrate_lifx_bulb_wifi(
            &actor,
            req.resource_id,
            req.serial,
            ip,
            req.ssid,
            req.password,
            req.security,
            req.target_subnet,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

pub(crate) async fn get_lifx_wifi_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .get_lifx_wifi_profile(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub(crate) struct SaveLifxWifiProfileRequest {
    ssid: String,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    target_subnet: Option<String>,
}

pub(crate) async fn save_lifx_wifi_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveLifxWifiProfileRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .save_lifx_wifi_profile(&actor, req.ssid, req.password, req.target_subnet)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct MoveLifxBulbVlanRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    mac: Option<String>,
    network_id: Option<String>,
    network_name: Option<String>,
    clear: bool,
}

pub(crate) async fn move_lifx_bulb_vlan_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<MoveLifxBulbVlanRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .move_bulb_to_unifi_vlan(
            &actor,
            req.resource_id,
            req.serial,
            req.mac,
            req.network_id,
            req.network_name,
            req.clear,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    // Kick off non-blocking background DHCP + IP reconciliation so the button returns in ~1.5s
    if let Some(unifi_id) = out
        .get("unifi_instance_id")
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
    {
        let lifx_id = out
            .get("lifx_instance_id")
            .and_then(Value::as_str)
            .and_then(|s| s.parse().ok());
        let target_ext = out
            .get("target_light_ext")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let prev_ip = out
            .get("previous_ip")
            .and_then(Value::as_str)
            .map(str::to_string);
        let app = state.app.clone();
        tokio::spawn(async move {
            app.reconcile_lifx_vlan_move(unifi_id, lifx_id, target_ext, prev_ip)
                .await;
        });
    }

    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub(crate) struct ConfigureHueBulbRequest {
    resource_id: ResourceId,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    room_name: Option<String>,
    #[serde(default)]
    identify: bool,
    #[serde(default)]
    clear_room: bool,
}

pub(crate) async fn configure_hue_bulb_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ConfigureHueBulbRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .configure_hue_bulb(
            &actor,
            req.resource_id,
            req.name,
            req.room_name,
            req.identify,
            req.clear_room,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

pub(crate) async fn connect_unifi_network_from_protect(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ConnectUniFiNetworkFromProtectRequest>>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let inst = state
        .app
        .connect_unifi_network_from_protect(&actor, req.name, req.site)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}
