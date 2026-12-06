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
                    "line-color": "rgba(255, 255, 255, 0.42)",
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
                    "line-color": "rgba(255, 255, 255, 0.32)",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.7, 10, 2.0],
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
                    "text-size": ["interpolate", ["linear"], ["zoom"], 4, 10, 9, 13.5],
                },
                paint: {
                    "text-color": "#ffffff",
                    "text-halo-color": "rgba(10, 14, 20, 0.85)",
                    "text-halo-width": 1.5,
                },
            },
        ],
    };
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
