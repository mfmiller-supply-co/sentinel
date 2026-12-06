import "maplibre-gl/dist/maplibre-gl.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Map as MapLibreMap, Marker, type GeoJSONSource, type MapMouseEvent } from "maplibre-gl";
import {
    AlertTriangle,
    ArrowLeft,
    ChevronDown,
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
    MapPin,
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
    type WeatherAlertItem,
} from "../api/client";
import { useOptionalSession } from "../auth/useSession";
import {
    RadarLocationDetailCard,
    RadarLocationsDrawer,
    type DraftLocationCoords,
    type SelectedMapTarget,
} from "../components/RadarLocationsPanels";
import {
    buildGeodesicRingGeoJson,
    createHomeAvatarMarkerElement,
    createSavedLocationMarkerElement,
    enhanceDarkRadarStyle,
    ensureMapLibreWorker,
    findFirstSymbolLayerId,
    resolveRadarMapStyle,
    type RadarBasemapStyle,
} from "../components/radarMapStyles";
import { UserAvatar } from "../components/UserAvatar";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { useRadarLocations } from "../hooks/useRadarLocations";
import {
    useRadarPreferences,
    type RadarPrimaryLayerMode,
    type RadarTimelineMode,
} from "../hooks/useRadarPreferences";
import { useTheme } from "../theme/useTheme";

type PrimaryLayerMode = RadarPrimaryLayerMode;
type TimelineMode = RadarTimelineMode;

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
    return { vx, vy, speed: Math.hypot(vx, vy) };
}

function WindStreamlinesCanvas({
    mapRef,
    field,
    enabled,
}: {
    mapRef: React.MutableRefObject<MapLibreMap | null>;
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

        const particles = Array.from({ length: 160 }, () => ({
            x: Math.random() * width,
            y: Math.random() * height,
            age: Math.floor(Math.random() * 70),
            maxAge: 50 + Math.floor(Math.random() * 55),
        }));

        let rafId = 0;
        const tick = () => {
            const map = mapRef.current;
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
                    const ll = map.unproject([p.x, p.y]);
                    const vec = sampleWindVector(field, ll.lat, ll.lng);
                    if (!vec || vec.speed < 0.4) {
                        p.age = p.maxAge;
                        continue;
                    }
                    const nx = p.x + vec.vx * 0.14;
                    const ny = p.y + vec.vy * 0.14;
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
    return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 z-[15] h-full w-full" />;
}

function RadarLegendBar({ mode }: { mode: PrimaryLayerMode }) {
    if (mode === "echo_tops") {
        return (
            <div className="flex items-center gap-2 text-[9.5px] font-medium text-[var(--text-muted)]">
                <span className="shrink-0 font-mono uppercase">Tops</span>
                <div
                    className="h-1.5 min-w-0 flex-1 rounded-full"
                    style={{
                        background:
                            "linear-gradient(90deg, #38bdf8 0%, #22c55e 28%, #eab308 55%, #f97316 78%, #ef4444 100%)",
                    }}
                />
                <span className="shrink-0 font-mono">10–55kft</span>
            </div>
        );
    }
    if (mode === "precip_1h" || mode === "precip_24h") {
        return (
            <div className="flex items-center gap-2 text-[9.5px] font-medium text-[var(--text-muted)]">
                <span className="shrink-0 font-mono uppercase">{mode === "precip_1h" ? "1h" : "24h"}</span>
                <div
                    className="h-1.5 min-w-0 flex-1 rounded-full"
                    style={{
                        background:
                            "linear-gradient(90deg, #60a5fa 0%, #2563eb 22%, #22c55e 45%, #eab308 68%, #ef4444 88%, #d946ef 100%)",
                    }}
                />
                <span className="shrink-0 font-mono">{mode === "precip_1h" ? "0.1–3+ in" : "0.1–6+ in"}</span>
            </div>
        );
    }
    return (
        <div className="flex items-center gap-2 text-[9.5px] font-medium text-[var(--text-muted)]">
            <span className="shrink-0 font-mono uppercase">Light</span>
            <div
                className="h-1.5 min-w-0 flex-1 rounded-full"
                style={{
                    background:
                        "linear-gradient(90deg, #38bdf8 0%, #22c55e 22%, #eab308 48%, #f97316 66%, #ef4444 82%, #d946ef 100%)",
                }}
            />
            <span className="shrink-0 font-mono uppercase">Severe</span>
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
        <div className="absolute inset-x-3 top-16 z-[35] mx-auto max-h-[65dvh] max-w-xl overflow-y-auto rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--bg-surface)]/95 p-4 text-[var(--text-primary)] shadow-2xl backdrop-blur-xl">
            <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--status-warn)]">
                    <AlertTriangle className="h-4 w-4" />
                    Active NWS Alerts ({alerts.length})
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close alerts"
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>
            <div className="space-y-3">
                {alerts.map((a) => (
                    <div
                        key={a.id}
                        className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-3 text-xs"
                    >
                        <div className="font-bold text-[var(--status-warn)]">{a.event}</div>
                        <p className="mt-1 font-medium text-[var(--text-primary)]">{a.headline}</p>
                        {a.area_desc && (
                            <p className="mt-1 text-[11px] text-[var(--text-muted)]">{a.area_desc}</p>
                        )}
                        {a.description && (
                            <p className="mt-1.5 whitespace-pre-line leading-relaxed text-[var(--text-secondary)]">
                                {a.description}
                            </p>
                        )}
                        {a.instruction && (
                            <p className="mt-2 rounded-lg bg-[var(--bg-canvas)]/70 p-2 font-medium text-[var(--text-primary)]">
                                {a.instruction}
                            </p>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

function safeRemoveLayerAndSource(map: MapLibreMap, id: string) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
}

export function RadarPage() {
    const sessionCtx = useOptionalSession();
    const session = sessionCtx?.session ?? null;
    const { activeSkin } = useTheme();
    const { location, configured, data: localWeather } = useLocalWeather();
    const {
        locations: savedLocations,
        addLocation: addSavedLocation,
        updateLocation: updateSavedLocation,
        removeLocation: removeSavedLocation,
    } = useRadarLocations();

    // Persistent, household-synced layer & display preferences (0ms localStorage + server sync)
    const { prefs, updatePrefs } = useRadarPreferences();
    const {
        basemap,
        primaryMode,
        timelineMode,
        playing,
        fastSpeed,
        radarOpacity,
        showWarnings,
        showWindFlow,
        showTemps,
        showGoesIr,
        showGoesVis,
        showRangeRings,
    } = prefs;

    const setBasemap = useCallback((v: RadarBasemapStyle) => updatePrefs({ basemap: v }), [updatePrefs]);
    const setPrimaryMode = useCallback(
        (v: PrimaryLayerMode) => updatePrefs({ primaryMode: v }),
        [updatePrefs],
    );
    const setTimelineMode = useCallback((v: TimelineMode) => updatePrefs({ timelineMode: v }), [updatePrefs]);
    const setPlaying = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ playing: typeof v === "function" ? v(prev.playing) : v })),
        [updatePrefs],
    );
    const setFastSpeed = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ fastSpeed: typeof v === "function" ? v(prev.fastSpeed) : v })),
        [updatePrefs],
    );
    const setRadarOpacity = useCallback((v: number) => updatePrefs({ radarOpacity: v }), [updatePrefs]);
    const setShowWarnings = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ showWarnings: typeof v === "function" ? v(prev.showWarnings) : v })),
        [updatePrefs],
    );
    const setShowWindFlow = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ showWindFlow: typeof v === "function" ? v(prev.showWindFlow) : v })),
        [updatePrefs],
    );
    const setShowTemps = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ showTemps: typeof v === "function" ? v(prev.showTemps) : v })),
        [updatePrefs],
    );
    const setShowGoesIr = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ showGoesIr: typeof v === "function" ? v(prev.showGoesIr) : v })),
        [updatePrefs],
    );
    const setShowGoesVis = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({ showGoesVis: typeof v === "function" ? v(prev.showGoesVis) : v })),
        [updatePrefs],
    );
    const setShowRangeRings = useCallback(
        (v: boolean | ((p: boolean) => boolean)) =>
            updatePrefs((prev) => ({
                showRangeRings: typeof v === "function" ? v(prev.showRangeRings) : v,
            })),
        [updatePrefs],
    );

    const [frameIdx, setFrameIdx] = useState<number>(-1);

    // UI panels & map lifecycle
    const [layersOpen, setLayersOpen] = useState(false);
    const [locationsOpen, setLocationsOpen] = useState(false);
    const [selectedTarget, setSelectedTarget] = useState<SelectedMapTarget | null>(null);
    const [draftCoords, setDraftCoords] = useState<DraftLocationCoords | null>(null);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [zenFullscreen, setZenFullscreen] = useState(false);
    const [inspected, setInspected] = useState<InspectedPoint | null>(null);
    const [bounds, setBounds] = useState<ViewportBounds | null>(null);
    const [styleRevision, setStyleRevision] = useState(0);
    const activeIdxRef = useRef(0);
    const activeOpacityRef = useRef(radarOpacity);
    const basemapRef = useRef<RadarBasemapStyle>(basemap);
    const radarLayersSigRef = useRef<string>("");
    const goesLayersSigRef = useRef<string>("");
    const warningsLayersSigRef = useRef<string>("");
    const hasCenteredHomeRef = useRef(configured);

    const mapContainerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<MapLibreMap | null>(null);
    const radarLayerIdsRef = useRef<string[]>([]);
    const homeMarkerRef = useRef<Marker | null>(null);
    const savedMarkersRef = useRef<Marker[]>([]);
    const inspectMarkerRef = useRef<Marker | null>(null);
    const tempMarkersRef = useRef<Marker[]>([]);

    const homeLat = configured ? location.latitude : 39.8283;
    const homeLon = configured ? location.longitude : -98.5795;
    const defaultZoom = configured ? 7.2 : 4.2;
    const homeCoordsRef = useRef({ lat: homeLat, lon: homeLon, zoom: defaultZoom });
    useEffect(() => {
        homeCoordsRef.current = { lat: homeLat, lon: homeLon, zoom: defaultZoom };
    }, [defaultZoom, homeLat, homeLon]);

    const {
        data: meta,
        isLoading: metaLoading,
        isFetching: metaFetching,
        refetch: refetchMeta,
    } = useQuery({
        queryKey: ["weather-radar-meta", homeLat.toFixed(3), homeLon.toFixed(3)],
        queryFn: () => api.getWeatherRadarMeta(homeLat, homeLon),
        staleTime: 3 * 60_000,
        gcTime: 30 * 60_000,
        refetchInterval: 4 * 60_000,
        placeholderData: (prev) => prev,
    });

    const { data: warningsGeoJson } = useQuery({
        queryKey: ["weather-radar-warnings"],
        queryFn: api.getWeatherRadarWarnings,
        enabled: showWarnings,
        staleTime: 90_000,
        gcTime: 15 * 60_000,
        refetchInterval: 2 * 60_000,
        placeholderData: (prev) => prev,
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
        gcTime: 20 * 60_000,
        placeholderData: (prev) => prev,
    });

    const frames: RadarFrame[] = useMemo(() => {
        if (!meta) return [];
        if (timelineMode === "global" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        if (timelineMode === "live") return meta.nexrad_frames;
        if (timelineMode === "forecast") return meta.forecast_frames;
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

    // Smooth playback timer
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

    useEffect(() => {
        if (!zenFullscreen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setZenFullscreen(false);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [zenFullscreen]);

    const syncViewportBounds = useCallback((map: MapLibreMap) => {
        const b = map.getBounds();
        setBounds({
            south: b.getSouth(),
            west: b.getWest(),
            north: b.getNorth(),
            east: b.getEast(),
        });
    }, []);

    // Mount MapLibre GL 3x Retina Vector Map ONCE (never tear down WebGL on hydration or refetches!)
    useEffect(() => {
        const el = mapContainerRef.current;
        if (!el) return;

        ensureMapLibreWorker();
        const initialStyle = basemapRef.current;
        const { lat: initLat, lon: initLon, zoom: initZoom } = homeCoordsRef.current;

        const map = new MapLibreMap({
            container: el,
            style: resolveRadarMapStyle(
                initialStyle,
                "/api/v1/weather/radar/tile/basemap-satellite/{z}/{x}/{y}",
            ),
            center: [initLon, initLat],
            zoom: initZoom,
            minZoom: 2.5,
            maxZoom: 14,
            attributionControl: { compact: true },
        });
        mapRef.current = map;

        const onStyleReady = () => {
            if (basemapRef.current === "dark") {
                enhanceDarkRadarStyle(map);
            }
            radarLayersSigRef.current = "";
            goesLayersSigRef.current = "";
            warningsLayersSigRef.current = "";
            setStyleRevision((r) => r + 1);
            syncViewportBounds(map);
        };
        map.on("style.load", onStyleReady);
        map.on("moveend", () => syncViewportBounds(map));
        map.on("click", (ev: MapMouseEvent) => {
            setSelectedTarget(null);
            setLocationsOpen(false);
            const { lat: curHomeLat, lon: curHomeLon } = homeCoordsRef.current;
            // Check if user clicked an active NWS warning polygon
            if (map.getLayer("sentinel-sbw-fill")) {
                const hits = map.queryRenderedFeatures(ev.point, { layers: ["sentinel-sbw-fill"] });
                const firstHit = hits[0];
                if (firstHit?.properties) {
                    const props = firstHit.properties as Record<string, unknown>;
                    const dist = haversineMilesAndBearing(
                        curHomeLat,
                        curHomeLon,
                        ev.lngLat.lat,
                        ev.lngLat.lng,
                    );
                    setInspected({
                        lat: ev.lngLat.lat,
                        lon: ev.lngLat.lng,
                        distanceMi: dist.miles,
                        bearing: dist.bearing,
                        warning: {
                            title: typeof props.ps === "string" ? props.ps : "Active NWS Warning",
                            wfo: typeof props.wfo === "string" ? props.wfo : undefined,
                            expire: typeof props.expire === "string" ? props.expire : undefined,
                        },
                    });
                    return;
                }
            }

            const { lat, lng } = ev.lngLat;
            const dist = haversineMilesAndBearing(curHomeLat, curHomeLon, lat, lng);
            setInspected({
                lat,
                lon: lng,
                distanceMi: dist.miles,
                bearing: dist.bearing,
            });
            if (inspectMarkerRef.current) {
                inspectMarkerRef.current.setLngLat([lng, lat]);
            } else {
                const dot = document.createElement("div");
                dot.style.cssText =
                    "width:12px;height:12px;border-radius:999px;background:#38bdf8;border:2px solid #ffffff;box-shadow:0 0 10px rgba(56,189,248,0.8);";
                inspectMarkerRef.current = new Marker({ element: dot }).setLngLat([lng, lat]).addTo(map);
            }
        });

        const ro = new ResizeObserver(() => {
            map.resize();
        });
        ro.observe(el);

        return () => {
            ro.disconnect();
            for (const m of tempMarkersRef.current) m.remove();
            tempMarkersRef.current = [];
            for (const m of savedMarkersRef.current) m.remove();
            savedMarkersRef.current = [];
            homeMarkerRef.current?.remove();
            homeMarkerRef.current = null;
            inspectMarkerRef.current?.remove();
            inspectMarkerRef.current = null;
            radarLayerIdsRef.current = [];
            radarLayersSigRef.current = "";
            goesLayersSigRef.current = "";
            warningsLayersSigRef.current = "";
            mapRef.current = null;
            map.remove();
        };
    }, [syncViewportBounds]);

    // Smoothly center on Home once home_location hydrates without destroying the WebGL map
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !configured || hasCenteredHomeRef.current) return;
        hasCenteredHomeRef.current = true;
        map.jumpTo({ center: [homeLon, homeLat], zoom: defaultZoom });
    }, [configured, defaultZoom, homeLat, homeLon]);

    // Switch vector / satellite basemap style cleanly ONLY when basemap actually changes
    const prevBasemapRef = useRef<RadarBasemapStyle>(basemap);
    useEffect(() => {
        basemapRef.current = basemap;
        const map = mapRef.current;
        if (!map || prevBasemapRef.current === basemap) return;
        prevBasemapRef.current = basemap;
        radarLayerIdsRef.current = [];
        radarLayersSigRef.current = "";
        goesLayersSigRef.current = "";
        warningsLayersSigRef.current = "";
        map.setStyle(resolveRadarMapStyle(basemap, meta?.basemap_satellite_url));
    }, [basemap, meta?.basemap_satellite_url]);

    const userProfile = useMemo(
        () => ({
            username: session?.username || "home",
            displayName: session?.display_name ?? null,
            avatarUrl: session?.avatar_data_url ?? null,
        }),
        [session?.avatar_data_url, session?.display_name, session?.username],
    );
    const homeTempLabel =
        localWeather?.current !== undefined ? `${Math.round(localWeather.current.temperature)}°` : undefined;

    // Sync Home Profile Avatar Pin + Geodesic Range Rings (25 / 50 / 100 mi)
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;

        homeMarkerRef.current?.remove();
        homeMarkerRef.current = null;

        if (configured) {
            const el = createHomeAvatarMarkerElement({
                avatarUrl: userProfile.avatarUrl,
                displayName: userProfile.displayName || userProfile.username,
                title: location.label,
                tempLabel: homeTempLabel,
                selected: selectedTarget?.type === "home",
                onClick: () => {
                    setInspected(null);
                    setLocationsOpen(false);
                    setLayersOpen(false);
                    setSelectedTarget({ type: "home" });
                },
            });
            homeMarkerRef.current = new Marker({ element: el, anchor: "center" })
                .setLngLat([homeLon, homeLat])
                .addTo(map);
        }

        safeRemoveLayerAndSource(map, "sentinel-rings-line");
        if (configured && showRangeRings) {
            const geojson = buildGeodesicRingGeoJson(homeLat, homeLon, [25, 50, 100]);
            map.addSource("sentinel-rings-line", { type: "geojson", data: geojson });
            map.addLayer({
                id: "sentinel-rings-line",
                type: "line",
                source: "sentinel-rings-line",
                paint: {
                    "line-color":
                        basemap === "light" || basemap === "streets"
                            ? "rgba(30, 41, 59, 0.34)"
                            : "rgba(226, 232, 240, 0.28)",
                    "line-width": 1.1,
                    "line-dasharray": [4, 5],
                },
            });
        }
    }, [
        basemap,
        configured,
        homeLat,
        homeLon,
        homeTempLabel,
        location.label,
        selectedTarget?.type,
        showRangeRings,
        styleRevision,
        userProfile.avatarUrl,
        userProfile.displayName,
        userProfile.username,
    ]);

    // Sync User-Added Saved Locations & Future Weather Station Pins
    useEffect(() => {
        const map = mapRef.current;
        for (const m of savedMarkersRef.current) m.remove();
        savedMarkersRef.current = [];
        if (!map || styleRevision === 0 || !map.getStyle()) return;

        for (const loc of savedLocations) {
            const isSelected = selectedTarget?.type === "saved" && selectedTarget.locationId === loc.id;
            const el = createSavedLocationMarkerElement({
                name: loc.name,
                icon: loc.icon,
                kind: loc.kind,
                selected: isSelected,
                onClick: () => {
                    setInspected(null);
                    setLocationsOpen(false);
                    setLayersOpen(false);
                    setSelectedTarget({ type: "saved", locationId: loc.id });
                },
            });
            const marker = new Marker({ element: el, anchor: "center" })
                .setLngLat([loc.longitude, loc.latitude])
                .addTo(map);
            savedMarkersRef.current.push(marker);
        }
    }, [savedLocations, selectedTarget, styleRevision]);

    // Sync GOES IR & Visible Satellite Clouds (signature-guarded so meta refetches never blink)
    const irTileUrl = meta?.satellite_tile_url ?? "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}?v=2";
    const visTileUrl = meta?.satellite_vis_tile_url ?? "/api/v1/weather/radar/tile/goes-vis/{z}/{x}/{y}";
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;

        const sig = `${styleRevision}|${showGoesIr ? irTileUrl : ""}|${showGoesVis ? visTileUrl : ""}`;
        if (goesLayersSigRef.current === sig) return;
        goesLayersSigRef.current = sig;

        const beforeId = findFirstSymbolLayerId(map);
        safeRemoveLayerAndSource(map, "sentinel-goes-ir");
        safeRemoveLayerAndSource(map, "sentinel-goes-vis");

        if (showGoesIr) {
            map.addSource("sentinel-goes-ir", {
                type: "raster",
                tiles: [irTileUrl],
                tileSize: 256,
                maxzoom: 8,
            });
            map.addLayer(
                {
                    id: "sentinel-goes-ir",
                    type: "raster",
                    source: "sentinel-goes-ir",
                    paint: {
                        "raster-opacity": 0.48,
                        "raster-resampling": "linear",
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );
        }

        if (showGoesVis) {
            map.addSource("sentinel-goes-vis", {
                type: "raster",
                tiles: [visTileUrl],
                tileSize: 256,
                maxzoom: 8,
            });
            map.addLayer(
                {
                    id: "sentinel-goes-vis",
                    type: "raster",
                    source: "sentinel-goes-vis",
                    paint: {
                        "raster-opacity": 0.45,
                        "raster-resampling": "linear",
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );
        }
    }, [irTileUrl, showGoesIr, showGoesVis, styleRevision, visTileUrl]);

    // Sync Primary Radar / HRRR Animated Frames OR Echo Tops / MRMS Rainfall (signature-guarded!)
    const staticProductUrl =
        primaryMode === "echo_tops"
            ? (meta?.echo_tops_tile_url ?? "/api/v1/weather/radar/tile/nexrad-eet/{z}/{x}/{y}")
            : primaryMode === "precip_1h"
              ? (meta?.precip_1h_tile_url ?? "/api/v1/weather/radar/tile/mrms-p1h/{z}/{x}/{y}")
              : (meta?.precip_24h_tile_url ?? "/api/v1/weather/radar/tile/mrms-p24h/{z}/{x}/{y}");
    const framesTileSig = useMemo(() => frames.map((f) => f.tile_url).join("|"), [frames]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;

        const sig =
            primaryMode === "radar"
                ? `${styleRevision}|radar|${framesTileSig}`
                : `${styleRevision}|${primaryMode}|${staticProductUrl}`;
        if (radarLayersSigRef.current === sig) return;
        radarLayersSigRef.current = sig;

        for (const id of radarLayerIdsRef.current) {
            safeRemoveLayerAndSource(map, id);
        }
        radarLayerIdsRef.current = [];
        safeRemoveLayerAndSource(map, "sentinel-static-product");

        const beforeId = findFirstSymbolLayerId(map);

        if (primaryMode === "radar") {
            const clamped = Math.max(0, Math.min(activeIdxRef.current, frames.length - 1));
            const initialOpacity = activeOpacityRef.current;
            const createdIds: string[] = [];
            for (let i = 0; i < frames.length; i += 1) {
                const frame = frames[i];
                if (!frame) continue;
                const layerId = `sentinel-radar-frame-${i}`;
                map.addSource(layerId, {
                    type: "raster",
                    tiles: [frame.tile_url],
                    tileSize: 256,
                    maxzoom: frame.id.startsWith("rv-") ? 7 : frame.id.startsWith("hrrr-") ? 9 : 11,
                });
                map.addLayer(
                    {
                        id: layerId,
                        type: "raster",
                        source: layerId,
                        paint: {
                            "raster-opacity": i === clamped ? initialOpacity : 0,
                            "raster-resampling": "linear",
                            "raster-fade-duration": 0,
                        },
                    },
                    beforeId,
                );
                createdIds.push(layerId);
            }
            radarLayerIdsRef.current = createdIds;
        } else {
            map.addSource("sentinel-static-product", {
                type: "raster",
                tiles: [staticProductUrl],
                tileSize: 256,
                maxzoom: 10,
            });
            map.addLayer(
                {
                    id: "sentinel-static-product",
                    type: "raster",
                    source: "sentinel-static-product",
                    paint: {
                        "raster-opacity": activeOpacityRef.current,
                        "raster-resampling": "linear",
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );
        }
    }, [frames, framesTileSig, primaryMode, staticProductUrl, styleRevision]);

    // Zero-flicker GPU opacity crossfade when frame index or opacity changes
    useEffect(() => {
        activeIdxRef.current = safeIdx;
        activeOpacityRef.current = radarOpacity;
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) {
            return;
        }
        if (primaryMode !== "radar") {
            if (map.getLayer("sentinel-static-product")) {
                map.setPaintProperty("sentinel-static-product", "raster-opacity", radarOpacity);
            }
            return;
        }
        const ids = radarLayerIdsRef.current;
        if (ids.length === 0) return;
        const clamped = Math.max(0, Math.min(safeIdx, ids.length - 1));
        for (let i = 0; i < ids.length; i += 1) {
            const id = ids[i];
            if (id && map.getLayer(id)) {
                map.setPaintProperty(id, "raster-opacity", i === clamped ? radarOpacity : 0);
            }
        }
    }, [primaryMode, radarOpacity, safeIdx, styleRevision]);

    // Sync Opt-In NWS Hazards County Map + Interactive Severe Warning Polygons (in-place updates!)
    const hazardsTileUrl = meta?.nws_hazards_tile_url ?? "/api/v1/weather/radar/tile/nws-hazards/{z}/{x}/{y}";
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;

        const sig = `${styleRevision}|${showWarnings ? hazardsTileUrl : "off"}`;
        if (warningsLayersSigRef.current !== sig) {
            warningsLayersSigRef.current = sig;
            const beforeId = findFirstSymbolLayerId(map);
            safeRemoveLayerAndSource(map, "sentinel-nws-hazards");
            if (map.getLayer("sentinel-sbw-outline")) map.removeLayer("sentinel-sbw-outline");
            if (map.getLayer("sentinel-sbw-fill")) map.removeLayer("sentinel-sbw-fill");
            if (map.getSource("sentinel-sbw")) map.removeSource("sentinel-sbw");

            if (!showWarnings) return;

            map.addSource("sentinel-nws-hazards", {
                type: "raster",
                tiles: [hazardsTileUrl],
                tileSize: 256,
                maxzoom: 11,
            });
            map.addLayer(
                {
                    id: "sentinel-nws-hazards",
                    type: "raster",
                    source: "sentinel-nws-hazards",
                    paint: {
                        "raster-opacity": 0.38,
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );

            const initialData = (warningsGeoJson ?? {
                type: "FeatureCollection",
                features: [],
            }) as unknown as Parameters<GeoJSONSource["setData"]>[0];

            map.addSource("sentinel-sbw", { type: "geojson", data: initialData });
            map.addLayer(
                {
                    id: "sentinel-sbw-fill",
                    type: "fill",
                    source: "sentinel-sbw",
                    paint: {
                        "fill-color": [
                            "match",
                            ["get", "phenomena"],
                            "TO",
                            "#ef4444",
                            "SV",
                            "#f59e0b",
                            "FF",
                            "#22c55e",
                            "FA",
                            "#10b981",
                            "FL",
                            "#10b981",
                            "SM",
                            "#38bdf8",
                            "#f97316",
                        ],
                        "fill-opacity": 0.24,
                    },
                },
                beforeId,
            );
            map.addLayer(
                {
                    id: "sentinel-sbw-outline",
                    type: "line",
                    source: "sentinel-sbw",
                    paint: {
                        "line-color": [
                            "match",
                            ["get", "phenomena"],
                            "TO",
                            "#ef4444",
                            "SV",
                            "#f59e0b",
                            "FF",
                            "#22c55e",
                            "FA",
                            "#10b981",
                            "FL",
                            "#10b981",
                            "SM",
                            "#38bdf8",
                            "#f97316",
                        ],
                        "line-width": 2,
                    },
                },
                beforeId,
            );
            return;
        }

        if (showWarnings && map.getSource("sentinel-sbw") && warningsGeoJson) {
            (map.getSource("sentinel-sbw") as GeoJSONSource).setData(
                warningsGeoJson as unknown as Parameters<GeoJSONSource["setData"]>[0],
            );
        }
    }, [hazardsTileUrl, showWarnings, styleRevision, warningsGeoJson]);

    // Sync Live Regional Surface Temperature Pills
    useEffect(() => {
        const map = mapRef.current;
        for (const m of tempMarkersRef.current) m.remove();
        tempMarkersRef.current = [];
        if (!map || !showTemps || !surfaceField?.points?.length) return;

        const unit = location.unit;
        for (const pt of surfaceField.points) {
            const tempVal = unit === "C" ? Math.round(((pt.temp_f - 32) * 5) / 9) : Math.round(pt.temp_f);
            const el = document.createElement("div");
            el.style.cssText = `background:${tempBadgeColor(pt.temp_f)};color:#fff;font-family:var(--font-mono);font-size:11px;font-weight:700;padding:2px 6px;border-radius:999px;border:1.5px solid rgba(255,255,255,0.65);box-shadow:0 2px 8px rgba(0,0,0,0.45);pointer-events:none;`;
            el.textContent = `${tempVal}°`;
            const marker = new Marker({ element: el }).setLngLat([pt.lon, pt.lat]).addTo(map);
            tempMarkersRef.current.push(marker);
        }
    }, [location.unit, showTemps, surfaceField]);

    const zoomBy = (delta: number) => {
        const m = mapRef.current;
        if (!m) return;
        m.easeTo({ zoom: Math.max(2.5, Math.min(14, m.getZoom() + delta)), duration: 240 });
    };

    const flyToCoords = useCallback((lat: number, lon: number, zoom = 8.4) => {
        mapRef.current?.flyTo({
            center: [lon, lat],
            zoom,
            duration: 650,
        });
    }, []);

    const recenterHome = () => {
        flyToCoords(homeLat, homeLon, configured ? 7.8 : 4.5);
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

    const hudSurface =
        "border border-[var(--border-subtle)] bg-[var(--bg-surface)]/88 text-[var(--text-primary)] shadow-[var(--shadow-md)] backdrop-blur-xl";
    const shellLayout = activeSkin.layout.shell;
    const showTopNavBar = shellLayout === "topbar" || shellLayout === "compact-strip";
    const hasDesktopRightRail = !zenFullscreen && !showTopNavBar && activeSkin.layout.header !== "minimal";

    return (
        <div
            className={
                zenFullscreen
                    ? "fixed inset-0 z-[125] isolate h-[100dvh] w-screen overflow-hidden bg-[var(--bg-canvas)]"
                    : "relative isolate h-full w-full flex-1 overflow-hidden bg-[var(--bg-canvas)]"
            }
        >
            {/* Full-Bleed MapLibre GL 3x Retina Vector Map */}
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
                <div className="pointer-events-none absolute inset-0 z-[20] flex items-center justify-center bg-[var(--bg-canvas)]/35 backdrop-blur-[2px]">
                    <div
                        className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold ${hudSurface}`}
                    >
                        <Radio className="h-4 w-4 animate-pulse text-[var(--accent)]" />
                        Loading live radar…
                    </div>
                </div>
            )}

            {/* TOP FLOATING HUD BAR — Strictly single-row, clears desktop right Command Rail */}
            <div
                className={`pointer-events-none absolute left-3 right-3 z-[25] flex flex-nowrap items-center justify-between gap-2 ${
                    hasDesktopRightRail ? "md:right-[4.75rem]" : ""
                } ${zenFullscreen ? "top-[max(0.75rem,env(safe-area-inset-top))]" : "top-3"}`}
            >
                <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5">
                    {!zenFullscreen && (
                        <Link
                            to="/weather"
                            aria-label="Back to Weather"
                            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition hover:border-[var(--border-strong)] sm:w-auto sm:gap-1.5 sm:px-3 ${hudSurface}`}
                        >
                            <ArrowLeft className="h-4 w-4" />
                            <span className="hidden text-xs font-semibold sm:inline">Weather</span>
                        </Link>
                    )}

                    <button
                        type="button"
                        onClick={() => {
                            setLayersOpen(false);
                            setSelectedTarget(null);
                            setLocationsOpen((v) => !v);
                        }}
                        aria-label="Locations and weather stations"
                        className={`inline-flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-full pr-2.5 pl-1.5 text-xs transition ${
                            locationsOpen
                                ? "border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)] shadow-[var(--shadow-md)] backdrop-blur-xl"
                                : `${hudSurface} hover:border-[var(--border-strong)]`
                        }`}
                    >
                        <UserAvatar
                            username={userProfile.username}
                            displayName={userProfile.displayName}
                            avatarUrl={userProfile.avatarUrl}
                            size="xs"
                            className="shrink-0 ring-1 ring-[var(--accent)]/70"
                        />
                        <span className="truncate font-semibold">{location.label}</span>
                        {localWeather && (
                            <span className="hidden shrink-0 border-l border-[var(--border-subtle)] pl-2 font-mono text-[11px] text-[var(--text-secondary)] sm:inline">
                                {localWeather.current.temperature}°{location.unit} · {weatherCond.label}
                            </span>
                        )}
                        {savedLocations.length > 0 && (
                            <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] font-bold text-[var(--accent)]">
                                +{savedLocations.length}
                            </span>
                        )}
                        <ChevronDown
                            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                                locationsOpen ? "rotate-180" : ""
                            }`}
                        />
                    </button>
                </div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
                    <div
                        className={`hidden items-center gap-1 rounded-full p-1 text-[11px] font-semibold lg:flex ${hudSurface}`}
                    >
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
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-3 w-3" />
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>

                    {alerts.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setAlertsOpen((v) => !v)}
                            aria-label={`View ${alerts.length} active weather alerts`}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-warn)]/50 bg-[var(--bg-surface)]/92 px-2.5 text-xs font-bold text-[var(--status-warn)] shadow-[var(--shadow-md)] backdrop-blur-xl transition hover:bg-[var(--bg-elevated)]"
                        >
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            <span className="hidden max-w-[130px] truncate md:inline">
                                {alerts[0]?.event}
                            </span>
                            <span className="font-mono text-[11px]">{alerts.length}</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => setLayersOpen((v) => !v)}
                        className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition ${
                            layersOpen
                                ? "border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-[var(--shadow-md)]"
                                : `${hudSurface} hover:border-[var(--border-strong)]`
                        }`}
                    >
                        <Layers className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Overlays</span>
                        {activeOverlayCount > 0 && (
                            <span
                                className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                                    layersOpen
                                        ? "bg-black/20 text-[var(--accent-fg)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {activeOverlayCount}
                            </span>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => setZenFullscreen((v) => !v)}
                        title={zenFullscreen ? "Exit full screen" : "Full screen"}
                        aria-label={zenFullscreen ? "Exit full screen" : "Full screen"}
                        className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] ${hudSurface}`}
                    >
                        {zenFullscreen ? <Minimize2 className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                    </button>
                </div>
            </div>

            {/* RIGHT FLOATING MAP ZOOM & RECENTER CONTROLS */}
            <div
                className={`pointer-events-auto absolute top-1/2 right-2.5 z-[22] flex -translate-y-1/2 flex-col gap-1.5 sm:right-3 ${
                    hasDesktopRightRail ? "md:right-[4.75rem]" : ""
                }`}
            >
                <button
                    type="button"
                    onClick={() => zoomBy(1)}
                    aria-label="Zoom in"
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] sm:h-9 sm:w-9 ${hudSurface}`}
                >
                    <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={() => zoomBy(-1)}
                    aria-label="Zoom out"
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] sm:h-9 sm:w-9 ${hudSurface}`}
                >
                    <Minus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={recenterHome}
                    aria-label="Re-center on home"
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] sm:h-9 sm:w-9 ${hudSurface}`}
                >
                    <Crosshair className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
                <button
                    type="button"
                    onClick={() => void refetchMeta()}
                    aria-label="Refresh radar"
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] sm:h-9 sm:w-9 ${hudSurface}`}
                >
                    <RefreshCw className={`h-3.5 w-3.5 ${metaFetching ? "animate-spin" : ""}`} />
                </button>
            </div>

            {/* CLICKED POINT / WARNING INSPECTOR PILL */}
            {inspected && (
                <div
                    className={`pointer-events-auto absolute top-15 left-3 z-[28] max-w-[280px] rounded-2xl p-3 text-xs ${hudSurface}`}
                >
                    <div className="flex items-start justify-between gap-2">
                        <div>
                            {inspected.warning ? (
                                <div className="font-bold text-[var(--status-warn)]">
                                    {inspected.warning.title}
                                </div>
                            ) : (
                                <div className="font-bold text-[var(--accent)]">
                                    {inspected.distanceMi.toFixed(1)} mi {inspected.bearing} of Home
                                </div>
                            )}
                            <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                {inspected.lat.toFixed(3)}°, {inspected.lon.toFixed(3)}°
                                {inspected.warning?.wfo ? ` · NWS ${inspected.warning.wfo}` : ""}
                            </div>
                            {inspected.warning?.expire && (
                                <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
                                    Expires{" "}
                                    {new Date(inspected.warning.expire).toLocaleTimeString([], {
                                        hour: "numeric",
                                        minute: "2-digit",
                                    })}
                                </div>
                            )}
                            {!inspected.warning && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setDraftCoords({
                                            latitude: inspected.lat,
                                            longitude: inspected.lon,
                                            suggestedLabel: `${inspected.distanceMi.toFixed(1)} mi ${inspected.bearing} of Home`,
                                        });
                                        setInspected(null);
                                        setSelectedTarget(null);
                                        setLocationsOpen(true);
                                    }}
                                    className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                                >
                                    <MapPin className="h-3 w-3" />
                                    Save Location / Station
                                </button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                setInspected(null);
                                inspectMarkerRef.current?.remove();
                                inspectMarkerRef.current = null;
                            }}
                            aria-label="Close point inspector"
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/* HOME AVATAR / SAVED LOCATION / STATION DETAILS CARD */}
            {selectedTarget && !locationsOpen && (
                <RadarLocationDetailCard
                    target={selectedTarget}
                    homeLocation={location}
                    savedLocations={savedLocations}
                    userProfile={userProfile}
                    distanceFromHome={
                        selectedTarget.type === "saved"
                            ? (() => {
                                  const s = savedLocations.find((l) => l.id === selectedTarget.locationId);
                                  return s && configured
                                      ? haversineMilesAndBearing(homeLat, homeLon, s.latitude, s.longitude)
                                      : null;
                              })()
                            : null
                    }
                    zenFullscreen={zenFullscreen}
                    onFlyTo={flyToCoords}
                    onUpdateSaved={updateSavedLocation}
                    onRemoveSaved={removeSavedLocation}
                    onClose={() => setSelectedTarget(null)}
                />
            )}

            {/* LOCATIONS & FUTURE WEATHER STATIONS DRAWER */}
            <RadarLocationsDrawer
                open={locationsOpen}
                homeLocation={location}
                homeTemp={localWeather?.current.temperature}
                savedLocations={savedLocations}
                userProfile={userProfile}
                draftCoords={draftCoords}
                zenFullscreen={zenFullscreen}
                onSelectHome={() => {
                    flyToCoords(homeLat, homeLon, 8.2);
                    setSelectedTarget({ type: "home" });
                }}
                onSelectSaved={(loc) => {
                    flyToCoords(loc.latitude, loc.longitude, 8.6);
                    setSelectedTarget({ type: "saved", locationId: loc.id });
                }}
                onAddLocation={addSavedLocation}
                onRemoveLocation={removeSavedLocation}
                onClearDraft={() => setDraftCoords(null)}
                onClose={() => setLocationsOpen(false)}
            />

            <AlertsModalOverlay alerts={alerts} open={alertsOpen} onClose={() => setAlertsOpen(false)} />

            {/* LAYERS & OVERLAYS DRAWER */}
            {layersOpen && (
                <div
                    className={`pointer-events-auto absolute inset-x-3 z-[30] max-h-[60dvh] overflow-y-auto rounded-3xl p-4 sm:inset-x-auto sm:top-15 sm:right-3 sm:bottom-auto sm:w-[320px] ${
                        hasDesktopRightRail ? "md:right-[4.75rem]" : ""
                    } ${hudSurface} ${
                        zenFullscreen
                            ? "bottom-[calc(max(0.85rem,env(safe-area-inset-bottom))+6.75rem)]"
                            : "bottom-[calc(max(0.6rem,env(safe-area-inset-bottom,0px))+10.75rem)]"
                    }`}
                >
                    <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                            <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Layers &amp; Overlays
                        </div>
                        <button
                            type="button"
                            onClick={() => setLayersOpen(false)}
                            aria-label="Close overlays"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    <div className="space-y-4 text-xs">
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Layer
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
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                            }`}
                                        >
                                            <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate">{opt.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Overlays
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {[
                                    {
                                        label: "Wind Flow",
                                        active: showWindFlow,
                                        toggle: () => setShowWindFlow((v) => !v),
                                        icon: Wind,
                                        color: "text-[var(--status-info)]",
                                    },
                                    {
                                        label: "Surface Temps",
                                        active: showTemps,
                                        toggle: () => setShowTemps((v) => !v),
                                        icon: Thermometer,
                                        color: "text-[var(--accent)]",
                                    },
                                    {
                                        label: "IR Clouds",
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
                                        label: "Visible Clouds",
                                        active: showGoesVis,
                                        toggle: () => {
                                            setShowGoesVis((v) => {
                                                if (!v) setShowGoesIr(false);
                                                return !v;
                                            });
                                        },
                                        icon: Eye,
                                        color: "text-[var(--status-info)]",
                                    },
                                    {
                                        label: "NWS Warnings",
                                        active: showWarnings,
                                        toggle: () => setShowWarnings((v) => !v),
                                        icon: ShieldAlert,
                                        color: "text-[var(--status-warn)]",
                                    },
                                    {
                                        label: "Range Rings",
                                        active: showRangeRings,
                                        toggle: () => setShowRangeRings((v) => !v),
                                        icon: Target,
                                        color: "text-[var(--status-ok)]",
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
                                                    ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                            }`}
                                        >
                                            <Icon className={`h-3.5 w-3.5 shrink-0 ${item.color}`} />
                                            <span className="truncate">{item.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Vector Map Style
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                                {(
                                    [
                                        { id: "dark", label: "Dark", icon: MapIcon },
                                        { id: "light", label: "Light", icon: MapIcon },
                                        { id: "streets", label: "Color", icon: MapIcon },
                                        { id: "satellite", label: "Satellite", icon: Satellite },
                                    ] as const
                                ).map((bm) => (
                                    <button
                                        key={bm.id}
                                        type="button"
                                        onClick={() => setBasemap(bm.id)}
                                        className={`cursor-pointer rounded-xl border px-2 py-2 text-center text-[11px] font-semibold transition ${
                                            basemap === bm.id
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                        }`}
                                    >
                                        {bm.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Feed &amp; Forecast Range
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {(
                                    [
                                        { id: "combined", label: "Past + HRRR (+12h)" },
                                        { id: "live", label: "NEXRAD Live (-50m)" },
                                        { id: "forecast", label: "HRRR Forecast (+12h)" },
                                        { id: "global", label: "Global 2h Composite" },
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
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                        }`}
                                    >
                                        {m.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                <span>Opacity</span>
                                <span className="font-mono text-[var(--text-primary)]">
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

            {/* THEME-NATIVE FLOATING TIMELINE DOCK */}
            <div
                className={`pointer-events-auto absolute inset-x-3 z-[25] mx-auto max-w-2xl rounded-2xl px-3 py-2 ${hudSurface} ${
                    zenFullscreen
                        ? "bottom-[max(0.85rem,env(safe-area-inset-bottom))]"
                        : "bottom-[calc(max(0.6rem,env(safe-area-inset-bottom,0px))+4.35rem)] md:bottom-4"
                }`}
            >
                {primaryMode === "radar" ? (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <div className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 p-0.5 text-[10.5px] font-semibold">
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
                                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {m.label}
                                    </button>
                                ))}
                            </div>

                            <div className="flex min-w-0 items-center gap-1.5">
                                {currentFrame && (
                                    <div className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-bold tabular-nums text-[var(--text-primary)]">
                                        <span>{formatFrameClock(currentFrame.timestamp)}</span>
                                        <span
                                            className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                                currentFrame.kind === "live"
                                                    ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : currentFrame.kind === "forecast" ||
                                                        currentFrame.kind === "nowcast"
                                                      ? "bg-violet-500/20 text-violet-300"
                                                      : "bg-[var(--status-info-bg)] text-[var(--status-info)]"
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
                                        className="cursor-pointer rounded-full border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-2 py-0.5 text-[9.5px] font-bold text-[var(--status-ok)]"
                                    >
                                        NOW
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setPlaying((p) => !p)}
                                aria-label={playing ? "Pause radar" : "Play radar"}
                                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm transition active:scale-95"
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
                                className="hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:flex"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>

                            <div className="relative flex min-w-0 flex-1 items-center">
                                {liveDividerPct !== null && (
                                    <div
                                        title="Current Live Time"
                                        className="pointer-events-none absolute top-1/2 z-10 h-3.5 w-0.5 -translate-y-1/2 rounded-full bg-[var(--status-ok)]"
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
                                className="hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:flex"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>

                            <button
                                type="button"
                                onClick={() => setFastSpeed((f) => !f)}
                                className="shrink-0 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                {fastSpeed ? "2×" : "1×"}
                            </button>
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-0.5">
                            <div className="min-w-0 flex-1 sm:max-w-[240px]">
                                <RadarLegendBar mode="radar" />
                            </div>
                            <div className="hidden items-center gap-1 text-[10.5px] font-semibold sm:flex">
                                <button
                                    type="button"
                                    onClick={() => setShowWindFlow((v) => !v)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 transition ${
                                        showWindFlow
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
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
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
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
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Cloud className="h-3 w-3" />
                                    Clouds
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-bold text-[var(--accent)]">
                                {primaryMode === "echo_tops"
                                    ? "Echo Tops (kft)"
                                    : primaryMode === "precip_1h"
                                      ? "1h Rainfall"
                                      : "24h Rainfall"}
                            </span>
                            <button
                                type="button"
                                onClick={() => setPrimaryMode("radar")}
                                className="shrink-0 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3 py-0.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                                Animated Doppler
                            </button>
                        </div>
                        <RadarLegendBar mode={primaryMode} />
                    </div>
                )}
            </div>
        </div>
    );
}
