import type { HouseAsset, HouseCircuit, HouseRelationship, Resource } from "../../api/client";
import { extractSmartLightState, isLightResource, type TwinDevicePin } from "./twinDevices";
import { TWIN_TO_HOUSE_REGISTRY_MAP, type TwinRoom, type TwinSceneResponse } from "./twinTypes";

export type TwinXrayMode = "off" | "circuits" | "shutoffs";

export type TwinGizmoMode = "translate" | "rotate" | "scale" | null;

export interface TwinRoomLightGlow {
    roomId: string;
    colorHex: string;
    brightnessPct: number;
}

export interface TwinXrayMarker {
    id: string;
    kind:
        | "shutoff_electric"
        | "shutoff_water"
        | "shutoff_hvac"
        | "shutoff_gas"
        | "circuit_panel"
        | "circuit_load";
    label: string;
    subtitle: string;
    colorHex: string;
    positionZUp: [number, number, number];
    floorId: string;
    assetId?: string;
    roomId?: string;
}

export interface TwinXrayRoute {
    id: string;
    colorHex: string;
    pointsZUp: Array<[number, number, number]>;
}

export interface TwinXrayOverlayData {
    markers: TwinXrayMarker[];
    routes: TwinXrayRoute[];
    highlightedRoomIds: string[];
    highlightedAssetIds: string[];
}

const EXTERIOR_ROOM_IDS = new Set(["rm_site_terrain", "rm_exterior_shell", "rm_foundation"]);
const EXTERIOR_LIGHT_RE =
    /\b(porch|patio|deck|driveway|yard|exterior|outdoor|soffit|eave|flood|sconce|holiday|christmas|gutter|landscape|path|walkway|post\s*lamp)\b/i;

function normalizeTokens(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(
            (t) =>
                t.length >= 2 &&
                !["room", "light", "lights", "lamp", "hue", "lifx", "the", "and"].includes(t),
        );
}

function getRoomCenterZUp(room: TwinRoom): [number, number, number] | null {
    if (
        typeof room.bbox_min_x === "number" &&
        typeof room.bbox_max_x === "number" &&
        typeof room.bbox_min_y === "number" &&
        typeof room.bbox_max_y === "number" &&
        typeof room.bbox_min_z === "number" &&
        typeof room.bbox_max_z === "number"
    ) {
        return [
            (room.bbox_min_x + room.bbox_max_x) / 2,
            (room.bbox_min_y + room.bbox_max_y) / 2,
            (room.bbox_min_z + room.bbox_max_z) / 2,
        ];
    }
    if (room.bounds_min && room.bounds_max) {
        return [
            (room.bounds_min[0] + room.bounds_max[0]) / 2,
            (room.bounds_min[1] + room.bounds_max[1]) / 2,
            (room.bounds_min[2] + room.bounds_max[2]) / 2,
        ];
    }
    return null;
}

/**
 * Matches currently ON interior smart lights (pinned or fuzzy-matched by room name)
 * to 3D Twin rooms so exterior windows glow realistically at night with each room's real color & brightness.
 */
export function matchRoomLightGlows(
    resources: ReadonlyArray<Resource>,
    pins: ReadonlyArray<TwinDevicePin>,
    sceneData: TwinSceneResponse,
): TwinRoomLightGlow[] {
    const interiorRooms = sceneData.rooms.filter((r) => {
        const fl = r.parent_id ?? r.floor_id ?? "fl_main";
        return (
            !EXTERIOR_ROOM_IDS.has(r.id) && fl !== "fl_site" && fl !== "fl_exterior" && fl !== "fl_framing"
        );
    });
    if (interiorRooms.length === 0) return [];

    const eqRoomByAssetId = new Map<string, string>();
    for (const eq of sceneData.equipment) {
        if (eq.asset.room_id) eqRoomByAssetId.set(eq.asset.id, eq.asset.room_id);
    }

    const pinByResId = new Map<string, TwinDevicePin>();
    for (const p of pins) {
        pinByResId.set(p.resourceId, p);
    }

    const roomTokenList = interiorRooms.map((r) => ({
        room: r,
        tokens: normalizeTokens(r.name),
        nameLower: r.name.toLowerCase(),
    }));

    // Accumulate strongest/brightest active light per interior room
    const glowByRoom = new Map<string, TwinRoomLightGlow>();

    for (const r of resources) {
        if (!isLightResource(r)) continue;
        const st = extractSmartLightState(r);
        if (!st.isOn) continue;

        let matchedRoomId: string | null = null;

        // 1. Explicit 3D pin -> linked asset room or nearest room on pinned floor
        const pin = pinByResId.get(r.id);
        if (pin) {
            if (pin.floorId === "fl_exterior" || pin.floorId === "fl_site") continue;
            if (pin.linkedAssetId && eqRoomByAssetId.has(pin.linkedAssetId)) {
                const candidate = eqRoomByAssetId.get(pin.linkedAssetId)!;
                if (interiorRooms.some((rm) => rm.id === candidate)) {
                    matchedRoomId = candidate;
                }
            }
            if (!matchedRoomId) {
                let bestDist = 8.0;
                for (const rm of interiorRooms) {
                    const c = getRoomCenterZUp(rm);
                    if (!c) continue;
                    const dx = c[0] - pin.positionZUp[0];
                    const dy = c[1] - pin.positionZUp[1];
                    const dz = (c[2] - pin.positionZUp[2]) * 2.2;
                    const d = Math.hypot(dx, dy, dz);
                    if (d < bestDist) {
                        bestDist = d;
                        matchedRoomId = rm.id;
                    }
                }
            }
        }

        // 2. Fuzzy room-name matching for unpinned interior Hue/LIFX lights & rooms
        if (!matchedRoomId) {
            const label = r.name ?? "";
            if (EXTERIOR_LIGHT_RE.test(label)) continue;
            const resLower = label.toLowerCase();
            const resTokens = normalizeTokens(label);
            let bestScore = 0;

            for (const rt of roomTokenList) {
                let score = 0;
                if (resLower.includes(rt.nameLower) || rt.nameLower.includes(resLower)) {
                    score += 4;
                }
                for (const tok of rt.tokens) {
                    if (resTokens.includes(tok)) score += 2;
                    // Common synonyms (master <-> main, basement <-> lower, living <-> great)
                    if (tok === "main" && resTokens.includes("master")) score += 1.8;
                    if (tok === "lower" && (resTokens.includes("basement") || resTokens.includes("rec"))) {
                        score += 1.8;
                    }
                    if (tok === "bath" && resTokens.includes("bathroom")) score += 2;
                    if (tok === "bed" && resTokens.includes("bedroom")) score += 2;
                }
                if (score > bestScore && score >= 2) {
                    bestScore = score;
                    matchedRoomId = rt.room.id;
                }
            }
        }

        if (!matchedRoomId) continue;

        const existing = glowByRoom.get(matchedRoomId);
        if (!existing || st.brightnessPct > existing.brightnessPct) {
            glowByRoom.set(matchedRoomId, {
                roomId: matchedRoomId,
                colorHex: st.colorHex,
                brightnessPct: st.brightnessPct,
            });
        }
    }

    return Array.from(glowByRoom.values());
}

/**
 * Identifies high-priority emergency shutoffs & master utility panels across the 3D house
 * (Main Electrical Panels, Water Shutoff / Well Pressure Tank / Water Heaters, HVAC Air Handler & Heat Pump, Gas/Wastewater).
 */
export function buildEmergencyShutoffMarkers(
    sceneData: TwinSceneResponse,
    houseAssets: ReadonlyArray<HouseAsset>,
    houseAssetLinks: Readonly<Record<string, string>>,
): TwinXrayOverlayData {
    const roomFloorById = new Map<string, string>();
    for (const r of sceneData.rooms) {
        roomFloorById.set(r.id, r.parent_id ?? r.floor_id ?? "fl_main");
    }
    const houseAssetById = new Map<string, HouseAsset>();
    for (const a of houseAssets) {
        houseAssetById.set(a.id, a);
    }

    const markers: TwinXrayMarker[] = [];
    const highlightedAssetIds: string[] = [];

    for (const eq of sceneData.equipment) {
        const id = eq.asset.id;
        const name = eq.asset.name;
        const cat = (eq.asset.asset_category ?? "").toLowerCase();
        const combined = `${id} ${name} ${cat}`;

        const linkedHouseId = houseAssetLinks[id] ?? TWIN_TO_HOUSE_REGISTRY_MAP[id]?.primaryAssetId ?? null;
        const linkedHouse = linkedHouseId ? houseAssetById.get(linkedHouseId) : null;

        let kind: TwinXrayMarker["kind"] | null = null;
        let colorHex = "#f59e0b";
        let subtitle = eq.room_name ?? "Utility";

        const isExcludedAccessory =
            /exhaust|bath_fan|ecobee|thermostat|vent|register|damper|duct|bypass|ventilator|dehumid/i.test(
                `${id} ${name}`,
            );
        if (isExcludedAccessory) continue;

        if (/main_panel|sub_panel|breaker|electrical_panel|200a/i.test(combined)) {
            kind = "shutoff_electric";
            colorHex = "#f59e0b";
            subtitle = linkedHouse?.location_text ?? `${eq.room_name ?? "Electrical"} · Main Disconnect`;
        } else if (
            /water_shutoff|well_tank|pressure_tank|water_heater|wh_1|wh_2|softener|main_water/i.test(combined)
        ) {
            kind = "shutoff_water";
            colorHex = "#38bdf8";
            subtitle = linkedHouse?.location_text ?? `${eq.room_name ?? "Plumbing"} · Water Shutoff`;
        } else if (/air_handler|condenser|heat_pump|furnace|boiler|srv_hvac/i.test(`${id} ${name}`)) {
            kind = "shutoff_hvac";
            colorHex = "#fb7185";
            subtitle = linkedHouse?.location_text ?? `${eq.room_name ?? "HVAC"} · Emergency Switch`;
        } else if (/gas|propane|fuel|septic_ctrl|tank_alarm/i.test(`${id} ${name}`)) {
            kind = "shutoff_gas";
            colorHex = "#a78bfa";
            subtitle = linkedHouse?.location_text ?? `${eq.room_name ?? "Utility"} · Control / Shutoff`;
        }

        if (!kind) continue;
        const floorId = (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_main";
        highlightedAssetIds.push(id);
        markers.push({
            id: `shutoff:${id}`,
            kind,
            label: linkedHouse?.name ?? name,
            subtitle,
            colorHex,
            positionZUp: [
                eq.model.center_x,
                eq.model.center_y,
                eq.model.center_z + (eq.model.size_z || 0.8) * 0.45,
            ],
            floorId,
            assetId: id,
            roomId: eq.asset.room_id ?? undefined,
        });
    }

    // Include plumbing & electrical backbone routes from scene.connections so shutoff flow is crystal clear
    const routes: TwinXrayRoute[] = [];
    for (const conn of sceneData.connections) {
        if (conn.points_bldg_z_up.length < 2) continue;
        if (conn.domain === "plumbing" || conn.domain === "electrical") {
            routes.push({
                id: `shutoff-route:${conn.edge_id ?? routes.length}`,
                colorHex: conn.domain === "plumbing" ? "#38bdf8" : "#f59e0b",
                pointsZUp: conn.points_bldg_z_up,
            });
        }
    }

    return {
        markers,
        routes,
        highlightedRoomIds: [],
        highlightedAssetIds,
    };
}

/**
 * Builds glowing 3D X-Ray electrical circuit routes & beacons for a selected House Registry breaker circuit,
 * tracing from the source electrical panel to every linked 3D asset and matching room on that circuit.
 */
export function buildCircuitXrayOverlay(
    circuit: HouseCircuit | null,
    houseRelationships: ReadonlyArray<HouseRelationship>,
    houseAssets: ReadonlyArray<HouseAsset>,
    sceneData: TwinSceneResponse,
    houseAssetLinks: Readonly<Record<string, string>>,
): TwinXrayOverlayData {
    if (!circuit) {
        return { markers: [], routes: [], highlightedRoomIds: [], highlightedAssetIds: [] };
    }

    const roomFloorById = new Map<string, string>();
    for (const r of sceneData.rooms) {
        roomFloorById.set(r.id, r.parent_id ?? r.floor_id ?? "fl_main");
    }

    // Reverse map: houseRegistryAssetId -> TwinEquipmentItem[]
    const twinByHouseAssetId = new Map<string, TwinSceneResponse["equipment"]>();
    const addMap = (houseId: string, eq: TwinSceneResponse["equipment"][number]) => {
        const list = twinByHouseAssetId.get(houseId) ?? [];
        if (!list.some((item) => item.asset.id === eq.asset.id)) {
            list.push(eq);
            twinByHouseAssetId.set(houseId, list);
        }
    };
    for (const eq of sceneData.equipment) {
        const explicit = houseAssetLinks[eq.asset.id];
        if (explicit) addMap(explicit, eq);
        const mapped = TWIN_TO_HOUSE_REGISTRY_MAP[eq.asset.id];
        if (mapped) {
            addMap(mapped.primaryAssetId, eq);
            for (const rel of mapped.relatedAssetIds ?? []) {
                addMap(rel.id, eq);
            }
        }
    }

    const markers: TwinXrayMarker[] = [];
    const routes: TwinXrayRoute[] = [];
    const highlightedRoomIds = new Set<string>();
    const highlightedAssetIds = new Set<string>();

    // 1. Locate source panel in 3D scene
    const panelTwin =
        twinByHouseAssetId.get(circuit.panel_asset_id)?.[0] ??
        sceneData.equipment.find((e) => /main_panel|breaker/i.test(`${e.asset.id} ${e.asset.name}`)) ??
        null;

    const panelPos: [number, number, number] = panelTwin
        ? [panelTwin.model.center_x, panelTwin.model.center_y, panelTwin.model.center_z]
        : [2.0, 2.0, 1.5];

    if (panelTwin) {
        highlightedAssetIds.add(panelTwin.asset.id);
        markers.push({
            id: `circuit-panel:${panelTwin.asset.id}`,
            kind: "circuit_panel",
            label: `Breaker ${circuit.positions.join("–")} · ${circuit.amperes ? `${circuit.amperes}A` : `${circuit.pole_count}P`}`,
            subtitle: circuit.label_verbatim,
            colorHex: "#f59e0b",
            positionZUp: [panelPos[0], panelPos[1], panelPos[2] + 0.55],
            floorId: (panelTwin.asset.room_id && roomFloorById.get(panelTwin.asset.room_id)) || "fl_lower",
            assetId: panelTwin.asset.id,
        });
    }

    // 2. Resolve assets connected to this circuit via House Relationships or direct panel links
    const houseAssetById = new Map(houseAssets.map((a) => [a.id, a]));
    const relatedAssetIds = new Set<string>();
    for (const rel of houseRelationships) {
        if (rel.source_id === circuit.id) relatedAssetIds.add(rel.target_id);
        if (rel.target_id === circuit.id) relatedAssetIds.add(rel.source_id);
    }

    // Match 3D equipment directly linked to those House Registry assets
    const circuitTargets: Array<{
        id: string;
        label: string;
        subtitle: string;
        pos: [number, number, number];
        floorId: string;
        assetId?: string;
        roomId?: string;
    }> = [];

    for (const houseId of relatedAssetIds) {
        const twinEqs = twinByHouseAssetId.get(houseId) ?? [];
        const hAsset = houseAssetById.get(houseId);
        for (const eq of twinEqs) {
            if (panelTwin && eq.asset.id === panelTwin.asset.id) continue;
            highlightedAssetIds.add(eq.asset.id);
            if (eq.asset.room_id) highlightedRoomIds.add(eq.asset.room_id);
            circuitTargets.push({
                id: `load-eq:${eq.asset.id}`,
                label: hAsset?.name ?? eq.asset.name,
                subtitle: `${eq.room_name ?? "Load"} · ${circuit.amperes ? `${circuit.amperes}A` : "Circuit"}`,
                pos: [
                    eq.model.center_x,
                    eq.model.center_y,
                    eq.model.center_z + (eq.model.size_z || 0.6) * 0.4,
                ],
                floorId: (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_main",
                assetId: eq.asset.id,
                roomId: eq.asset.room_id ?? undefined,
            });
        }
    }

    // 3. Also fuzzy-match circuit label + notes + related asset locations against 3D room names
    const searchBlob = [
        circuit.label_verbatim,
        circuit.note ?? "",
        circuit.load_notes ?? "",
        ...Array.from(relatedAssetIds).map((id) => {
            const a = houseAssetById.get(id);
            return a ? `${a.name} ${a.location_text ?? ""}` : "";
        }),
    ]
        .join(" ")
        .toLowerCase();
    const circuitTokens = normalizeTokens(searchBlob);

    for (const rm of sceneData.rooms) {
        const fl = rm.parent_id ?? rm.floor_id ?? "fl_main";
        if (EXTERIOR_ROOM_IDS.has(rm.id) || fl === "fl_site" || fl === "fl_exterior" || fl === "fl_framing") {
            continue;
        }
        const rmTokens = normalizeTokens(rm.name);
        const matched =
            searchBlob.includes(rm.name.toLowerCase()) ||
            rmTokens.some(
                (t) =>
                    circuitTokens.includes(t) ||
                    (t === "main" && circuitTokens.includes("master")) ||
                    (t === "lower" && circuitTokens.includes("basement")),
            );
        if (!matched) continue;
        highlightedRoomIds.add(rm.id);
        if (!circuitTargets.some((t) => t.roomId === rm.id)) {
            const center = getRoomCenterZUp(rm);
            if (center) {
                circuitTargets.push({
                    id: `load-rm:${rm.id}`,
                    label: rm.name,
                    subtitle: `Fed by Breaker ${circuit.positions.join("–")}`,
                    pos: [center[0], center[1], center[2] + 0.5],
                    floorId: fl,
                    roomId: rm.id,
                });
            }
        }
    }

    // 4. Prefer real authored framing/joist wiring from scene.connections when present for this circuit,
    //    and fall back to orthogonal joist-bay routing for circuits without authored paths yet.
    const necColor =
        circuit.amperes && circuit.amperes >= 40
            ? "#94a3b8"
            : circuit.amperes && circuit.amperes >= 30
              ? "#fb923c"
              : circuit.amperes && circuit.amperes >= 20
                ? "#facc15"
                : "#f59e0b";

    const authoredConns = sceneData.connections.filter((conn) => {
        if (conn.domain !== "electrical" || conn.points_bldg_z_up.length < 2) return false;
        if (conn.circuit_id && conn.circuit_id === circuit.id) return true;
        const src = conn.source_asset_id ?? conn.from_asset_id ?? "";
        const dst = conn.target_asset_id ?? conn.to_asset_id ?? "";
        return (src && highlightedAssetIds.has(src)) || (dst && highlightedAssetIds.has(dst));
    });

    for (const conn of authoredConns) {
        routes.push({
            id: `authored-circuit-route:${conn.edge_id ?? routes.length}`,
            colorHex: conn.color_hex ?? necColor,
            pointsZUp: conn.points_bldg_z_up,
        });
    }

    for (const target of circuitTargets) {
        markers.push({
            id: target.id,
            kind: "circuit_load",
            label: target.label,
            subtitle: target.subtitle,
            colorHex: necColor,
            positionZUp: target.pos,
            floorId: target.floorId,
            assetId: target.assetId,
            roomId: target.roomId,
        });

        const alreadyRoutedByModel =
            target.assetId &&
            authoredConns.some(
                (c) =>
                    c.source_asset_id === target.assetId ||
                    c.target_asset_id === target.assetId ||
                    c.from_asset_id === target.assetId ||
                    c.to_asset_id === target.assetId,
            );
        if (alreadyRoutedByModel) continue;

        const ceilingZ = Math.max(panelPos[2], target.pos[2]) + 0.45;
        routes.push({
            id: `circuit-route:${target.id}`,
            colorHex: necColor,
            pointsZUp: [
                panelPos,
                [panelPos[0], panelPos[1], ceilingZ],
                [target.pos[0], panelPos[1], ceilingZ],
                [target.pos[0], target.pos[1], ceilingZ],
                target.pos,
            ],
        });
    }

    return {
        markers,
        routes,
        highlightedRoomIds: Array.from(highlightedRoomIds),
        highlightedAssetIds: Array.from(highlightedAssetIds),
    };
}
