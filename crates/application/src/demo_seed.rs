//! Self-contained, deterministic public Demo Mode seeder for **Alder Ridge House**.
//!
//! Installs the fictional `alder_ridge_demo.stwin` v1.2.0 digital twin bundle,
//! seeds 21 simulated smart-home resources (Hue lighting, Ecobee heat pump, SPAN 200A panel,
//! Dual Powerwall 3, Solar PV, EV charger, Rheem HPWH, Moen Flo, UniFi 2.5G/Wi-Fi 7/Protect,
//! Sentinel PoE Weather Station), populates the 32-circuit House Operations Registry,
//! upcoming filter maintenance tasks, 4 deterministic Flow Studio automations, and 1:1
//! 3D Digital Twin device & asset links — with zero real credentials or personal data.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use chrono::{Duration, Utc};
use serde_json::{Value, json};

use sentinel_core::{
    ALL_ROLE_SECTIONS, ActorContext, ActorId, AutomationAction, AutomationCondition,
    AutomationDefinition, AutomationId, AutomationTrigger, CompareOp, DomainError, DomainEvent,
    DomainResult, HouseAsset, HouseAssetSpecification, HouseCircuit, HouseMaintenanceEntry,
    HouseMaintenanceTask, HouseRelationship, PermissionScope, RelationshipKind, Resource,
    ResourceId, SpaceKind, TransportKind,
};

use crate::service::{AppService, AuthSessionInfo};

pub const DEMO_USERNAME: &str = "demo";
pub const DEMO_DISPLAY_NAME: &str = "Alder Ridge Visitor";

#[derive(Debug, Clone, serde::Serialize)]
pub struct DemoSeedReport {
    pub house_name: String,
    pub stwin_release_id: Option<String>,
    pub resources_seeded: usize,
    pub house_assets_seeded: usize,
    pub circuits_seeded: usize,
    pub maintenance_tasks_seeded: usize,
    pub automations_seeded: usize,
    pub already_seeded: bool,
}

fn map_storage(err: sentinel_storage::StorageError) -> DomainError {
    DomainError::Internal(err.to_string())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            std::fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

/// Resolves the `alder_ridge_demo.stwin` directory from an explicit override, env var,
/// working-directory `./demo/alder_ridge_demo.stwin`, or baked Docker path `/opt/sentinel/demo/alder_ridge_demo.stwin`.
pub fn resolve_demo_stwin_dir(explicit: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = explicit {
        candidates.push(p.to_path_buf());
    }
    if let Ok(env_p) = std::env::var("SENTINEL_DEMO_STWIN_DIR") {
        let trimmed = env_p.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    candidates.push(PathBuf::from("./demo/alder_ridge_demo.stwin"));
    candidates.push(PathBuf::from("/opt/sentinel/demo/alder_ridge_demo.stwin"));
    candidates
        .into_iter()
        .find(|p| p.join("release_manifest.json").is_file() && p.join("graph/scene.json").is_file())
}

/// Resolves the demo camera stills directory (`demo/cameras` or `/opt/sentinel/demo/cameras`).
pub fn resolve_demo_cameras_dir(stwin_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(env_p) = std::env::var("SENTINEL_DEMO_CAMERAS_DIR") {
        let trimmed = env_p.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Some(parent) = stwin_dir.and_then(Path::parent) {
        candidates.push(parent.join("cameras"));
    }
    candidates.push(PathBuf::from("./demo/cameras"));
    candidates.push(PathBuf::from("/opt/sentinel/demo/cameras"));
    candidates.into_iter().find(|p| p.is_dir())
}

/// Installs an `.stwin` release directory into `{data_dir}/twin/releases/{release_id}` and
/// updates `{data_dir}/twin/current.txt` atomically. Returns the installed `release_id`.
pub fn install_stwin_bundle_into_data_dir(
    stwin_src: &Path,
    data_dir: &Path,
) -> DomainResult<String> {
    let manifest_raw =
        std::fs::read_to_string(stwin_src.join("release_manifest.json")).map_err(|e| {
            DomainError::Internal(format!("failed to read demo release_manifest.json: {e}"))
        })?;
    let manifest: Value = serde_json::from_str(&manifest_raw)
        .map_err(|e| DomainError::Internal(format!("invalid demo release_manifest.json: {e}")))?;
    let release_id = manifest
        .get("release_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("stwin_alder_ridge_demo")
        .to_string();

    let twin_root = data_dir.join("twin");
    let target_dir = twin_root.join("releases").join(&release_id);
    if !target_dir.join("graph/scene.json").is_file() {
        copy_dir_recursive(stwin_src, &target_dir).map_err(|e| {
            DomainError::Internal(format!(
                "failed to copy demo .stwin bundle to {}: {e}",
                target_dir.display()
            ))
        })?;
    }
    let pointer = twin_root.join("current.txt");
    std::fs::create_dir_all(&twin_root)
        .map_err(|e| DomainError::Internal(format!("failed to create twin root: {e}")))?;
    std::fs::write(&pointer, format!("{release_id}\n"))
        .map_err(|e| DomainError::Internal(format!("failed to write twin current.txt: {e}")))?;
    Ok(release_id)
}

impl AppService {
    /// Builds a read-safe sandbox `ActorContext` & `AuthSessionInfo` for `SENTINEL_DEMO_MODE=1`.
    /// Visitors enter Alder Ridge House directly with zero login wall, while the API's
    /// `demo_sandbox_guard` middleware blocks all unsafe administrative/external mutations.
    pub async fn demo_sandbox_actor_and_session(
        &self,
    ) -> DomainResult<(ActorContext, AuthSessionInfo)> {
        let user = self
            .store()
            .find_admin_user(DEMO_USERNAME.to_string())
            .await
            .map_err(map_storage)?;
        let user_id = user.as_ref().map(|u| u.id).unwrap_or_else(ActorId::new);
        let display_name = user
            .as_ref()
            .and_then(|u| u.display_name.clone())
            .unwrap_or_else(|| DEMO_DISPLAY_NAME.to_string());
        let scopes: Vec<PermissionScope> = PermissionScope::all().into_iter().collect();
        let allowed_sections: Vec<String> =
            ALL_ROLE_SECTIONS.iter().map(|s| (*s).to_string()).collect();

        let actor = ActorContext {
            actor_id: user_id,
            label: DEMO_USERNAME.to_string(),
            transport: TransportKind::HttpApi,
            scopes: scopes.iter().copied().collect(),
            role_id: Some("demo".to_string()),
            device_id: None,
            client_ip: None,
        };
        let session = AuthSessionInfo {
            user_id,
            username: DEMO_USERNAME.to_string(),
            display_name: Some(display_name),
            avatar_data_url: None,
            csrf_token: "alder-ridge-demo-sandbox".to_string(),
            scopes,
            expires_at: Utc::now() + Duration::hours(24),
            role_id: "demo".to_string(),
            role_name: "Demo Sandbox".to_string(),
            role_color: "accent".to_string(),
            allowed_sections,
            real_role_id: "demo".to_string(),
            real_role_name: "Demo Sandbox".to_string(),
            can_impersonate: false,
            impersonating_role_id: None,
            impersonating_role_name: None,
        };
        Ok((actor, session))
    }

    /// Idempotently seeds the complete **Alder Ridge House** public sandbox:
    /// - Installs `alder_ridge_demo.stwin` v1.2.0 into `{data_dir}/twin/`
    /// - Ensures the sandbox `demo` user & household profile exist
    /// - Seeds 21 live simulated smart-home resources + 1:1 3D twin pins
    /// - Seeds House Operations Registry (14 core assets, 32-circuit SPAN panel, relationships,
    ///   upcoming filter tasks, and recent service history)
    /// - Seeds 4 Flow Studio automations and synthetic camera smart detections for 3D Replay
    pub async fn seed_alder_ridge_demo(
        &self,
        explicit_stwin_dir: Option<&Path>,
    ) -> DomainResult<DemoSeedReport> {
        self.ensure_house_initialized().await?;
        let data_dir = self.store().database().data_dir().to_path_buf();

        // 1. Install `alder_ridge_demo.stwin` release if available
        let stwin_dir = resolve_demo_stwin_dir(explicit_stwin_dir);
        let stwin_release_id = if let Some(ref src) = stwin_dir {
            Some(install_stwin_bundle_into_data_dir(src, &data_dir)?)
        } else {
            None
        };
        let cameras_dir = resolve_demo_cameras_dir(stwin_dir.as_deref());

        // 2. Ensure sandbox `demo` user exists (zero real credentials; public sandbox auto-authenticates)
        if !self.has_admin_user().await? {
            self.bootstrap_admin(DEMO_USERNAME, "alder-ridge-sandbox-demo")
                .await?;
            if let Ok(Some(u)) = self
                .store()
                .find_admin_user(DEMO_USERNAME.to_string())
                .await
            {
                let _ = self
                    .store()
                    .update_admin_user_profile(
                        u.id,
                        DEMO_USERNAME.to_string(),
                        Some(DEMO_DISPLAY_NAME.to_string()),
                        None,
                    )
                    .await;
            }
        }

        // 3. Always refresh key demo preferences (household name, location, local PoE weather station)
        let now = Utc::now();
        let _ = self
            .store()
            .set_preference(
                "household_profile".into(),
                json!({
                    "name": "Alder Ridge House",
                    "tagline": "Interactive Public 3D Digital Twin & Smart-Home Sandbox",
                    "demo_mode": true
                }),
            )
            .await;
        let _ = self
            .store()
            .set_preference("onboarding_completed".into(), json!({ "completed": true }))
            .await;
        let _ = self
            .store()
            .set_preference(
                "home_location".into(),
                json!({
                    "label": "Alder Ridge, WA",
                    "latitude": 48.7519,
                    "longitude": -122.4787,
                    "unit": "F"
                }),
            )
            .await;
        let _ = self
            .store()
            .set_preference(
                "weather.local_station_latest_v1".into(),
                json!({
                    "station_name": "Sentinel PoE Weather Station",
                    "station_type": "sentinel_poe",
                    "observed_at": now.to_rfc3339(),
                    "temp_f": 54.0,
                    "humidity_pct": 62.0,
                    "pressure_inhg": 30.07,
                    "wind_speed_mph": 6.0,
                    "wind_gust_mph": 9.5,
                    "wind_dir_deg": 315.0,
                    "rain_rate_in": 0.0,
                    "rain_daily_in": 0.0,
                    "uv_index": 3.2,
                    "solar_radiation_wm2": 540.0,
                    "pressure_history": [
                        [now.timestamp() - 10800, 30.04],
                        [now.timestamp() - 7200, 30.05],
                        [now.timestamp() - 3600, 30.06],
                        [now.timestamp(), 30.07]
                    ]
                }),
            )
            .await;

        // If already seeded with our Alder Ridge demo integration, hydrate live state and return cleanly
        let existing_integrations = self
            .store()
            .list_integrations()
            .await
            .map_err(map_storage)?;
        if existing_integrations
            .iter()
            .any(|i| i.provider_key == "alder_ridge_demo")
        {
            self.hydrate_live_state().await?;
            let resources = self.store().list_resources().await.map_err(map_storage)?;
            let assets = self
                .store()
                .list_house_assets(None)
                .await
                .map_err(map_storage)?;
            let circuits = self
                .store()
                .list_house_circuits(None)
                .await
                .map_err(map_storage)?;
            let tasks = self
                .store()
                .list_house_maintenance_tasks(None)
                .await
                .map_err(map_storage)?;
            let autos = self.store().list_automations().await.map_err(map_storage)?;
            return Ok(DemoSeedReport {
                house_name: "Alder Ridge House".into(),
                stwin_release_id,
                resources_seeded: resources.len(),
                house_assets_seeded: assets.len(),
                circuits_seeded: circuits.len(),
                maintenance_tasks_seeded: tasks.len(),
                automations_seeded: autos.len(),
                already_seeded: true,
            });
        }

        let sys = ActorContext::system("alder-ridge-demo-seed");

        // 4. Create Spaces aligned 1:1 with `alder_ridge_demo.stwin` rooms
        let house = self
            .create_space(
                &sys,
                "Alder Ridge House".into(),
                SpaceKind::Building,
                None,
                Some("Pacific Northwest Modern Residence — Interactive Public Demo".into()),
            )
            .await?;
        let sp_kitchen = self
            .create_space(
                &sys,
                "Chef's Kitchen".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_great_room = self
            .create_space(
                &sys,
                "Double-Height Great Room".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_dining = self
            .create_space(
                &sys,
                "Dining Room".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_primary = self
            .create_space(
                &sys,
                "Primary Suite".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_loft = self
            .create_space(
                &sys,
                "Gallery Loft & Overlook".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_office = self
            .create_space(
                &sys,
                "Studio Office".into(),
                SpaceKind::Room,
                Some(house.id),
                None,
            )
            .await?;
        let sp_mech = self
            .create_space(
                &sys,
                "Mechanical & Network Room".into(),
                SpaceKind::Network,
                Some(house.id),
                Some("12U UniFi Rack, Air Handler, 80-Gal HPWH, Moen Flo & Filtration".into()),
            )
            .await?;
        let sp_garage = self
            .create_space(
                &sys,
                "2-Car EV Garage".into(),
                SpaceKind::Room,
                Some(house.id),
                Some("SPAN 200A Panel, Dual Powerwall 3, 48A EV Charger & 10G Fiber ONT".into()),
            )
            .await?;
        let sp_exterior = self
            .create_space(
                &sys,
                "Exterior & Cedar Deck".into(),
                SpaceKind::Room,
                Some(house.id),
                Some("Front Entry, Driveway, Cedar Pergola Deck & PoE Weather Station".into()),
            )
            .await?;

        // 5. Create & sync `alder_ridge_demo` integration (21 simulated smart-home resources)
        let config = match cameras_dir {
            Some(dir) => json!({ "cameras_dir": dir.to_string_lossy() }),
            None => json!({}),
        };
        let inst = self
            .create_integration(
                &sys,
                "alder_ridge_demo".into(),
                "Alder Ridge House Sandbox".into(),
                true,
                config,
            )
            .await?;
        let resources = self.sync_integration_instance(inst.id).await?;
        let by_ext: HashMap<String, Resource> = resources
            .iter()
            .cloned()
            .map(|r| (r.external_id.clone(), r))
            .collect();

        // Map every resource into its Space
        for r in &resources {
            let space_id = match r.external_id.as_str() {
                "light.kitchen_island_pendants" => sp_kitchen.id,
                "light.great_room_lamp" | "sensor.great_room_climate" | "net.u7_pro_main" => {
                    sp_great_room.id
                }
                "light.dining_chandelier" => sp_dining.id,
                "climate.main_heat_pump" => sp_primary.id,
                "net.u7_pro_loft" => sp_loft.id,
                "sensor.studio_office_climate" => sp_office.id,
                "net.udm_pro_max"
                | "net.pro_max_24_poe"
                | "appliance.hpwh_80gal"
                | "appliance.water_main_shutoff" => sp_mech.id,
                "energy.span_main_panel" | "energy.powerwall_bank" | "ev.wall_connector" => {
                    sp_garage.id
                }
                _ => sp_exterior.id,
            };
            let _ = self
                .create_relationship(
                    &sys,
                    r.id.to_string(),
                    space_id.to_string(),
                    RelationshipKind::LocatedIn,
                )
                .await;
        }

        // 6. Seed 1:1 `twin_device_pins` mapping simulated resources to exact `.stwin` `ast_*` coordinates
        type DemoPinSpec<'a> = (
            &'a str,
            &'a str,
            [f64; 3],
            &'a str,
            f64,
            f64,
            f64,
            f64,
            f64,
            &'a str,
        );
        let mut pins: Vec<Value> = Vec::new();
        let pin_specs: &[DemoPinSpec<'_>] = &[
            (
                "light.kitchen_island_pendants",
                "ast_kit_pendants",
                [13.35, 6.70, 2.38],
                "fl_ground",
                0.0,
                0.0,
                90.0,
                60.0,
                4.0,
                "ceiling",
            ),
            (
                "light.great_room_lamp",
                "ast_gr_floor_lamp",
                [15.25, 1.15, 1.02],
                "fl_ground",
                0.0,
                0.0,
                90.0,
                60.0,
                4.0,
                "surface",
            ),
            (
                "light.dining_chandelier",
                "ast_din_chandelier",
                [18.55, 8.20, 2.30],
                "fl_ground",
                0.0,
                0.0,
                90.0,
                60.0,
                4.5,
                "ceiling",
            ),
            (
                "light.front_entry_canopy",
                "ast_dec_winter_canopy_lights",
                [12.10, -2.36, 2.86],
                "fl_site",
                180.0,
                0.0,
                90.0,
                60.0,
                5.0,
                "ceiling",
            ),
            (
                "light.pergola_bistro",
                "ast_dec_summer_bistro",
                [16.60, 13.20, 2.86],
                "fl_site",
                0.0,
                0.0,
                90.0,
                60.0,
                6.0,
                "ceiling",
            ),
            (
                "light.roofline_accent",
                "ast_dec_winter_eaves",
                [7.60, -0.78, 5.96],
                "fl_site",
                180.0,
                0.0,
                90.0,
                60.0,
                8.0,
                "wall",
            ),
            (
                "climate.main_heat_pump",
                "ast_pbed_thermostat",
                [6.42, 3.60, 4.60],
                "fl_upper",
                90.0,
                0.0,
                90.0,
                60.0,
                3.5,
                "wall",
            ),
            (
                "energy.span_main_panel",
                "ast_gar_main_panel",
                [0.24, 5.40, 1.55],
                "fl_ground",
                90.0,
                0.0,
                90.0,
                60.0,
                3.0,
                "wall",
            ),
            (
                "energy.powerwall_bank",
                "ast_gar_battery_1",
                [0.28, 3.25, 1.05],
                "fl_ground",
                90.0,
                0.0,
                90.0,
                60.0,
                3.0,
                "wall",
            ),
            (
                "ev.wall_connector",
                "ast_gar_ev_charger",
                [6.78, 3.20, 1.32],
                "fl_ground",
                270.0,
                0.0,
                90.0,
                60.0,
                3.0,
                "wall",
            ),
            (
                "appliance.hpwh_80gal",
                "ast_mech_water_heater",
                [9.65, 3.35, 0.94],
                "fl_ground",
                180.0,
                0.0,
                90.0,
                60.0,
                2.5,
                "surface",
            ),
            (
                "appliance.water_main_shutoff",
                "ast_mech_water_main",
                [7.24, 3.05, 1.15],
                "fl_ground",
                90.0,
                0.0,
                90.0,
                60.0,
                2.5,
                "wall",
            ),
            (
                "net.udm_pro_max",
                "ast_mech_rack",
                [7.55, 1.25, 0.78],
                "fl_ground",
                0.0,
                0.0,
                90.0,
                60.0,
                3.0,
                "surface",
            ),
            (
                "net.u7_pro_main",
                "ast_gr_unifi_ap",
                [16.80, 3.10, 5.72],
                "fl_ground",
                0.0,
                0.0,
                180.0,
                120.0,
                14.5,
                "ceiling",
            ),
            (
                "net.u7_pro_loft",
                "ast_loft_unifi_ap",
                [10.20, 2.20, 5.82],
                "fl_upper",
                0.0,
                0.0,
                180.0,
                120.0,
                13.5,
                "ceiling",
            ),
            (
                "cam.doorbell",
                "ast_cam_doorbell",
                [10.95, -0.22, 1.38],
                "fl_site",
                180.0,
                -8.0,
                138.0,
                82.0,
                11.0,
                "wall",
            ),
            (
                "cam.driveway",
                "ast_cam_driveway",
                [3.50, -0.24, 2.68],
                "fl_site",
                185.0,
                -22.0,
                108.0,
                62.0,
                14.0,
                "wall",
            ),
            (
                "cam.deck",
                "ast_cam_deck",
                [18.40, 10.44, 2.75],
                "fl_site",
                355.0,
                -20.0,
                105.0,
                60.0,
                13.0,
                "wall",
            ),
            (
                "cam.yard",
                "ast_cam_yard",
                [21.24, 6.20, 2.75],
                "fl_site",
                85.0,
                -18.0,
                98.0,
                58.0,
                13.0,
                "wall",
            ),
            (
                "sensor.weather_station",
                "ast_ext_weather_station",
                [24.20, 14.20, 1.10],
                "fl_site",
                0.0,
                0.0,
                90.0,
                60.0,
                4.0,
                "surface",
            ),
        ];
        for (ext_id, asset_id, pos, floor_id, yaw, pitch, hfov, vfov, range_m, mount) in pin_specs {
            if let Some(res) = by_ext.get(*ext_id) {
                pins.push(json!({
                    "resourceId": res.id.to_string(),
                    "linkedAssetId": asset_id,
                    "positionZUp": pos,
                    "floorId": floor_id,
                    "yawDeg": yaw,
                    "pitchDeg": pitch,
                    "hfovDeg": hfov,
                    "vfovDeg": vfov,
                    "rangeM": range_m,
                    "showFov": true,
                    "mountStyle": mount
                }));
            }
        }
        let _ = self
            .store()
            .set_preference(
                "twin_device_pins".into(),
                json!({ "version": 1, "pins": pins }),
            )
            .await;
        let _ = self
            .store()
            .set_preference(
                "twin_view_prefs".into(),
                json!({
                    "wallsCutaway": false,
                    "wiresEnabled": false,
                    "showViewsBar": true,
                    "showCameraFovs": false,
                    "showWifiCoverage": false,
                    "showPresence": false,
                    "showFlights": false,
                    "showClimate": false,
                    "liveSkyEnabled": true,
                    "showOffSeasonDecor": false,
                    "showTrees": true,
                    "showDecor": true,
                    "showFurniture": true,
                    "showAppliances": true
                }),
            )
            .await;

        // 7. Seed House Operations Registry (14 Infrastructure Assets, 32-Circuit SPAN Panel, Relationships & Maintenance)
        let (house_assets_seeded, circuits_seeded, maintenance_tasks_seeded) =
            self.seed_alder_ridge_house_registry(&by_ext).await?;

        // 8. Seed 4 Deterministic Flow Studio Automations
        let automations_seeded = self.seed_alder_ridge_automations(&sys, &by_ext).await?;

        // 9. Publish clean seed + recent synthetic camera smart detection events for 3D Replay
        self.events()
            .publish(DomainEvent::new(
                "system.demo_seeded",
                "sentinel",
                None,
                json!({
                    "house": "Alder Ridge House",
                    "resources": resources.len(),
                    "house_assets": house_assets_seeded,
                    "circuits": circuits_seeded,
                    "stwin_release_id": stwin_release_id
                }),
            ))
            .await;
        if let Some(doorbell) = by_ext.get("cam.doorbell") {
            let ev = DomainEvent::new(
                "smart.detected",
                "alder_ridge_demo",
                Some(doorbell.id),
                json!({
                    "smart_detect_type": "person",
                    "camera_name": doorbell.name,
                    "raw": { "smartDetectTypes": ["person"], "score": 94 }
                }),
            );
            self.events().publish(ev).await;
        }
        if let Some(driveway) = by_ext.get("cam.driveway") {
            let ev = DomainEvent::new(
                "smart.detected",
                "alder_ridge_demo",
                Some(driveway.id),
                json!({
                    "smart_detect_type": "vehicle",
                    "camera_name": driveway.name,
                    "raw": { "smartDetectTypes": ["vehicle"], "score": 92 }
                }),
            );
            self.events().publish(ev).await;
        }

        self.hydrate_live_state().await?;

        Ok(DemoSeedReport {
            house_name: "Alder Ridge House".into(),
            stwin_release_id,
            resources_seeded: resources.len(),
            house_assets_seeded,
            circuits_seeded,
            maintenance_tasks_seeded,
            automations_seeded,
            already_seeded: false,
        })
    }

    async fn seed_alder_ridge_house_registry(
        &self,
        by_ext: &HashMap<String, Resource>,
    ) -> DomainResult<(usize, usize, usize)> {
        let now = Utc::now();
        let link_id = |ext: &str| by_ext.get(ext).map(|r| r.id.to_string());

        struct AssetSeed<'a> {
            id: &'a str,
            twin_id: &'a str,
            system_id: &'a str,
            category: &'a str,
            location: &'a str,
            name: &'a str,
            purpose: &'a str,
            manufacturer: &'a str,
            model: &'a str,
            serial: &'a str,
            linked_ext: Option<&'a str>,
            specs: &'a [(&'a str, &'a str, Option<&'a str>)],
        }

        let seeds: &[AssetSeed<'_>] = &[
            AssetSeed {
                id: "ha_span_main_panel",
                twin_id: "ast_gar_main_panel",
                system_id: "sys-electrical",
                category: "electrical_panel",
                location: "2-Car EV Garage (West Wall)",
                name: "SPAN 200A Smart Main Electrical Panel",
                purpose: "Primary 200A service entrance with per-circuit breaker metering and automatic outage load shedding.",
                manufacturer: "SPAN",
                model: "SPAN Panel GEN2 (200A)",
                serial: "SPN-DEMO-2025-0101",
                linked_ext: Some("energy.span_main_panel"),
                specs: &[
                    ("service_rating", "200", Some("A")),
                    ("bus_voltage", "120/240", Some("VAC")),
                    ("breaker_spaces", "32", Some("circuits")),
                    ("live_load", "3.2", Some("kW")),
                ],
            },
            AssetSeed {
                id: "ha_sub_panel",
                twin_id: "ast_gar_sub_panel",
                system_id: "sys-electrical",
                category: "electrical_panel",
                location: "2-Car EV Garage (West Wall)",
                name: "100A Critical Loads Sub-Panel",
                purpose: "Protected essential loads backed by Dual Powerwall 3 bank during utility grid outages.",
                manufacturer: "Square D",
                model: "QO 100A 16-Space Critical Loads",
                serial: "SQD-DEMO-2025-0102",
                linked_ext: None,
                specs: &[
                    ("feeder_rating", "100", Some("A")),
                    ("backup_backed", "Yes", None),
                ],
            },
            AssetSeed {
                id: "ha_powerwall_bank",
                twin_id: "ast_gar_battery_1",
                system_id: "sys-electrical",
                category: "battery_storage",
                location: "2-Car EV Garage (West Wall)",
                name: "Dual Powerwall 3 Energy Storage (27 kWh)",
                purpose: "Whole-home lithium-iron-phosphate backup storage + integrated hybrid solar inverter.",
                manufacturer: "Tesla Energy",
                model: "2× Powerwall 3 (13.5 kWh each)",
                serial: "PW3-DEMO-2025-0201",
                linked_ext: Some("energy.powerwall_bank"),
                specs: &[
                    ("usable_capacity", "27.0", Some("kWh")),
                    ("continuous_output", "23.0", Some("kW")),
                    ("state_of_charge", "94", Some("%")),
                    ("solar_pv_array", "10.4", Some("kW DC")),
                ],
            },
            AssetSeed {
                id: "ha_utility_meter",
                twin_id: "ast_ext_meter",
                system_id: "sys-electrical",
                category: "utility_meter",
                location: "Exterior West Wall",
                name: "200A Bi-Directional Net Utility Meter",
                purpose: "Utility revenue meter with net-metering solar export tracking and main service disconnect.",
                manufacturer: "Itron",
                model: "Riva CENTRON II Net Meter",
                serial: "ITR-DEMO-2025-0099",
                linked_ext: None,
                specs: &[
                    ("service_rating", "200", Some("A")),
                    ("net_metering", "Bi-Directional", None),
                ],
            },
            AssetSeed {
                id: "ha_ev_charger",
                twin_id: "ast_gar_ev_charger",
                system_id: "sys-electrical",
                category: "ev_charger",
                location: "2-Car EV Garage (East Wall)",
                name: "Level 2 EV Wall Connector (48A)",
                purpose: "Dedicated 60A circuit hardwired Level 2 charger with solar-excess & outage load shedding.",
                manufacturer: "Tesla",
                model: "Wall Connector Gen 3 (J1772/NACS)",
                serial: "EVC-DEMO-2025-0301",
                linked_ext: Some("ev.wall_connector"),
                specs: &[
                    ("max_current", "48", Some("A")),
                    ("max_power", "11.5", Some("kW")),
                    ("breaker", "60A 2-Pole", None),
                ],
            },
            AssetSeed {
                id: "ha_mech_hvac",
                twin_id: "ast_mech_hvac",
                system_id: "sys-hvac",
                category: "hvac_air_handler",
                location: "Mechanical & Network Room",
                name: "Variable-Speed Heat Pump Air Handler",
                purpose: "Quiet ECM multi-stage indoor air handler with 4-inch MERV-13 media filtration cabinet.",
                manufacturer: "Mitsubishi Electric",
                model: "PVA-A36AA7 (3-Ton Hyper-Heat)",
                serial: "MIT-DEMO-2025-0401",
                linked_ext: Some("climate.main_heat_pump"),
                specs: &[
                    ("capacity", "36,000", Some("BTU/h")),
                    ("filter_size", "20×25×4 MERV-13", None),
                    ("hspf2", "10.8", None),
                ],
            },
            AssetSeed {
                id: "ha_ext_condenser",
                twin_id: "ast_ext_condenser",
                system_id: "sys-hvac",
                category: "hvac_condenser",
                location: "Exterior West Equipment Pad",
                name: "Hyper-Heat Inverter Heat Pump Condenser",
                purpose: "Cold-climate inverter outdoor condenser rated to 100% heating capacity down to 5°F.",
                manufacturer: "Mitsubishi Electric",
                model: "PUZ-HA36NKA Hyper-Heat",
                serial: "MIT-DEMO-2025-0402",
                linked_ext: None,
                specs: &[
                    ("refrigerant", "R-410A / Inverter", None),
                    ("seer2", "19.4", None),
                    ("breaker", "40A 2-Pole", None),
                ],
            },
            AssetSeed {
                id: "ha_thermostat",
                twin_id: "ast_pbed_thermostat",
                system_id: "sys-hvac",
                category: "thermostat",
                location: "Primary Suite / Upper Hall",
                name: "Ecobee Smart Thermostat Premium",
                purpose: "Primary zone climate controller paired with Great Room & Studio Office SmartSensors.",
                manufacturer: "Ecobee",
                model: "Smart Thermostat Premium",
                serial: "ECB-DEMO-2025-0403",
                linked_ext: Some("climate.main_heat_pump"),
                specs: &[
                    ("setpoint_auto", "68–74", Some("°F")),
                    ("iaq_sensor", "VOC + CO2", None),
                ],
            },
            AssetSeed {
                id: "ha_water_main",
                twin_id: "ast_mech_water_main",
                system_id: "sys-water",
                category: "shutoff_valve",
                location: "Mechanical & Network Room",
                name: "Moen Flo Whole-House Smart Water Shutoff",
                purpose: "Inline 1-inch motorized ball valve with ultrasonic flow/pressure telemetry and micro-leak tests.",
                manufacturer: "Moen",
                model: "Flo Smart Water Monitor & Shutoff (1\")",
                serial: "FLO-DEMO-2025-0501",
                linked_ext: Some("appliance.water_main_shutoff"),
                specs: &[
                    ("static_pressure", "58.2", Some("psi")),
                    ("pipe_diameter", "1.0", Some("in PEX-A")),
                ],
            },
            AssetSeed {
                id: "ha_water_filter",
                twin_id: "ast_mech_water_filter",
                system_id: "sys-water",
                category: "water_treatment",
                location: "Mechanical & Network Room",
                name: "3-Stage Carbon & 5-Micron Sediment Filtration",
                purpose: "Whole-house sediment pre-filter + catalytic carbon block for chlorine & taste removal.",
                manufacturer: "SpringWell",
                model: "CF1 Whole-House 3-Stage",
                serial: "SPW-DEMO-2025-0502",
                linked_ext: None,
                specs: &[
                    ("prefilter_cartridge", "5-Micron 10\"×4.5\" Big Blue", None),
                    ("flow_rate", "12", Some("GPM")),
                ],
            },
            AssetSeed {
                id: "ha_water_heater",
                twin_id: "ast_mech_water_heater",
                system_id: "sys-water",
                category: "water_heater",
                location: "Mechanical & Network Room",
                name: "80-Gal Rheem Heat Pump Water Heater",
                purpose: "High-efficiency hybrid electric heat pump water heater set to 125°F in Heat Pump mode.",
                manufacturer: "Rheem",
                model: "ProTerra XE80T10HS45U0 (80 Gal)",
                serial: "RHM-DEMO-2025-0503",
                linked_ext: Some("appliance.hpwh_80gal"),
                specs: &[
                    ("tank_capacity", "80", Some("gal")),
                    ("uef_rating", "4.07", None),
                    ("setpoint", "125", Some("°F")),
                    ("breaker", "30A 2-Pole", None),
                ],
            },
            AssetSeed {
                id: "ha_network_rack",
                twin_id: "ast_mech_rack",
                system_id: "sys-network",
                category: "network_rack",
                location: "Mechanical & Network Room",
                name: "12U UniFi & Sentinel Core Equipment Rack",
                purpose: "UDM Pro Max, Pro Max 24 PoE switch, Sentinel Core server, and 1500VA sine-wave rack UPS.",
                manufacturer: "Ubiquiti / Sentinel",
                model: "UDM-Pro-Max + USW-Pro-Max-24-PoE",
                serial: "UBNT-DEMO-2025-0601",
                linked_ext: Some("net.udm_pro_max"),
                specs: &[
                    ("wan_uplink", "2.5 Gbps Symmetrical Fiber", None),
                    ("poe_draw", "68.4", Some("W")),
                    ("wifi_aps", "2× UniFi U7 Pro (Wi-Fi 7)", None),
                ],
            },
            AssetSeed {
                id: "ha_fiber_ont",
                twin_id: "ast_gar_fiber_ont",
                system_id: "sys-network",
                category: "network_gateway",
                location: "2-Car EV Garage (North Wall)",
                name: "10G Fiber ONT Terminal",
                purpose: "Optical network terminal feeding 10G SFP+ fiber uplink to the 12U Mechanical Room rack.",
                manufacturer: "Nokia",
                model: "XS-010X-Q 10G XGS-PON ONT",
                serial: "NOK-DEMO-2025-0602",
                linked_ext: None,
                specs: &[("link_speed", "2.5 / 10", Some("Gbps"))],
            },
            AssetSeed {
                id: "ha_weather_station",
                twin_id: "ast_ext_weather_station",
                system_id: "sys-network",
                category: "weather_station",
                location: "East Garden Pole Mount",
                name: "Sentinel PoE Outdoor Weather Station",
                purpose: "Hardwired PoE ultrasonic anemometer, barometer, rain gauge, UV & solar irradiance array.",
                manufacturer: "Sentinel Hardware",
                model: "WS-PoE-Pro",
                serial: "SNT-DEMO-2025-0701",
                linked_ext: Some("sensor.weather_station"),
                specs: &[
                    ("power", "802.3af PoE", None),
                    ("update_rate", "5", Some("sec")),
                ],
            },
        ];

        let mut twin_links = serde_json::Map::new();
        for s in seeds {
            let asset = HouseAsset {
                id: s.id.into(),
                source_record_id: Some("alder_ridge_demo_v1".into()),
                source_id: Some(s.twin_id.into()),
                system_id: s.system_id.into(),
                category: s.category.into(),
                location_id: None,
                location_text: Some(s.location.into()),
                name: s.name.into(),
                purpose: Some(s.purpose.into()),
                manufacturer: Some(s.manufacturer.into()),
                model: Some(s.model.into()),
                candidate_model: None,
                serial: Some(s.serial.into()),
                identification_status: "observed".into(),
                equipment_status: "in_service".into(),
                connectivity_status: if s.linked_ext.is_some() {
                    "connected".into()
                } else {
                    "not_connected".into()
                },
                linked_resource_id: s.linked_ext.and_then(link_id),
                install_date: Some("2025-05-15".into()),
                sentinel_notes: vec![format!(
                    "Synced 1:1 with 3D Digital Twin asset `{}`.",
                    s.twin_id
                )],
                configuration_notes: vec![],
                extra_fields: json!({ "twin_asset_id": s.twin_id }),
                field_provenance: BTreeMap::new(),
                import_conflicts: vec![],
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_asset(&asset)
                .await
                .map_err(map_storage)?;
            twin_links.insert(s.twin_id.into(), json!(s.id));

            for (idx, (k, v, unit)) in s.specs.iter().enumerate() {
                let spec = HouseAssetSpecification {
                    id: format!("spec_{}_{}", s.id, idx),
                    asset_id: s.id.into(),
                    spec_key: (*k).into(),
                    value: json!(v),
                    unit: unit.map(str::to_string),
                    evidence_status: "verified".into(),
                    source_ref: Some("alder_ridge_demo.stwin".into()),
                    provenance_kind: "demo_seed".into(),
                    user_modified: false,
                    import_conflict: None,
                    display_order: idx as i32,
                    created_at: now,
                    updated_at: now,
                };
                self.store()
                    .upsert_house_asset_spec(&spec)
                    .await
                    .map_err(map_storage)?;
            }
        }

        let _ = self
            .store()
            .set_preference(
                "twin_house_asset_links".into(),
                json!({ "version": 1, "links": twin_links }),
            )
            .await;

        // Full 32-circuit SPAN 200A Smart Panel directory
        let circuit_defs: &[(&[i32], i32, &str, i32, &str)] = &[
            (
                &[1, 3],
                2,
                "10.4 kW Rooftop Solar PV Backfeed",
                50,
                "Must-have · Solar generation feed",
            ),
            (
                &[2, 4],
                2,
                "Dual Powerwall 3 Energy Storage Bank",
                60,
                "Must-have · 27 kWh battery inverter",
            ),
            (
                &[5, 7],
                2,
                "100A Critical Loads Sub-Panel Feeder",
                100,
                "Must-have · Protected backup loads",
            ),
            (
                &[6, 8],
                2,
                "Level 2 EV Wall Connector (48A)",
                60,
                "Non-essential · Auto-sheds during grid outage",
            ),
            (
                &[9, 11],
                2,
                "Hyper-Heat Inverter Condenser (Exterior)",
                40,
                "Must-have · Cold-climate HVAC",
            ),
            (
                &[10, 12],
                2,
                "36\" Kitchen Induction Range",
                50,
                "Non-essential · Auto-sheds during grid outage",
            ),
            (
                &[13, 15],
                2,
                "80-Gal Rheem Heat Pump Water Heater",
                30,
                "Nice-to-have · Hybrid domestic hot water",
            ),
            (
                &[14, 16],
                2,
                "Stacked Heat-Pump Washer & Dryer Tower",
                30,
                "Non-essential · Mudroom laundry",
            ),
            (
                &[17],
                1,
                "12U UniFi & Sentinel Core Rack + UPS",
                20,
                "Must-have · Core LAN, Protect & Fiber",
            ),
            (
                &[18],
                1,
                "HVAC Variable-Speed Air Handler & Ecobee",
                20,
                "Must-have · Mechanical room",
            ),
            (
                &[19],
                1,
                "Moen Flo Shutoff & Water Filtration Aux",
                15,
                "Must-have · Whole-house water",
            ),
            (
                &[20],
                1,
                "Kitchen Refrigerator & Pantry Circuit",
                20,
                "Must-have · Always-on cold storage",
            ),
            (
                &[21],
                1,
                "Kitchen Island Outlets & GFCI West",
                20,
                "Nice-to-have · Chef's Kitchen",
            ),
            (
                &[22],
                1,
                "Kitchen Countertop Outlets & GFCI East",
                20,
                "Nice-to-have · Chef's Kitchen",
            ),
            (
                &[23],
                1,
                "Dishwasher & Sink Disposal",
                20,
                "Non-essential · Chef's Kitchen",
            ),
            (
                &[24],
                1,
                "Kitchen Pendants, Dining & Great Room Lighting",
                15,
                "Must-have · Hue smart lighting",
            ),
            (
                &[25],
                1,
                "Great Room Outlets & 75\" OLED Media Wall",
                20,
                "Nice-to-have · Great Room",
            ),
            (
                &[26],
                1,
                "Studio Office Workstation & Dual Displays",
                20,
                "Must-have · Home office",
            ),
            (
                &[27],
                1,
                "Primary Suite & Spa Bath Outlets / Lighting",
                20,
                "Nice-to-have · 2nd Floor",
            ),
            (
                &[28],
                1,
                "Upper Loft, Kids' & Guest Bedrooms",
                15,
                "Nice-to-have · 2nd Floor",
            ),
            (
                &[29],
                1,
                "Exterior Canopy Sconces & Rear Pergola Bistro",
                15,
                "Nice-to-have · Dusk-to-dawn outdoor",
            ),
            (
                &[30],
                1,
                "Roofline Holiday & Architectural Accent Outlets",
                20,
                "Non-essential · Switched exterior soffit",
            ),
            (
                &[31],
                1,
                "Garage Workbench, Door Opener & 10G ONT",
                20,
                "Must-have · 2-Car EV Garage",
            ),
            (
                &[32],
                1,
                "Spare / Future Outbuilding Conduit",
                20,
                "Available · Reserved",
            ),
        ];

        for (idx, (positions, poles, label, amps, note)) in circuit_defs.iter().enumerate() {
            let pos_vec = positions.to_vec();
            let pos_key = pos_vec
                .iter()
                .map(i32::to_string)
                .collect::<Vec<_>>()
                .join("-");
            let circuit = HouseCircuit {
                id: format!("hc_alder_{:02}", idx + 1),
                source_record_id: Some("alder_ridge_demo_v1".into()),
                stable_key: format!("alder_ridge_demo_v1:ha_span_main_panel:{pos_key}"),
                panel_asset_id: "ha_span_main_panel".into(),
                positions: pos_vec,
                pole_count: *poles,
                label_verbatim: (*label).into(),
                amperes: Some(*amps),
                evidence_file: None,
                verification_status: "verified".into(),
                note: Some((*note).into()),
                load_notes: Some((*note).into()),
                user_modified: false,
                import_conflict: None,
                extra_fields: json!({ "span_priority": if note.starts_with("Must-have") { "must_have" } else if note.starts_with("Nice-to-have") { "nice_to_have" } else { "non_essential" } }),
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_circuit(&circuit)
                .await
                .map_err(map_storage)?;
        }

        // Typed infrastructure topology relationships
        let rels: &[(&str, &str, &str, &str)] = &[
            (
                "ha_utility_meter",
                "ha_span_main_panel",
                "feeds",
                "200A underground service feeder",
            ),
            (
                "ha_powerwall_bank",
                "ha_span_main_panel",
                "backs_up",
                "27 kWh seamless islanding backup",
            ),
            (
                "ha_span_main_panel",
                "ha_sub_panel",
                "feeds",
                "100A critical loads feeder",
            ),
            (
                "ha_span_main_panel",
                "ha_ev_charger",
                "feeds",
                "60A SPAN auto-shed EV circuit",
            ),
            (
                "ha_span_main_panel",
                "ha_ext_condenser",
                "feeds",
                "40A Hyper-Heat condenser",
            ),
            (
                "ha_span_main_panel",
                "ha_mech_hvac",
                "feeds",
                "20A variable-speed air handler",
            ),
            (
                "ha_span_main_panel",
                "ha_water_heater",
                "feeds",
                "30A 80-gal HPWH circuit",
            ),
            (
                "ha_span_main_panel",
                "ha_network_rack",
                "feeds",
                "20A UPS-backed network rack",
            ),
            (
                "ha_thermostat",
                "ha_mech_hvac",
                "controls",
                "Ecobee Smart Thermostat Premium",
            ),
            (
                "ha_ext_condenser",
                "ha_mech_hvac",
                "serves",
                "Inverter refrigerant line set",
            ),
            (
                "ha_water_main",
                "ha_water_filter",
                "feeds",
                "1\" PEX-A main domestic supply",
            ),
            (
                "ha_water_filter",
                "ha_water_heater",
                "feeds",
                "Filtered cold supply to 80-gal HPWH",
            ),
            (
                "ha_fiber_ont",
                "ha_network_rack",
                "feeds",
                "10G SFP+ fiber uplink to UDM Pro Max",
            ),
            (
                "ha_network_rack",
                "ha_weather_station",
                "feeds",
                "802.3af PoE from Pro Max 24 switch",
            ),
        ];
        for (idx, (src, dst, rtype, notes)) in rels.iter().enumerate() {
            let rel = HouseRelationship {
                id: format!("hrel_alder_{:02}", idx + 1),
                source_kind: "asset".into(),
                source_id: (*src).into(),
                target_kind: "asset".into(),
                target_id: (*dst).into(),
                relationship_type: (*rtype).into(),
                verification_status: "verified".into(),
                provenance: "alder_ridge_demo".into(),
                evidence_ref: Some("alder_ridge_demo.stwin".into()),
                notes: Some((*notes).into()),
                user_modified: false,
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_relationship(&rel)
                .await
                .map_err(map_storage)?;
        }

        // Upcoming filter replacements & recurring maintenance tasks
        let tasks: &[(&str, &str, &str, &str, i32, i64, i64)] = &[
            (
                "htask_merv13",
                "ha_mech_hvac",
                "Replace 20×25×4 MERV-13 Media Air Filter",
                "Inspect static pressure drop across air handler cabinet and install fresh MERV-13 pleated cartridge.",
                180,
                12,
                168,
            ),
            (
                "htask_sediment",
                "ha_water_filter",
                "Swap 5-Micron Sediment Pre-Filter Cartridge",
                "Depressurize via Moen Flo bypass, replace 10\"×4.5\" 5-micron sediment cartridge, and flush 5 gallons.",
                180,
                19,
                161,
            ),
            (
                "htask_hpwh_filter",
                "ha_water_heater",
                "Clean Rheem HPWH Top Intake Air Filter",
                "Rinse reusable mesh intake filter above heat pump evaporator and verify condensate drain clear.",
                90,
                27,
                63,
            ),
            (
                "htask_hvac_coil",
                "ha_ext_condenser",
                "Annual Hyper-Heat Condenser Coil & Condensate Check",
                "Clear cedar needles around exterior equipment pad, inspect line-set insulation, and flush condensate line.",
                365,
                64,
                301,
            ),
        ];
        for (id, asset_id, title, desc, rec_days, due_in_days, last_done_days_ago) in tasks {
            let task = HouseMaintenanceTask {
                id: (*id).into(),
                asset_id: (*asset_id).into(),
                asset_name: None,
                title: (*title).into(),
                description: Some((*desc).into()),
                recurrence_days: Some(*rec_days),
                recurrence_rule: Some(format!("every_{rec_days}_days")),
                last_completed_at: Some(now - Duration::days(*last_done_days_ago)),
                next_due_at: Some(now + Duration::days(*due_in_days)),
                status: "active".into(),
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_maintenance_task(&task)
                .await
                .map_err(map_storage)?;
        }

        // Recent completed service records
        let entries: &[(&str, &str, &str, &str, &str, i64)] = &[
            (
                "hent_01",
                "ha_span_main_panel",
                "2026-10-18",
                "Annual SPAN Panel & Dual Powerwall 3 Islanding Self-Test (transferred in <16ms)",
                "Cascade Clean Energy",
                0,
            ),
            (
                "hent_02",
                "ha_water_main",
                "2026-09-22",
                "Moen Flo Micro-Leak Health Test Passed (58.2 psi static, 0.000 gpm leak rate)",
                "Automated Health Check",
                0,
            ),
            (
                "hent_03",
                "ha_mech_hvac",
                "2026-06-20",
                "Installed 20×25×4 MERV-13 filter and balanced Great Room / Primary Suite airflow",
                "Alder Mechanical HVAC",
                14500,
            ),
        ];
        for (id, asset_id, svc_date, work, provider, cost) in entries {
            let entry = HouseMaintenanceEntry {
                id: (*id).into(),
                asset_id: (*asset_id).into(),
                asset_name: None,
                service_date: Some((*svc_date).into()),
                work_performed: (*work).into(),
                provider: Some((*provider).into()),
                cost_cents: Some(*cost),
                notes: None,
                attachment_ids: vec![],
                created_at: now,
                updated_at: now,
            };
            self.store()
                .upsert_house_maintenance_entry(&entry)
                .await
                .map_err(map_storage)?;
        }

        Ok((seeds.len(), circuit_defs.len(), tasks.len()))
    }

    async fn seed_alder_ridge_automations(
        &self,
        sys: &ActorContext,
        by_ext: &HashMap<String, Resource>,
    ) -> DomainResult<usize> {
        let now = Utc::now();
        let rid = |ext: &str| -> Option<ResourceId> { by_ext.get(ext).map(|r| r.id) };

        let mut defs: Vec<AutomationDefinition> = Vec::new();

        // 1. Sunset Exterior Sconces & Bistro Lights (NOAA)
        if let (Some(canopy), Some(bistro)) =
            (rid("light.front_entry_canopy"), rid("light.pergola_bistro"))
        {
            defs.push(AutomationDefinition {
                id: AutomationId::new(),
                name: "Sunset Exterior Sconces & Bistro Lights (NOAA)".into(),
                description: Some(
                    "Turns on Front Entry Canopy sconces and Rear Cedar Pergola bistro lights at local civil twilight."
                        .into(),
                ),
                enabled: true,
                triggers: vec![AutomationTrigger::Schedule {
                    expression: "sunset-10m".into(),
                }],
                conditions: vec![],
                actions: vec![
                    AutomationAction::InvokeCommand {
                        command_name: "light.set_brightness".into(),
                        resource_id: Some(canopy),
                        input: json!({ "brightness": 80 }),
                    },
                    AutomationAction::InvokeCommand {
                        command_name: "light.set_brightness".into(),
                        resource_id: Some(bistro),
                        input: json!({ "brightness": 76 }),
                    },
                ],
                policy: Default::default(),
                created_at: now,
                updated_at: now,
            });
        }

        // 2. Grid Outage -> Shed EV & Induction Range
        if let (Some(panel), Some(ev)) = (rid("energy.span_main_panel"), rid("ev.wall_connector")) {
            defs.push(AutomationDefinition {
                id: AutomationId::new(),
                name: "Grid Outage -> Shed EV & Induction Range".into(),
                description: Some(
                    "When Utility Grid disconnects on SPAN 200A Panel, immediately pauses the 48A EV Wall Connector to maximize Dual Powerwall 3 autonomy."
                        .into(),
                ),
                enabled: true,
                triggers: vec![AutomationTrigger::StateTransition {
                    resource_id: panel,
                    field: "grid_status".into(),
                    from: Some(json!("connected")),
                    to: json!("outage"),
                }],
                conditions: vec![],
                actions: vec![AutomationAction::InvokeCommand {
                    command_name: "switch.set_state".into(),
                    resource_id: Some(ev),
                    input: json!({ "on": false }),
                }],
                policy: Default::default(),
                created_at: now,
                updated_at: now,
            });
        }

        // 3. Leak Detected -> Close Moen Flo Main Shutoff
        if let Some(water_main) = rid("appliance.water_main_shutoff") {
            defs.push(AutomationDefinition {
                id: AutomationId::new(),
                name: "Leak Detected -> Close Moen Flo Main Shutoff".into(),
                description: Some(
                    "Automatically closes the 1\" Moen Flo main water valve if continuous abnormal flow or leak alarm is detected."
                        .into(),
                ),
                enabled: true,
                triggers: vec![AutomationTrigger::StateTransition {
                    resource_id: water_main,
                    field: "leak_detected".into(),
                    from: Some(json!(false)),
                    to: json!(true),
                }],
                conditions: vec![AutomationCondition::ResourceStateCompare {
                    resource_id: water_main,
                    field: "pressure_psi".into(),
                    op: CompareOp::Gt,
                    value: json!(10),
                }],
                actions: vec![AutomationAction::InvokeCommand {
                    command_name: "switch.set_state".into(),
                    resource_id: Some(water_main),
                    input: json!({ "on": false }),
                }],
                policy: Default::default(),
                created_at: now,
                updated_at: now,
            });
        }

        // 4. Holiday Dusk -> Enable Roofline Lights & Santa Radar
        if let Some(roofline) = rid("light.roofline_accent") {
            defs.push(AutomationDefinition {
                id: AutomationId::new(),
                name: "Holiday Dusk -> Enable Roofline Lights & Santa Radar".into(),
                description: Some(
                    "Illuminates the standing-seam roofline warm-white string lights at dusk throughout December and primes the 3D Santa Tracker."
                        .into(),
                ),
                enabled: true,
                triggers: vec![AutomationTrigger::Schedule {
                    expression: "daily:16:45".into(),
                }],
                conditions: vec![AutomationCondition::TimeWindow {
                    start_hhmm: "16:30".into(),
                    end_hhmm: "23:00".into(),
                }],
                actions: vec![AutomationAction::InvokeCommand {
                    command_name: "light.set_brightness".into(),
                    resource_id: Some(roofline),
                    input: json!({ "brightness": 95 }),
                }],
                policy: Default::default(),
                created_at: now,
                updated_at: now,
            });
        }

        let count = defs.len();
        for def in defs {
            let _ = self.save_automation(sys, def).await;
        }
        Ok(count)
    }
}
