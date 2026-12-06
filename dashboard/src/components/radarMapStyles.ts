import { setWorkerUrl, type Map as MapLibreMap, type StyleSpecification } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

// Point MapLibre GL v6 directly at the Vite-emitted static worker asset so
// bundled production builds never 404 on a relative ./maplibre-gl-worker.mjs.
let workerConfigured = false;
export function ensureMapLibreWorker(): void {
    if (workerConfigured) return;
    workerConfigured = true;
    setWorkerUrl(maplibreWorkerUrl);
}

ensureMapLibreWorker();

export type RadarBasemapStyle = "dark" | "light" | "streets" | "satellite";

const OPENFREEMAP_STYLES: Record<Exclude<RadarBasemapStyle, "satellite">, string> = {
    dark: "https://tiles.openfreemap.org/styles/dark",
    light: "https://tiles.openfreemap.org/styles/positron",
    streets: "https://tiles.openfreemap.org/styles/liberty",
};

/**
 * Returns a MapLibre GL style URL or inline Hybrid Satellite StyleSpecification.
 * All styles are 100% free, zero-API-key, Retina-crisp vector/hybrid maps.
 */
export function resolveRadarMapStyle(
    style: RadarBasemapStyle,
    satelliteTileUrl = "/api/v1/weather/radar/tile/basemap-satellite/{z}/{x}/{y}",
): string | StyleSpecification {
    if (style !== "satellite") {
        return OPENFREEMAP_STYLES[style];
    }
    // Crisp Esri aerial imagery with OpenFreeMap Retina vector labels & roads floating above
    return {
        version: 8,
        glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
        sources: {
            "sentinel-sat-imagery": {
                type: "raster",
                tiles: [satelliteTileUrl],
                tileSize: 256,
                maxzoom: 12,
                attribution: "Imagery © Esri · Vector © OpenFreeMap",
            },
            openmaptiles: {
                type: "vector",
                url: "https://tiles.openfreemap.org/planet",
            },
        },
        layers: [
            {
                id: "satellite-base",
                type: "raster",
                source: "sentinel-sat-imagery",
                paint: {
                    "raster-brightness-max": 0.92,
                    "raster-saturation": -0.08,
                },
            },
            {
                id: "hybrid-boundaries",
                type: "line",
                source: "openmaptiles",
                "source-layer": "boundary",
                filter: ["in", "admin_level", 2, 4],
                paint: {
                    "line-color": "rgba(255, 255, 255, 0.45)",
                    "line-width": 1.2,
                },
            },
            {
                id: "hybrid-highways",
                type: "line",
                source: "openmaptiles",
                "source-layer": "transportation",
                filter: ["in", "class", "motorway", "trunk", "primary"],
                paint: {
                    "line-color": "rgba(255, 255, 255, 0.36)",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.8, 10, 2.2],
                },
            },
            {
                id: "hybrid-place-labels",
                type: "symbol",
                source: "openmaptiles",
                "source-layer": "place",
                filter: ["in", "class", "city", "town", "state"],
                layout: {
                    "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
                    "text-font": ["Noto Sans Regular"],
                    "text-size": ["interpolate", ["linear"], ["zoom"], 4, 10.5, 9, 13.5],
                },
                paint: {
                    "text-color": "#ffffff",
                    "text-halo-color": "rgba(10, 14, 20, 0.88)",
                    "text-halo-width": 1.6,
                },
            },
        ],
    };
}

type PaintPropName = Parameters<MapLibreMap["setPaintProperty"]>[1];

function safeSetPaint(map: MapLibreMap, layerId: string, prop: PaintPropName, value: string | number) {
    if (!map.getLayer(layerId)) return;
    try {
        map.setPaintProperty(layerId, prop, value);
    } catch {
        // Ignore if upstream OpenFreeMap style renames or changes a paint property
    }
}

/**
 * Elevates OpenFreeMap's near-black default Dark style (`rgb(12,12,12)`) into a
 * legible Apple Weather / RadarScope slate-navy vector cartography palette so
 * roads, rivers, borders, and city labels read crisply on OLED phones and desktops.
 */
export function enhanceDarkRadarStyle(map: MapLibreMap): void {
    // Rich slate-graphite land & distinct deep navy water
    safeSetPaint(map, "background", "background-color", "#1a2230");
    safeSetPaint(map, "water", "fill-color", "#0c1524");
    safeSetPaint(map, "waterway", "line-color", "#122038");
    safeSetPaint(map, "landcover_wood", "fill-color", "#1c2a27");
    safeSetPaint(map, "landuse_park", "fill-color", "#1e2e2a");
    safeSetPaint(map, "landuse_residential", "fill-color", "#202a3b");
    safeSetPaint(map, "building", "fill-color", "#243042");

    // Crisp state & country boundaries
    safeSetPaint(map, "boundary_state", "line-color", "#526580");
    safeSetPaint(map, "boundary_country_z0-4", "line-color", "#64748b");
    safeSetPaint(map, "boundary_country_z5-", "line-color", "#64748b");

    // Legible highways, interstates & local arterials
    safeSetPaint(map, "highway_motorway_casing", "line-color", "#1e293b");
    safeSetPaint(map, "highway_motorway_inner", "line-color", "#6b7f99");
    safeSetPaint(map, "highway_motorway_subtle", "line-color", "#4c607a");
    safeSetPaint(map, "highway_major_casing", "line-color", "#1e293b");
    safeSetPaint(map, "highway_major_inner", "line-color", "#4c607a");
    safeSetPaint(map, "highway_major_subtle", "line-color", "#3b4c63");
    safeSetPaint(map, "highway_minor", "line-color", "#303f54");
    safeSetPaint(map, "highway_name_motorway", "text-color", "#94a3b8");
    safeSetPaint(map, "highway_name_other", "text-color", "#94a3b8");

    // Crisp Retina place labels with dark contrast halo
    const majorPlaces = ["place_city_large", "place_city"];
    for (const id of majorPlaces) {
        safeSetPaint(map, id, "text-color", "#f1f5f9");
        safeSetPaint(map, id, "text-halo-color", "rgba(11, 17, 28, 0.92)");
        safeSetPaint(map, id, "text-halo-width", 1.4);
    }
    const minorPlaces = ["place_town", "place_village", "place_suburb", "place_other"];
    for (const id of minorPlaces) {
        safeSetPaint(map, id, "text-color", "#cbd5e1");
        safeSetPaint(map, id, "text-halo-color", "rgba(11, 17, 28, 0.88)");
        safeSetPaint(map, id, "text-halo-width", 1.2);
    }
    const regionPlaces = ["place_state", "place_country_major", "place_country_minor", "place_country_other"];
    for (const id of regionPlaces) {
        safeSetPaint(map, id, "text-color", "#94a3b8");
        safeSetPaint(map, id, "text-halo-color", "rgba(11, 17, 28, 0.9)");
        safeSetPaint(map, id, "text-halo-width", 1.4);
    }
    safeSetPaint(map, "water_name", "text-color", "#60a5fa");
    safeSetPaint(map, "water_name", "text-halo-color", "rgba(11, 17, 28, 0.85)");
}

/** Find the first vector symbol (text/label) layer so radar renders UNDER crisp labels. */
export function findFirstSymbolLayerId(map: MapLibreMap): string | undefined {
    const layers = map.getStyle()?.layers;
    if (!layers) return undefined;
    for (const layer of layers) {
        if (layer.type === "symbol") {
            return layer.id;
        }
    }
    return undefined;
}

/** Build a geodesic GeoJSON LineString FeatureCollection at `radiiMiles` around `(lat, lon)`. */
export function buildGeodesicRingGeoJson(lat: number, lon: number, radiiMiles: readonly number[]) {
    const earthRadiusMi = 3958.8;
    const latRad = (lat * Math.PI) / 180;
    const lonRad = (lon * Math.PI) / 180;
    const features: {
        type: "Feature";
        properties: { miles: number; label: string };
        geometry: { type: "LineString"; coordinates: [number, number][] };
    }[] = [];

    for (const miles of radiiMiles) {
        const angularDist = miles / earthRadiusMi;
        const coords: [number, number][] = [];
        const steps = 72;
        for (let i = 0; i <= steps; i += 1) {
            const bearing = (i / steps) * 2 * Math.PI;
            const destLat = Math.asin(
                Math.sin(latRad) * Math.cos(angularDist) +
                    Math.cos(latRad) * Math.sin(angularDist) * Math.cos(bearing),
            );
            const destLon =
                lonRad +
                Math.atan2(
                    Math.sin(bearing) * Math.sin(angularDist) * Math.cos(latRad),
                    Math.cos(angularDist) - Math.sin(latRad) * Math.sin(destLat),
                );
            coords.push([(destLon * 180) / Math.PI, (destLat * 180) / Math.PI]);
        }
        features.push({
            type: "Feature" as const,
            properties: { miles, label: `${miles} mi` },
            geometry: {
                type: "LineString" as const,
                coordinates: coords,
            },
        });
    }

    return {
        type: "FeatureCollection" as const,
        features,
    };
}

function getInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (!first) return "H";
    if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
    return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

/**
 * Builds the interactive Home Profile Avatar marker element shown on the radar map.
 * Uses the signed-in user's actual profile photo (or crisp initials fallback) with
 * a live temperature chip and pulsing Sentinel accent beacon.
 */
export function createHomeAvatarMarkerElement(opts: {
    avatarUrl?: string | null;
    displayName: string;
    title: string;
    tempLabel?: string;
    compact?: boolean;
    selected?: boolean;
    onClick?: () => void;
}): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = opts.title;
    btn.setAttribute("aria-label", `${opts.title} — View details`);
    btn.className = `sentinel-radar-avatar-pin${opts.compact ? " is-compact" : ""}${opts.selected ? " is-selected" : ""}`;

    const pulse = document.createElement("span");
    pulse.className = "sentinel-radar-avatar-pulse";
    btn.appendChild(pulse);

    const frame = document.createElement("span");
    frame.className = "sentinel-radar-avatar-frame";

    if (opts.avatarUrl) {
        const img = document.createElement("img");
        img.src = opts.avatarUrl;
        img.alt = opts.displayName;
        img.className = "sentinel-radar-avatar-img";
        img.draggable = false;
        frame.appendChild(img);
    } else {
        const initials = document.createElement("span");
        initials.className = "sentinel-radar-avatar-initials";
        initials.textContent = getInitials(opts.displayName);
        frame.appendChild(initials);
    }
    btn.appendChild(frame);

    if (opts.tempLabel) {
        const badge = document.createElement("span");
        badge.className = "sentinel-radar-avatar-temp";
        badge.textContent = opts.tempLabel;
        btn.appendChild(badge);
    }

    if (opts.onClick) {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            opts.onClick?.();
        });
    }

    return btn;
}

/**
 * Builds an interactive marker for user-added Saved Locations & future Weather Stations.
 */
export function createSavedLocationMarkerElement(opts: {
    name: string;
    icon: string;
    kind: "location" | "station";
    selected?: boolean;
    onClick?: () => void;
}): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = opts.name;
    btn.setAttribute("aria-label", `${opts.name} — View weather details`);
    btn.className = `sentinel-radar-saved-pin${opts.kind === "station" ? " is-station" : ""}${opts.selected ? " is-selected" : ""}`;

    const iconWrap = document.createElement("span");
    iconWrap.className = "sentinel-radar-saved-icon";
    iconWrap.textContent = opts.icon || (opts.kind === "station" ? "📡" : "📍");
    btn.appendChild(iconWrap);

    const label = document.createElement("span");
    label.className = "sentinel-radar-saved-label";
    label.textContent = opts.name;
    btn.appendChild(label);

    if (opts.onClick) {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            opts.onClick?.();
        });
    }

    return btn;
}
