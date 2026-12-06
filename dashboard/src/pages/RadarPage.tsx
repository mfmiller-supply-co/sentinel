import "leaflet/dist/leaflet.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import L from "leaflet";
import {
    AlertTriangle,
    ArrowLeft,
    ChevronLeft,
    ChevronRight,
    Cloud,
    CloudDrizzle,
    CloudRain,
    Crosshair,
    Expand,
    Eye,
    Layers,
    Map as MapIcon,
    Minimize2,
    Minus,
    Pause,
    Play,
    Plus,
    Radio,
    RefreshCw,
    Satellite,
    ShieldAlert,
    Sparkles,
    Target,
    Thermometer,
    Wind,
    X,
} from "lucide-react";
import {
    api,
    type RadarFieldPoint,
    type RadarFieldResponse,
    type RadarFrame,
    type RadarWarningFeature,
    type WeatherAlertItem,
} from "../api/client";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";

type BasemapStyle = "dark" | "light" | "satellite" | "topo";
type PrimaryLayerMode = "radar" | "echo_tops" | "precip_1h" | "precip_24h";
type TimelineMode = "combined" | "live" | "forecast" | "global";

interface ViewportBounds {
    south: number;
    west: number;
    north: number;
    east: number;
}

interface InspectedPoint {
    lat: number;
    lon: number;
    distanceMi: number;
    bearing: string;
    warning?: {
        title: string;
        wfo?: string;
        expire?: string;
    };
}

function formatFrameClock(unixSeconds: number): string {
    return new Date(unixSeconds * 1000).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function haversineMilesAndBearing(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
): { miles: number; bearing: string } {
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const miles = 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x =
        Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const bearing = dirs[Math.round(deg / 45) % 8] ?? "N";
    return { miles, bearing };
}

function tempBadgeColor(tempF: number): string {
    if (tempF <= 20) return "#6366f1";
    if (tempF <= 32) return "#3b82f6";
    if (tempF <= 48) return "#06b6d4";
    if (tempF <= 64) return "#22c55e";
    if (tempF <= 78) return "#eab308";
    if (tempF <= 90) return "#f97316";
    return "#ef4444";
}

function warningPolygonColor(phenomena?: string): { stroke: string; fill: string } {
    const p = (phenomena ?? "").toUpperCase();
    if (p === "TO") return { stroke: "#ef4444", fill: "#ef4444" }; // Tornado Warning
    if (p === "SV") return { stroke: "#f59e0b", fill: "#f59e0b" }; // Severe Thunderstorm Warning
    if (p === "FF") return { stroke: "#22c55e", fill: "#22c55e" }; // Flash Flood Warning
    if (p === "FA" || p === "FL") return { stroke: "#10b981", fill: "#10b981" }; // Flood Warning
    if (p === "SM") return { stroke: "#38bdf8", fill: "#38bdf8" }; // Special Marine Warning
    if (p === "SQ") return { stroke: "#c084fc", fill: "#c084fc" }; // Snow Squall Warning
    return { stroke: "#f97316", fill: "#f97316" };
}

/** Bilinearly interpolate wind vector `(u, v)` in pixels-per-frame from our 5x5 Open-Meteo surface grid. */
function sampleWindVector(
    field: RadarFieldResponse,
    lat: number,
    lon: number,
): { vx: number; vy: number; speed: number } | null {
    const { south, north, west, east, rows, cols, points } = field;
    if (rows < 2 || cols < 2 || points.length < rows * cols) return null;
    if (lat < south || lat > north || lon < west || lon > east) return null;

    const fy = ((lat - south) / (north - south)) * (rows - 1);
    const fx = ((lon - west) / (east - west)) * (cols - 1);
    const r0 = Math.max(0, Math.min(rows - 2, Math.floor(fy)));
    const c0 = Math.max(0, Math.min(cols - 2, Math.floor(fx)));
    const ty = fy - r0;
    const tx = fx - c0;

    const p00 = points[r0 * cols + c0];
    const p10 = points[r0 * cols + c0 + 1];
    const p01 = points[(r0 + 1) * cols + c0];
    const p11 = points[(r0 + 1) * cols + c0 + 1];
    if (!p00 || !p10 || !p01 || !p11) return null;

    const toVec = (pt: RadarFieldPoint) => {
        // Meteorological wind_dir_deg = direction wind blows FROM; particles flow +180 deg
        const rad = (((pt.wind_dir_deg + 180) % 360) * Math.PI) / 180;
        return {
            vx: Math.sin(rad) * pt.wind_speed_mph,
            vy: -Math.cos(rad) * pt.wind_speed_mph,
        };
    };

    const v00 = toVec(p00);
    const v10 = toVec(p10);
    const v01 = toVec(p01);
    const v11 = toVec(p11);

    const vx0 = v00.vx * (1 - tx) + v10.vx * tx;
    const vx1 = v01.vx * (1 - tx) + v11.vx * tx;
    const vy0 = v00.vy * (1 - tx) + v10.vy * tx;
    const vy1 = v01.vy * (1 - tx) + v11.vy * tx;

    const vx = vx0 * (1 - ty) + vx1 * ty;
    const vy = vy0 * (1 - ty) + vy1 * ty;
    const speed = Math.hypot(vx, vy);
    return { vx, vy, speed };
}

function WindStreamlinesCanvas({
    mapRef,
    field,
    enabled,
}: {
    mapRef: React.MutableRefObject<L.Map | null>;
    field: RadarFieldResponse | undefined;
    enabled: boolean;
}) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !enabled || !field) return;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        let width = canvas.clientWidth;
        let height = canvas.clientHeight;
        const syncSize = () => {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            width = canvas.clientWidth;
            height = canvas.clientHeight;
            canvas.width = Math.max(1, Math.floor(width * dpr));
            canvas.height = Math.max(1, Math.floor(height * dpr));
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        syncSize();

        const ro = new ResizeObserver(syncSize);
        ro.observe(canvas);

        const particleCount = 160;
        const particles = Array.from({ length: particleCount }, () => ({
            x: Math.random() * width,
            y: Math.random() * height,
            age: Math.floor(Math.random() * 70),
            maxAge: 50 + Math.floor(Math.random() * 55),
        }));

        let rafId = 0;
        const tick = () => {
            const map = mapRef.current;
            // Subtle trail fade so streamlines look silky without muddying radar
            ctx.globalCompositeOperation = "destination-in";
            ctx.fillStyle = "rgba(0, 0, 0, 0.88)";
            ctx.fillRect(0, 0, width, height);
            ctx.globalCompositeOperation = "source-over";

            if (map && width > 20 && height > 20) {
                for (const p of particles) {
                    p.age += 1;
                    if (p.age > p.maxAge || p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
                        p.x = Math.random() * width;
                        p.y = Math.random() * height;
                        p.age = 0;
                        p.maxAge = 45 + Math.floor(Math.random() * 55);
                        continue;
                    }
                    const ll = map.containerPointToLatLng([p.x, p.y]);
                    const vec = sampleWindVector(field, ll.lat, ll.lng);
                    if (!vec || vec.speed < 0.4) {
                        p.age = p.maxAge;
                        continue;
                    }
                    const scale = 0.14;
                    const nx = p.x + vec.vx * scale;
                    const ny = p.y + vec.vy * scale;

                    const alpha = Math.min(0.88, Math.sin((p.age / p.maxAge) * Math.PI) * 0.9);
                    const strokeColor =
                        vec.speed >= 25
                            ? `rgba(251, 146, 60, ${alpha})`
                            : vec.speed >= 14
                              ? `rgba(56, 189, 248, ${alpha})`
                              : `rgba(226, 232, 240, ${alpha * 0.8})`;

                    ctx.beginPath();
                    ctx.moveTo(p.x, p.y);
                    ctx.lineTo(nx, ny);
                    ctx.strokeStyle = strokeColor;
                    ctx.lineWidth = vec.speed >= 20 ? 1.8 : 1.25;
                    ctx.stroke();

                    p.x = nx;
                    p.y = ny;
                }
            }
            rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);

        return () => {
            window.cancelAnimationFrame(rafId);
            ro.disconnect();
            ctx.clearRect(0, 0, width, height);
        };
    }, [enabled, field, mapRef]);

    if (!enabled) return null;
    return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 z-[410] h-full w-full" />;
}

function RadarLegendBar({ mode }: { mode: PrimaryLayerMode }) {
    if (mode === "echo_tops") {
        return (
            <div className="flex items-center gap-2 text-[10px] font-medium text-white/80">
                <span className="shrink-0 font-mono uppercase">Tops (kft)</span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div
                        className="h-1.5 w-full rounded-full"
                        style={{
                            background:
                                "linear-gradient(90deg, #38bdf8 0%, #22c55e 28%, #eab308 55%, #f97316 78%, #ef4444 100%)",
                        }}
                    />
                    <div className="flex justify-between font-mono text-[9px] text-white/65">
                        <span>10k</span>
                        <span>25k</span>
                        <span>40k</span>
                        <span>55k+</span>
                    </div>
                </div>
            </div>
        );
    }
    if (mode === "precip_1h" || mode === "precip_24h") {
        return (
            <div className="flex items-center gap-2 text-[10px] font-medium text-white/80">
                <span className="shrink-0 font-mono uppercase">
                    {mode === "precip_1h" ? "1h in" : "24h in"}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div
                        className="h-1.5 w-full rounded-full"
                        style={{
                            background:
                                "linear-gradient(90deg, #60a5fa 0%, #2563eb 22%, #22c55e 45%, #eab308 68%, #ef4444 88%, #d946ef 100%)",
                        }}
                    />
                    <div className="flex justify-between font-mono text-[9px] text-white/65">
                        <span>0.1</span>
                        <span>{mode === "precip_1h" ? "0.5" : "1.0"}</span>
                        <span>{mode === "precip_1h" ? "1.5" : "3.0"}</span>
                        <span>{mode === "precip_1h" ? "3+" : "6+"}</span>
                    </div>
                </div>
            </div>
        );
    }
    return (
        <div className="flex items-center gap-2 text-[10px] font-medium text-white/80">
            <span className="shrink-0 font-mono uppercase">dBZ</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div
                    className="h-1.5 w-full rounded-full"
                    style={{
                        background:
                            "linear-gradient(90deg, #38bdf8 0%, #22c55e 22%, #eab308 48%, #f97316 66%, #ef4444 82%, #d946ef 100%)",
                    }}
                />
                <div className="flex justify-between font-mono text-[9px] text-white/65">
                    <span>Light</span>
                    <span>Moderate</span>
                    <span>Heavy</span>
                    <span>Severe</span>
                </div>
            </div>
        </div>
    );
}

function AlertsModalOverlay({
    alerts,
    open,
    onClose,
}: {
    alerts: WeatherAlertItem[];
    open: boolean;
    onClose: () => void;
}) {
    if (!open || alerts.length === 0) return null;
    return (
        <div className="absolute inset-x-3 top-16 z-[640] mx-auto max-h-[65dvh] max-w-xl overflow-y-auto rounded-2xl border border-amber-400/40 bg-slate-950/95 p-4 text-white shadow-2xl backdrop-blur-xl">
            <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-400">
                    <AlertTriangle className="h-4 w-4" />
                    Active NOAA / NWS Alerts ({alerts.length})
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close alerts"
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>
            <div className="space-y-3">
                {alerts.map((a) => (
                    <div
                        key={a.id}
                        className="rounded-xl border border-amber-400/35 bg-amber-500/12 p-3 text-xs"
                    >
                        <div className="font-bold text-amber-300">{a.event}</div>
                        <p className="mt-1 font-medium text-white">{a.headline}</p>
                        {a.area_desc && <p className="mt-1 text-[11px] text-white/65">{a.area_desc}</p>}
                        {a.description && (
                            <p className="mt-1.5 whitespace-pre-line leading-relaxed text-white/85">
                                {a.description}
                            </p>
                        )}
                        {a.instruction && (
                            <p className="mt-2 rounded-lg bg-black/40 p-2 font-medium text-amber-100">
                                {a.instruction}
                            </p>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

export function RadarPage() {
    const { location, configured, data: localWeather } = useLocalWeather();
    const [basemap, setBasemap] = useState<BasemapStyle>("dark");
    const [primaryMode, setPrimaryMode] = useState<PrimaryLayerMode>("radar");
    const [timelineMode, setTimelineMode] = useState<TimelineMode>("combined");
    const [playing, setPlaying] = useState(true);
    const [fastSpeed, setFastSpeed] = useState(false);
    const [frameIdx, setFrameIdx] = useState<number>(-1);
    const [radarOpacity, setRadarOpacity] = useState(0.78);

    // Stackable meteorological overlays
    const [showWarnings, setShowWarnings] = useState(true);
    const [showWindFlow, setShowWindFlow] = useState(false);
    const [showTemps, setShowTemps] = useState(false);
    const [showGoesIr, setShowGoesIr] = useState(false);
    const [showGoesVis, setShowGoesVis] = useState(false);
    const [showRangeRings, setShowRangeRings] = useState(true);

    // UI panels
    const [layersOpen, setLayersOpen] = useState(false);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [zenFullscreen, setZenFullscreen] = useState(false);
    const [inspected, setInspected] = useState<InspectedPoint | null>(null);
    const [bounds, setBounds] = useState<ViewportBounds | null>(null);

    const mapContainerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<L.Map | null>(null);
    const basemapLayerRef = useRef<L.TileLayer | null>(null);
    const labelsLayerRef = useRef<L.TileLayer | null>(null);
    const goesIrLayerRef = useRef<L.TileLayer | null>(null);
    const goesVisLayerRef = useRef<L.TileLayer | null>(null);
    const staticPrimaryLayerRef = useRef<L.TileLayer | null>(null);
    const hazardsLayerRef = useRef<L.TileLayer | null>(null);
    const radarLayersRef = useRef<L.TileLayer[]>([]);
    const warningsGroupRef = useRef<L.LayerGroup | null>(null);
    const tempsGroupRef = useRef<L.LayerGroup | null>(null);
    const homeGroupRef = useRef<L.LayerGroup | null>(null);
    const inspectMarkerRef = useRef<L.CircleMarker | null>(null);

    const homeLat = configured ? location.latitude : 39.8283;
    const homeLon = configured ? location.longitude : -98.5795;
    const defaultZoom = configured ? 7 : 5;

    const {
        data: meta,
        isLoading: metaLoading,
        isFetching: metaFetching,
        refetch: refetchMeta,
    } = useQuery({
        queryKey: ["weather-radar-meta", homeLat.toFixed(3), homeLon.toFixed(3)],
        queryFn: () => api.getWeatherRadarMeta(homeLat, homeLon),
        staleTime: 2 * 60_000,
        refetchInterval: 4 * 60_000,
    });

    const { data: warningsGeoJson } = useQuery({
        queryKey: ["weather-radar-warnings"],
        queryFn: api.getWeatherRadarWarnings,
        enabled: showWarnings,
        staleTime: 90_000,
        refetchInterval: 2 * 60_000,
    });

    const needSurfaceField = (showWindFlow || showTemps) && bounds !== null;
    const { data: surfaceField } = useQuery({
        queryKey: [
            "weather-radar-field",
            bounds ? Math.round(bounds.south * 2) : 0,
            bounds ? Math.round(bounds.west * 2) : 0,
            bounds ? Math.round(bounds.north * 2) : 0,
            bounds ? Math.round(bounds.east * 2) : 0,
        ],
        queryFn: () => {
            const b = bounds ?? {
                south: homeLat - 3,
                west: homeLon - 4,
                north: homeLat + 3,
                east: homeLon + 4,
            };
            return api.getWeatherRadarField(b);
        },
        enabled: needSurfaceField,
        staleTime: 4 * 60_000,
    });

    // Build active timeline frames based on TimelineMode
    const frames: RadarFrame[] = useMemo(() => {
        if (!meta) return [];
        if (timelineMode === "global" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        if (timelineMode === "live") {
            return meta.nexrad_frames;
        }
        if (timelineMode === "forecast") {
            return meta.forecast_frames;
        }
        // Combined Past (-50m -> Live NEXRAD) + Future (+15m -> +12h NOAA HRRR)
        if (!meta.nexrad_available && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        return [...meta.nexrad_frames, ...meta.forecast_frames];
    }, [meta, timelineMode]);

    const liveFrameIndex = useMemo(() => {
        const idx = frames.findIndex((f) => f.kind === "live");
        return idx >= 0 ? idx : Math.max(0, frames.length - 1);
    }, [frames]);

    const safeIdx = useMemo(() => {
        if (frames.length === 0) return 0;
        if (frameIdx < 0 || frameIdx >= frames.length) return liveFrameIndex;
        return frameIdx;
    }, [frameIdx, frames.length, liveFrameIndex]);

    const currentFrame = frames[safeIdx];

    // Smooth playback timer when on Doppler Radar primary mode
    useEffect(() => {
        if (primaryMode !== "radar" || !playing || frames.length <= 1) return;
        const isLiveDwell = currentFrame?.kind === "live";
        const isEndDwell = safeIdx >= frames.length - 1;
        const stepMs = fastSpeed ? 360 : 620;
        const delayMs = isLiveDwell || isEndDwell ? (fastSpeed ? 900 : 1350) : stepMs;

        const timer = window.setTimeout(() => {
            setFrameIdx((prev) => {
                const cur = prev < 0 || prev >= frames.length ? liveFrameIndex : prev;
                return (cur + 1) % frames.length;
            });
        }, delayMs);

        return () => window.clearTimeout(timer);
    }, [currentFrame?.kind, fastSpeed, frames.length, liveFrameIndex, playing, primaryMode, safeIdx]);

    // Escape exits Zen fullscreen
    useEffect(() => {
        if (!zenFullscreen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setZenFullscreen(false);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [zenFullscreen]);

    const syncViewportBounds = useCallback((map: L.Map) => {
        const b = map.getBounds();
        setBounds({
            south: b.getSouth(),
            west: b.getWest(),
            north: b.getNorth(),
            east: b.getEast(),
        });
    }, []);

    // Mount Leaflet map once
    useEffect(() => {
        const el = mapContainerRef.current;
        if (!el) return;

        const map = L.map(el, {
            center: [homeLat, homeLon],
            zoom: defaultZoom,
            minZoom: 3,
            maxZoom: 11,
            zoomControl: false,
            scrollWheelZoom: true,
            attributionControl: true,
            fadeAnimation: false,
            zoomAnimation: true,
        });

        if (map.attributionControl) {
            map.attributionControl.setPrefix(false);
        }

        const satPane = map.createPane("sentinelSatPane");
        satPane.style.zIndex = "220";
        satPane.style.pointerEvents = "none";

        const radarPane = map.createPane("sentinelRadarPane");
        radarPane.style.zIndex = "260";
        radarPane.style.pointerEvents = "none";

        const hazardsPane = map.createPane("sentinelHazardsPane");
        hazardsPane.style.zIndex = "320";
        hazardsPane.style.pointerEvents = "none";

        const warningsPane = map.createPane("sentinelWarningsPane");
        warningsPane.style.zIndex = "360";

        const labelsPane = map.createPane("sentinelLabelsPane");
        labelsPane.style.zIndex = "430";
        labelsPane.style.pointerEvents = "none";

        const tempsPane = map.createPane("sentinelTempsPane");
        tempsPane.style.zIndex = "460";
        tempsPane.style.pointerEvents = "none";

        const homePane = map.createPane("sentinelHomePane");
        homePane.style.zIndex = "500";
        homePane.style.pointerEvents = "none";

        warningsGroupRef.current = L.layerGroup().addTo(map);
        tempsGroupRef.current = L.layerGroup().addTo(map);
        homeGroupRef.current = L.layerGroup().addTo(map);
        mapRef.current = map;

        const handleMoveEnd = () => syncViewportBounds(map);
        map.on("moveend", handleMoveEnd);
        map.on("click", (ev: L.LeafletMouseEvent) => {
            const { lat, lng } = ev.latlng;
            const dist = haversineMilesAndBearing(homeLat, homeLon, lat, lng);
            setInspected({
                lat,
                lon: lng,
                distanceMi: dist.miles,
                bearing: dist.bearing,
            });
            if (inspectMarkerRef.current) {
                inspectMarkerRef.current.setLatLng([lat, lng]);
            } else {
                inspectMarkerRef.current = L.circleMarker([lat, lng], {
                    radius: 6,
                    color: "#ffffff",
                    weight: 2,
                    fillColor: "#38bdf8",
                    fillOpacity: 0.9,
                    pane: "sentinelHomePane",
                }).addTo(map);
            }
        });

        const ro = new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
        });
        ro.observe(el);

        // Initial viewport bounds capture via async frame to satisfy React Compiler effect rules
        const raf = window.requestAnimationFrame(() => syncViewportBounds(map));

        return () => {
            window.cancelAnimationFrame(raf);
            ro.disconnect();
            radarLayersRef.current = [];
            basemapLayerRef.current = null;
            labelsLayerRef.current = null;
            goesIrLayerRef.current = null;
            goesVisLayerRef.current = null;
            staticPrimaryLayerRef.current = null;
            hazardsLayerRef.current = null;
            warningsGroupRef.current = null;
            tempsGroupRef.current = null;
            homeGroupRef.current = null;
            inspectMarkerRef.current = null;
            mapRef.current = null;
            map.remove();
        };
    }, [defaultZoom, homeLat, homeLon, syncViewportBounds]);

    // Sync Basemap + Labels-Above-Radar
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        if (basemapLayerRef.current) {
            map.removeLayer(basemapLayerRef.current);
            basemapLayerRef.current = null;
        }
        if (labelsLayerRef.current) {
            map.removeLayer(labelsLayerRef.current);
            labelsLayerRef.current = null;
        }

        const darkUrl = meta?.basemap_dark_url ?? "/api/v1/weather/radar/tile/basemap-dark/{z}/{x}/{y}?v=2";
        const darkLabelsUrl =
            meta?.basemap_dark_labels_url ?? "/api/v1/weather/radar/tile/basemap-labels-dark/{z}/{x}/{y}?v=2";
        const lightUrl =
            meta?.basemap_light_url ?? "/api/v1/weather/radar/tile/basemap-light/{z}/{x}/{y}?v=2";
        const lightLabelsUrl =
            meta?.basemap_light_labels_url ??
            "/api/v1/weather/radar/tile/basemap-labels-light/{z}/{x}/{y}?v=2";
        const satUrl =
            meta?.basemap_satellite_url ?? "/api/v1/weather/radar/tile/basemap-satellite/{z}/{x}/{y}";
        const topoUrl = meta?.basemap_topo_url ?? "/api/v1/weather/radar/tile/basemap-topo/{z}/{x}/{y}";

        const baseUrl =
            basemap === "light"
                ? lightUrl
                : basemap === "satellite"
                  ? satUrl
                  : basemap === "topo"
                    ? topoUrl
                    : darkUrl;

        const attribution = "Tiles &copy; Esri &middot; NOAA NEXRAD / HRRR / MRMS / GOES / NWS";

        basemapLayerRef.current = L.tileLayer(baseUrl, {
            tileSize: 256,
            maxNativeZoom: 12,
            maxZoom: 12,
            minZoom: 2,
            attribution,
        }).addTo(map);

        if (basemap !== "topo") {
            const lblUrl = basemap === "light" ? lightLabelsUrl : darkLabelsUrl;
            labelsLayerRef.current = L.tileLayer(lblUrl, {
                tileSize: 256,
                maxNativeZoom: 12,
                maxZoom: 12,
                minZoom: 2,
                pane: "sentinelLabelsPane",
            }).addTo(map);
        }
    }, [basemap, meta]);

    // Sync GOES IR & GOES Visible Satellite Overlays
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        const irUrl = meta?.satellite_tile_url ?? "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}?v=2";
        if (showGoesIr) {
            if (!goesIrLayerRef.current) {
                goesIrLayerRef.current = L.tileLayer(irUrl, {
                    tileSize: 256,
                    maxNativeZoom: 8,
                    maxZoom: 12,
                    minZoom: 2,
                    opacity: 0.48,
                    pane: "sentinelSatPane",
                }).addTo(map);
            }
        } else if (goesIrLayerRef.current) {
            map.removeLayer(goesIrLayerRef.current);
            goesIrLayerRef.current = null;
        }

        const visUrl = meta?.satellite_vis_tile_url ?? "/api/v1/weather/radar/tile/goes-vis/{z}/{x}/{y}";
        if (showGoesVis) {
            if (!goesVisLayerRef.current) {
                goesVisLayerRef.current = L.tileLayer(visUrl, {
                    tileSize: 256,
                    maxNativeZoom: 8,
                    maxZoom: 12,
                    minZoom: 2,
                    opacity: 0.45,
                    pane: "sentinelSatPane",
                }).addTo(map);
            }
        } else if (goesVisLayerRef.current) {
            map.removeLayer(goesVisLayerRef.current);
            goesVisLayerRef.current = null;
        }
    }, [meta, showGoesIr, showGoesVis]);

    // Sync Official NOAA NWS Hazards County Overlay + Interactive Storm-Based Warning Polygons
    useEffect(() => {
        const map = mapRef.current;
        const group = warningsGroupRef.current;
        if (!map || !group) return;

        const hazardsUrl = meta?.nws_hazards_tile_url ?? "/api/v1/weather/radar/tile/nws-hazards/{z}/{x}/{y}";

        if (showWarnings) {
            if (!hazardsLayerRef.current) {
                hazardsLayerRef.current = L.tileLayer(hazardsUrl, {
                    tileSize: 256,
                    maxNativeZoom: 11,
                    maxZoom: 12,
                    minZoom: 3,
                    opacity: 0.46,
                    pane: "sentinelHazardsPane",
                }).addTo(map);
            }
        } else if (hazardsLayerRef.current) {
            map.removeLayer(hazardsLayerRef.current);
            hazardsLayerRef.current = null;
        }

        group.clearLayers();
        if (!showWarnings || !warningsGeoJson?.features?.length) return;

        for (const feat of warningsGeoJson.features as RadarWarningFeature[]) {
            const colors = warningPolygonColor(feat.properties?.phenomena);
            const geo = L.geoJSON(feat as unknown as GeoJSON.GeoJsonObject, {
                pane: "sentinelWarningsPane",
                style: {
                    color: colors.stroke,
                    weight: 2.2,
                    fillColor: colors.fill,
                    fillOpacity: 0.24,
                },
            });
            geo.on("click", (ev: L.LeafletMouseEvent) => {
                L.DomEvent.stopPropagation(ev);
                const dist = haversineMilesAndBearing(homeLat, homeLon, ev.latlng.lat, ev.latlng.lng);
                setInspected({
                    lat: ev.latlng.lat,
                    lon: ev.latlng.lng,
                    distanceMi: dist.miles,
                    bearing: dist.bearing,
                    warning: {
                        title: feat.properties?.ps ?? "Active NWS Warning",
                        wfo: feat.properties?.wfo,
                        expire: feat.properties?.expire,
                    },
                });
            });
            geo.addTo(group);
        }
    }, [homeLat, homeLon, meta, showWarnings, warningsGeoJson]);

    // Sync Surface Temperature Pill Grid Overlay
    useEffect(() => {
        const group = tempsGroupRef.current;
        if (!group) return;
        group.clearLayers();
        if (!showTemps || !surfaceField?.points?.length) return;

        const unit = location.unit;
        for (const pt of surfaceField.points) {
            const tempVal = unit === "C" ? Math.round(((pt.temp_f - 32) * 5) / 9) : Math.round(pt.temp_f);
            const bg = tempBadgeColor(pt.temp_f);
            const icon = L.divIcon({
                className: "",
                html: `<div style="background:${bg};color:#fff;font-family:var(--font-mono);font-size:11px;font-weight:700;padding:2px 6px;border-radius:999px;border:1.5px solid rgba(255,255,255,0.65);box-shadow:0 2px 8px rgba(0,0,0,0.45);white-space:nowrap;transform:translate(-50%,-50%);display:inline-block;">${tempVal}°</div>`,
                iconSize: [0, 0],
            });
            L.marker([pt.lat, pt.lon], {
                icon,
                interactive: false,
                pane: "sentinelTempsPane",
            }).addTo(group);
        }
    }, [location.unit, showTemps, surfaceField]);

    // Sync Home Pin + 25mi / 50mi / 100mi Range Rings
    useEffect(() => {
        const group = homeGroupRef.current;
        if (!group) return;
        group.clearLayers();
        if (!configured) return;

        if (showRangeRings) {
            const ringColor =
                basemap === "light" || basemap === "topo"
                    ? "rgba(15, 23, 42, 0.35)"
                    : "rgba(148, 163, 184, 0.38)";
            for (const miles of [25, 50, 100]) {
                L.circle([homeLat, homeLon], {
                    radius: miles * 1609.344,
                    color: ringColor,
                    weight: 1,
                    dashArray: miles === 50 ? "5 5" : "3 6",
                    fill: false,
                    interactive: false,
                    pane: "sentinelHomePane",
                }).addTo(group);
            }
        }

        const icon = L.divIcon({
            className: "",
            html: `<div class="sentinel-radar-home-pin" title="${location.label.replaceAll('"', "")}"></div>`,
            iconSize: [18, 18],
            iconAnchor: [9, 9],
        });
        L.marker([homeLat, homeLon], {
            icon,
            interactive: false,
            pane: "sentinelHomePane",
        }).addTo(group);
    }, [basemap, configured, homeLat, homeLon, location.label, showRangeRings]);

    // Sync Animated Radar Frame Layers (when primaryMode === "radar") OR Static MRMS/Echo Tops Layer
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        for (const old of radarLayersRef.current) {
            map.removeLayer(old);
        }
        radarLayersRef.current = [];

        if (staticPrimaryLayerRef.current) {
            map.removeLayer(staticPrimaryLayerRef.current);
            staticPrimaryLayerRef.current = null;
        }

        if (primaryMode === "radar") {
            if (frames.length === 0) return;
            radarLayersRef.current = frames.map((frame) =>
                L.tileLayer(frame.tile_url, {
                    tileSize: 256,
                    maxNativeZoom: frame.id.startsWith("rv-") ? 7 : frame.id.startsWith("hrrr-") ? 9 : 12,
                    maxZoom: 12,
                    minZoom: 2,
                    opacity: 0,
                    pane: "sentinelRadarPane",
                    updateWhenIdle: false,
                    keepBuffer: 2,
                }).addTo(map),
            );
        } else {
            const staticUrl =
                primaryMode === "echo_tops"
                    ? (meta?.echo_tops_tile_url ?? "/api/v1/weather/radar/tile/nexrad-eet/{z}/{x}/{y}")
                    : primaryMode === "precip_1h"
                      ? (meta?.precip_1h_tile_url ?? "/api/v1/weather/radar/tile/mrms-p1h/{z}/{x}/{y}")
                      : (meta?.precip_24h_tile_url ?? "/api/v1/weather/radar/tile/mrms-p24h/{z}/{x}/{y}");

            staticPrimaryLayerRef.current = L.tileLayer(staticUrl, {
                tileSize: 256,
                maxNativeZoom: 10,
                maxZoom: 12,
                minZoom: 2,
                opacity: radarOpacity,
                pane: "sentinelRadarPane",
            }).addTo(map);
        }
    }, [frames, meta, primaryMode, radarOpacity]);

    // Instant zero-flicker crossfade opacity on frame switch
    useEffect(() => {
        if (primaryMode !== "radar") return;
        const layers = radarLayersRef.current;
        if (layers.length === 0 || frames.length === 0) return;
        const clamped = Math.max(0, Math.min(safeIdx, layers.length - 1));
        for (let i = 0; i < layers.length; i += 1) {
            const layer = layers[i];
            if (!layer) continue;
            layer.setOpacity(i === clamped ? radarOpacity : 0);
        }
    }, [frames, primaryMode, radarOpacity, safeIdx]);

    const zoomBy = (delta: number) => {
        const m = mapRef.current;
        if (!m) return;
        m.setZoom(Math.max(3, Math.min(11, m.getZoom() + delta)));
    };

    const recenterHome = () => {
        mapRef.current?.setView([homeLat, homeLon], configured ? 8 : 5, { animate: true });
    };

    const stepFrame = (delta: number) => {
        if (frames.length === 0) return;
        setPlaying(false);
        setFrameIdx((prev) => {
            const cur = prev < 0 || prev >= frames.length ? liveFrameIndex : prev;
            return (cur + delta + frames.length) % frames.length;
        });
    };

    const alerts = meta?.alerts ?? [];
    const weatherCond = describeWmoCode(localWeather?.current.weatherCode ?? 0);
    const activeOverlayCount =
        Number(showWarnings) +
        Number(showWindFlow) +
        Number(showTemps) +
        Number(showGoesIr) +
        Number(showGoesVis);

    const liveDividerPct =
        frames.length > 1 && timelineMode === "combined"
            ? (liveFrameIndex / (frames.length - 1)) * 100
            : null;

    const studioContent = (
        <div
            className={
                zenFullscreen
                    ? "fixed inset-0 z-[125] h-[100dvh] w-screen overflow-hidden bg-[#0d1117]"
                    : "relative h-[calc(var(--app-height)-3.75rem)] w-full overflow-hidden bg-[#0d1117] md:h-full md:min-h-[calc(100dvh-2rem)]"
            }
        >
            {/* Full-Bleed Leaflet Radar Map */}
            <div
                ref={mapContainerRef}
                className="sentinel-radar-map h-full w-full select-none"
                data-ptr-ignore="true"
                onTouchStart={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
            />

            {/* Animated 60fps Live Wind Streamlines Canvas */}
            <WindStreamlinesCanvas mapRef={mapRef} field={surfaceField} enabled={showWindFlow} />

            {/* Loading Indicator */}
            {metaLoading && (
                <div className="pointer-events-none absolute inset-0 z-[560] flex items-center justify-center bg-black/35 backdrop-blur-[2px]">
                    <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/80 px-4 py-2 text-xs font-semibold text-white shadow-xl">
                        <Radio className="h-4 w-4 animate-pulse text-emerald-400" />
                        Connecting to NOAA NEXRAD &amp; HRRR…
                    </div>
                </div>
            )}

            {/* TOP FLOATING HUD BAR */}
            <div
                className={`pointer-events-none absolute inset-x-3 z-[580] flex flex-wrap items-start justify-between gap-2 ${
                    zenFullscreen ? "top-[max(0.75rem,env(safe-area-inset-top))]" : "top-3"
                }`}
            >
                {/* Left: Back to Weather + Location/Status Pill + Alerts */}
                <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
                    {!zenFullscreen && (
                        <Link
                            to="/weather"
                            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/18 bg-black/72 px-3 text-xs font-semibold text-white shadow-lg backdrop-blur-md transition hover:bg-black/90"
                        >
                            <ArrowLeft className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Weather</span>
                        </Link>
                    )}

                    <div className="inline-flex h-9 items-center gap-2 rounded-full border border-white/18 bg-black/72 px-3 text-xs text-white shadow-lg backdrop-blur-md">
                        <span
                            className={`h-2 w-2 rounded-full ${
                                primaryMode !== "radar"
                                    ? "bg-sky-400"
                                    : currentFrame?.kind === "forecast" || currentFrame?.kind === "nowcast"
                                      ? "bg-violet-400"
                                      : currentFrame?.kind === "live"
                                        ? "animate-pulse bg-emerald-400"
                                        : "bg-sky-400"
                            }`}
                        />
                        <span className="max-w-[120px] truncate font-bold sm:max-w-[180px]">
                            {location.label}
                        </span>
                        {localWeather && (
                            <span className="hidden border-l border-white/15 pl-2 font-mono text-[11px] text-white/80 sm:inline">
                                {localWeather.current.temperature}°{location.unit} · {weatherCond.label}
                            </span>
                        )}
                    </div>

                    {alerts.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setAlertsOpen((v) => !v)}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-amber-400/55 bg-amber-950/88 px-3 text-xs font-bold text-amber-200 shadow-lg backdrop-blur-md transition hover:bg-amber-900"
                        >
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                            <span className="max-w-[140px] truncate">{alerts[0]?.event}</span>
                            {alerts.length > 1 && <span>+{alerts.length - 1}</span>}
                        </button>
                    )}
                </div>

                {/* Right: Quick Layer Pills (Desktop) + Layers Drawer + Immersive Fullscreen */}
                <div className="pointer-events-auto flex items-center gap-1.5">
                    <div className="hidden items-center gap-1 rounded-full border border-white/15 bg-black/70 p-1 text-[11px] font-semibold text-white shadow-lg backdrop-blur-md lg:flex">
                        {(
                            [
                                { id: "radar", label: "Doppler", icon: Radio },
                                { id: "echo_tops", label: "Echo Tops", icon: Sparkles },
                                { id: "precip_1h", label: "1h Rain", icon: CloudDrizzle },
                                { id: "precip_24h", label: "24h Rain", icon: CloudRain },
                            ] as const
                        ).map((item) => {
                            const Icon = item.icon;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => setPrimaryMode(item.id)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 transition ${
                                        primaryMode === item.id
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-white/80 hover:bg-white/10 hover:text-white"
                                    }`}
                                >
                                    <Icon className="h-3 w-3" />
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        onClick={() => setLayersOpen((v) => !v)}
                        className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-bold shadow-lg backdrop-blur-md transition ${
                            layersOpen
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border-white/18 bg-black/72 text-white hover:bg-black/90"
                        }`}
                    >
                        <Layers className="h-3.5 w-3.5" />
                        <span>Overlays</span>
                        {activeOverlayCount > 0 && (
                            <span className="rounded-full bg-white/20 px-1.5 py-0.2 font-mono text-[10px]">
                                {activeOverlayCount}
                            </span>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => setZenFullscreen((v) => !v)}
                        title={zenFullscreen ? "Exit immersive full-screen" : "Immersive full-screen"}
                        aria-label={zenFullscreen ? "Exit immersive full-screen" : "Immersive full-screen"}
                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/18 bg-black/72 text-white shadow-lg backdrop-blur-md transition hover:bg-black/90"
                    >
                        {zenFullscreen ? <Minimize2 className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                    </button>
                </div>
            </div>

            {/* WHISPER-THIN FLOATING LEGEND PILL (Top-Left beneath header, zero bottom clutter!) */}
            <div
                className={`pointer-events-none absolute left-3 z-[550] w-[172px] rounded-full border border-white/12 bg-black/58 px-2.5 py-1 shadow-md backdrop-blur-md sm:w-[210px] ${
                    zenFullscreen ? "top-[calc(max(0.75rem,env(safe-area-inset-top))+2.85rem)]" : "top-14"
                }`}
            >
                <RadarLegendBar mode={primaryMode} />
            </div>

            {/* RIGHT FLOATING MAP ZOOM & RECENTER CONTROLS */}
            <div className="pointer-events-auto absolute top-1/2 right-2.5 z-[560] flex -translate-y-1/2 flex-col gap-1.5 sm:right-3">
                <button
                    type="button"
                    onClick={() => zoomBy(1)}
                    aria-label="Zoom in"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/18 bg-black/68 text-white shadow-lg backdrop-blur-md transition hover:bg-black/90 sm:h-9 sm:w-9"
                >
                    <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={() => zoomBy(-1)}
                    aria-label="Zoom out"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/18 bg-black/68 text-white shadow-lg backdrop-blur-md transition hover:bg-black/90 sm:h-9 sm:w-9"
                >
                    <Minus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={recenterHome}
                    aria-label="Re-center on home"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/18 bg-black/68 text-white shadow-lg backdrop-blur-md transition hover:bg-black/90 sm:h-9 sm:w-9"
                >
                    <Crosshair className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={() => void refetchMeta()}
                    aria-label="Refresh radar"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/18 bg-black/68 text-white shadow-lg backdrop-blur-md transition hover:bg-black/90 sm:h-9 sm:w-9"
                >
                    <RefreshCw className={`h-3.5 w-3.5 ${metaFetching ? "animate-spin" : ""}`} />
                </button>
            </div>

            {/* CLICKED POINT / WARNING INSPECTOR PILL */}
            {inspected && (
                <div className="pointer-events-auto absolute top-16 left-3 z-[590] max-w-[290px] rounded-2xl border border-white/20 bg-slate-950/90 p-3 text-xs text-white shadow-2xl backdrop-blur-xl">
                    <div className="flex items-start justify-between gap-2">
                        <div>
                            {inspected.warning ? (
                                <div className="font-bold text-amber-300">{inspected.warning.title}</div>
                            ) : (
                                <div className="font-bold text-sky-300">
                                    {inspected.distanceMi.toFixed(1)} mi {inspected.bearing} of Home
                                </div>
                            )}
                            <div className="mt-0.5 font-mono text-[10.5px] text-white/65">
                                {inspected.lat.toFixed(3)}°, {inspected.lon.toFixed(3)}°
                                {inspected.warning?.wfo ? ` · NWS ${inspected.warning.wfo}` : ""}
                            </div>
                            {inspected.warning?.expire && (
                                <div className="mt-1 text-[10.5px] text-amber-200/90">
                                    Expires{" "}
                                    {new Date(inspected.warning.expire).toLocaleTimeString([], {
                                        hour: "numeric",
                                        minute: "2-digit",
                                    })}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                setInspected(null);
                                if (inspectMarkerRef.current && mapRef.current) {
                                    mapRef.current.removeLayer(inspectMarkerRef.current);
                                    inspectMarkerRef.current = null;
                                }
                            }}
                            aria-label="Close point inspector"
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-white/65 hover:bg-white/10 hover:text-white"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/* ACTIVE ALERTS DRAWER */}
            <AlertsModalOverlay alerts={alerts} open={alertsOpen} onClose={() => setAlertsOpen(false)} />

            {/* LAYERS & OVERLAYS DRAWER (Right Panel on Desktop, Bottom Sheet on Mobile) */}
            {layersOpen && (
                <div className="pointer-events-auto absolute inset-x-3 bottom-32 z-[620] max-h-[62dvh] overflow-y-auto rounded-3xl border border-white/18 bg-slate-950/92 p-4 text-white shadow-2xl backdrop-blur-xl sm:inset-x-auto sm:top-16 sm:right-3 sm:bottom-auto sm:w-[320px]">
                    <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white/80">
                            <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Layers &amp; Overlays
                        </div>
                        <button
                            type="button"
                            onClick={() => setLayersOpen(false)}
                            aria-label="Close overlays"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    <div className="space-y-4 text-xs">
                        {/* Primary Weather Product */}
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                                Primary Product
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {(
                                    [
                                        { id: "radar", label: "Doppler + HRRR", icon: Radio },
                                        { id: "echo_tops", label: "Echo Tops", icon: Sparkles },
                                        { id: "precip_1h", label: "1h Rainfall", icon: CloudDrizzle },
                                        { id: "precip_24h", label: "24h Rainfall", icon: CloudRain },
                                    ] as const
                                ).map((opt) => {
                                    const Icon = opt.icon;
                                    const active = primaryMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setPrimaryMode(opt.id)}
                                            className={`flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left font-semibold transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)]/20 text-white"
                                                    : "border-white/12 bg-white/5 text-white/75 hover:bg-white/10"
                                            }`}
                                        >
                                            <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate">{opt.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Stackable Real-Time Overlays */}
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                                Stackable Overlays
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {[
                                    {
                                        label: "NWS Warnings",
                                        active: showWarnings,
                                        toggle: () => setShowWarnings((v) => !v),
                                        icon: ShieldAlert,
                                        color: "text-amber-400",
                                    },
                                    {
                                        label: "Wind Streamlines",
                                        active: showWindFlow,
                                        toggle: () => setShowWindFlow((v) => !v),
                                        icon: Wind,
                                        color: "text-sky-400",
                                    },
                                    {
                                        label: "Surface Temps",
                                        active: showTemps,
                                        toggle: () => setShowTemps((v) => !v),
                                        icon: Thermometer,
                                        color: "text-orange-400",
                                    },
                                    {
                                        label: "GOES IR Clouds",
                                        active: showGoesIr,
                                        toggle: () => {
                                            setShowGoesIr((v) => {
                                                if (!v) setShowGoesVis(false);
                                                return !v;
                                            });
                                        },
                                        icon: Cloud,
                                        color: "text-violet-400",
                                    },
                                    {
                                        label: "GOES Visible",
                                        active: showGoesVis,
                                        toggle: () => {
                                            setShowGoesVis((v) => {
                                                if (!v) setShowGoesIr(false);
                                                return !v;
                                            });
                                        },
                                        icon: Eye,
                                        color: "text-cyan-300",
                                    },
                                    {
                                        label: "25/50/100mi Rings",
                                        active: showRangeRings,
                                        toggle: () => setShowRangeRings((v) => !v),
                                        icon: Target,
                                        color: "text-emerald-400",
                                    },
                                ].map((item) => {
                                    const Icon = item.icon;
                                    return (
                                        <button
                                            key={item.label}
                                            type="button"
                                            onClick={item.toggle}
                                            className={`flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left font-semibold transition ${
                                                item.active
                                                    ? "border-sky-400/60 bg-sky-500/20 text-white"
                                                    : "border-white/12 bg-white/5 text-white/70 hover:bg-white/10"
                                            }`}
                                        >
                                            <Icon className={`h-3.5 w-3.5 shrink-0 ${item.color}`} />
                                            <span className="truncate">{item.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Basemap Style */}
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                                Map Style (Zero-Key Free)
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                                {(
                                    [
                                        { id: "dark", label: "Dark", icon: MapIcon },
                                        { id: "light", label: "Light", icon: MapIcon },
                                        { id: "satellite", label: "Satellite", icon: Satellite },
                                        { id: "topo", label: "Terrain", icon: MapIcon },
                                    ] as const
                                ).map((bm) => (
                                    <button
                                        key={bm.id}
                                        type="button"
                                        onClick={() => setBasemap(bm.id)}
                                        className={`cursor-pointer rounded-xl border px-2 py-2 text-center text-[11px] font-semibold transition ${
                                            basemap === bm.id
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-white/12 bg-white/5 text-white/75 hover:bg-white/10"
                                        }`}
                                    >
                                        {bm.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Radar Timeline Source */}
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                                Radar Source &amp; Range
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {(
                                    [
                                        { id: "combined", label: "Past + HRRR (+12h)" },
                                        { id: "live", label: "NEXRAD Live (-50m)" },
                                        { id: "forecast", label: "HRRR Forecast (+12h)" },
                                        { id: "global", label: "RainViewer Global 2h" },
                                    ] as const
                                ).map((m) => (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                            setPrimaryMode("radar");
                                            setTimelineMode(m.id);
                                            setFrameIdx(-1);
                                        }}
                                        className={`cursor-pointer rounded-xl border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                                            timelineMode === m.id && primaryMode === "radar"
                                                ? "border-[var(--accent)] bg-[var(--accent)]/20 text-white"
                                                : "border-white/12 bg-white/5 text-white/75 hover:bg-white/10"
                                        }`}
                                    >
                                        {m.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Radar Opacity Slider */}
                        <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                                <span>Radar Opacity</span>
                                <span className="font-mono text-white">
                                    {Math.round(radarOpacity * 100)}%
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0.3}
                                max={0.95}
                                step={0.05}
                                value={radarOpacity}
                                onChange={(e) => setRadarOpacity(Number(e.target.value))}
                                className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* ULTRA-SLIM BOTTOM FLOATING TIMELINE + FORECAST DOCK */}
            <div
                className={`pointer-events-auto absolute inset-x-3 z-[580] mx-auto max-w-2xl rounded-2xl border border-white/15 bg-slate-950/78 px-3 py-2 text-white shadow-2xl backdrop-blur-xl ${
                    zenFullscreen
                        ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
                        : "bottom-[calc(5.2rem+env(safe-area-inset-bottom,0px))] md:bottom-4"
                }`}
            >
                {primaryMode === "radar" ? (
                    <div className="space-y-1.5">
                        {/* Row 1: Compact 3-way Mode Pill + Live Clock (guaranteed single line on mobile) */}
                        <div className="flex items-center justify-between gap-2">
                            <div className="inline-flex shrink-0 items-center rounded-full border border-white/12 bg-white/6 p-0.5 text-[10.5px] font-semibold">
                                {(
                                    [
                                        { id: "combined", label: "Both" },
                                        { id: "live", label: "Live" },
                                        { id: "forecast", label: "+12h" },
                                    ] as const
                                ).map((m) => (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                            setTimelineMode(m.id);
                                            setFrameIdx(-1);
                                        }}
                                        className={`cursor-pointer rounded-full px-2.5 py-0.5 transition ${
                                            timelineMode === m.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-white/75 hover:text-white"
                                        }`}
                                    >
                                        {m.label}
                                    </button>
                                ))}
                            </div>

                            <div className="flex min-w-0 items-center gap-1.5">
                                {currentFrame && (
                                    <div className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-bold tabular-nums">
                                        <span>{formatFrameClock(currentFrame.timestamp)}</span>
                                        <span
                                            className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                                currentFrame.kind === "live"
                                                    ? "bg-emerald-500/25 text-emerald-300"
                                                    : currentFrame.kind === "forecast" ||
                                                        currentFrame.kind === "nowcast"
                                                      ? "bg-violet-500/30 text-violet-200"
                                                      : "bg-sky-500/25 text-sky-200"
                                            }`}
                                        >
                                            {currentFrame.label}
                                        </span>
                                    </div>
                                )}
                                {currentFrame?.kind !== "live" && timelineMode !== "forecast" && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setPlaying(false);
                                            setFrameIdx(liveFrameIndex);
                                        }}
                                        className="cursor-pointer rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[9.5px] font-bold text-emerald-300 hover:bg-emerald-500/30"
                                    >
                                        NOW
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Row 2: Play/Pause + Step + Scrubber with LIVE divider + Speed */}
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setPlaying((p) => !p)}
                                aria-label={playing ? "Pause radar" : "Play radar"}
                                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow transition active:scale-95"
                            >
                                {playing ? (
                                    <Pause className="h-3.5 w-3.5" />
                                ) : (
                                    <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
                                )}
                            </button>

                            <button
                                type="button"
                                onClick={() => stepFrame(-1)}
                                aria-label="Previous frame"
                                className="hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/12 bg-white/8 text-white/85 hover:bg-white/15 sm:flex"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>

                            <div className="relative flex min-w-0 flex-1 items-center">
                                {liveDividerPct !== null && (
                                    <div
                                        title="Current Live Time"
                                        className="pointer-events-none absolute top-1/2 z-10 h-3.5 w-0.5 -translate-y-1/2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]"
                                        style={{ left: `${liveDividerPct}%` }}
                                    />
                                )}
                                <input
                                    type="range"
                                    min={0}
                                    max={Math.max(0, frames.length - 1)}
                                    value={safeIdx}
                                    onChange={(e) => {
                                        setPlaying(false);
                                        setFrameIdx(Number(e.target.value));
                                    }}
                                    aria-label="Radar forecast timeline scrubber"
                                    className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                                />
                            </div>

                            <button
                                type="button"
                                onClick={() => stepFrame(1)}
                                aria-label="Next frame"
                                className="hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/12 bg-white/8 text-white/85 hover:bg-white/15 sm:flex"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>

                            <button
                                type="button"
                                onClick={() => setFastSpeed((f) => !f)}
                                className="shrink-0 cursor-pointer rounded-full border border-white/15 bg-white/10 px-2 py-0.5 font-mono text-[10.5px] font-bold text-white/90 hover:bg-white/20"
                            >
                                {fastSpeed ? "2×" : "1×"}
                            </button>
                        </div>

                        {/* Desktop-Only Quick Overlay Chips (Mobile uses the Overlays sheet so map stays 85%+ clear!) */}
                        <div className="hidden items-center justify-between gap-2 border-t border-white/10 pt-1.5 sm:flex">
                            <span className="text-[10.5px] text-white/60">
                                Tap anywhere on map for distance &amp; warning info
                            </span>
                            <div className="flex items-center gap-1 text-[10.5px] font-semibold">
                                <button
                                    type="button"
                                    onClick={() => setShowWindFlow((v) => !v)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 transition ${
                                        showWindFlow
                                            ? "border-sky-400/60 bg-sky-500/25 text-sky-200"
                                            : "border-white/12 bg-white/6 text-white/75 hover:text-white"
                                    }`}
                                >
                                    <Wind className="h-3 w-3" />
                                    Wind
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setShowTemps((v) => !v)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 transition ${
                                        showTemps
                                            ? "border-orange-400/60 bg-orange-500/25 text-orange-200"
                                            : "border-white/12 bg-white/6 text-white/75 hover:text-white"
                                    }`}
                                >
                                    <Thermometer className="h-3 w-3" />
                                    Temps
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setShowGoesIr((v) => !v)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 transition ${
                                        showGoesIr
                                            ? "border-violet-400/60 bg-violet-500/25 text-violet-200"
                                            : "border-white/12 bg-white/6 text-white/75 hover:text-white"
                                    }`}
                                >
                                    <Cloud className="h-3 w-3" />
                                    Clouds
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="flex items-center justify-between gap-2">
                        <span className="truncate rounded-full bg-sky-500/25 px-2.5 py-1 text-xs font-bold text-sky-200">
                            {primaryMode === "echo_tops"
                                ? "Echo Tops (kft)"
                                : primaryMode === "precip_1h"
                                  ? "1h Rainfall"
                                  : "24h Rainfall"}
                        </span>
                        <button
                            type="button"
                            onClick={() => setPrimaryMode("radar")}
                            className="shrink-0 cursor-pointer rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-white hover:bg-white/20"
                        >
                            Animated Doppler
                        </button>
                    </div>
                )}
            </div>
        </div>
    );

    return studioContent;
}
