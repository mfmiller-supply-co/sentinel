import "maplibre-gl/dist/maplibre-gl.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Map as MapLibreMap, Marker } from "maplibre-gl";
import { AlertTriangle, Crosshair, Expand, Minus, Pause, Play, Plus, Radio, X } from "lucide-react";
import { api, type RadarFrame, type WeatherAlertItem } from "../api/client";
import { useOptionalSession } from "../auth/useSession";
import { useLocalWeather } from "../hooks/useLocalWeather";
import { useRadarPreferences } from "../hooks/useRadarPreferences";
import {
    buildGeodesicRingGeoJson,
    createHomeAvatarMarkerElement,
    enhanceDarkRadarStyle,
    ensureMapLibreWorker,
    findFirstSymbolLayerId,
    resolveRadarMapStyle,
    type RadarBasemapStyle,
} from "./radarMapStyles";

export interface LiveWeatherRadarProps {
    /** Visual layout preset: compact popover preview, Climate card, Daily Brief slide, or Weather hero. */
    variant?: "popover" | "card" | "brief" | "hero";
    /** Optional initial zoom level. */
    initialZoom?: number;
    /** Optional className applied to the outer container. */
    className?: string;
    fullscreenOpen?: boolean;
    onFullscreenChange?: (open: boolean) => void;
    /** Optional location override (e.g. when viewing a saved city on WeatherPage). */
    centerOverride?: {
        latitude: number;
        longitude: number;
        label: string;
        tempLabel?: string;
    } | null;
}

function formatFrameClock(unixSeconds: number): string {
    return new Date(unixSeconds * 1000).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function safeRemoveLayerAndSource(map: MapLibreMap, id: string) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
}

function RadarAlertsDrawer({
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
        <div className="absolute inset-x-2.5 top-12 z-[25] max-h-[68%] overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 p-3.5 text-[var(--text-primary)] shadow-2xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--status-warn)]">
                    <AlertTriangle className="h-3.5 w-3.5" />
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
            <div className="space-y-2 text-xs">
                {alerts.map((a) => (
                    <div
                        key={a.id}
                        className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-2.5"
                    >
                        <div className="font-bold text-[var(--status-warn)]">{a.event}</div>
                        <p className="mt-0.5 text-[11.5px] text-[var(--text-primary)]">{a.headline}</p>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function LiveWeatherRadar({
    variant = "card",
    initialZoom,
    className = "",
    centerOverride = null,
}: LiveWeatherRadarProps) {
    const navigate = useNavigate();
    const sessionCtx = useOptionalSession();
    const session = sessionCtx?.session ?? null;
    const { location: homeLocation, configured, data: localWeather } = useLocalWeather();
    const { prefs, updatePrefs } = useRadarPreferences();
    const activeLat = centerOverride?.latitude ?? homeLocation.latitude;
    const activeLon = centerOverride?.longitude ?? homeLocation.longitude;
    const activeLabel = centerOverride?.label ?? homeLocation.label;
    const hasLocation = configured || Boolean(centerOverride);
    const activeBasemap: RadarBasemapStyle = prefs.basemap;
    const radarOpacity = prefs.radarOpacity;
    const [playing, setPlaying] = useState(prefs.playing);
    const fastSpeed = prefs.fastSpeed;
    const setFastSpeed = (next: boolean | ((f: boolean) => boolean)) =>
        updatePrefs((prev) => ({
            fastSpeed: typeof next === "function" ? next(prev.fastSpeed) : next,
        }));
    const [frameIdx, setFrameIdx] = useState<number>(-1);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [styleRevision, setStyleRevision] = useState(0);
    const activeIdxRef = useRef(0);
    const activeOpacityRef = useRef(radarOpacity);
    const radarLayersSigRef = useRef<string>("");
    const goesLayersSigRef = useRef<string>("");

    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<MapLibreMap | null>(null);
    const radarLayerIdsRef = useRef<string[]>([]);
    const homeMarkerRef = useRef<Marker | null>(null);

    const { data: meta, isLoading } = useQuery({
        queryKey: ["weather-radar-meta", activeLat.toFixed(3), activeLon.toFixed(3)],
        queryFn: () => api.getWeatherRadarMeta(activeLat, activeLon),
        enabled: hasLocation,
        staleTime: 3 * 60_000,
        gcTime: 30 * 60_000,
        refetchInterval: 4 * 60_000,
        placeholderData: (prev) => prev,
    });

    const frames: RadarFrame[] = useMemo(() => {
        if (!meta) return [];
        if (prefs.timelineMode === "global" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        if (prefs.timelineMode === "forecast" && meta.forecast_frames.length > 0) {
            return meta.forecast_frames;
        }
        if (meta.default_source === "rainviewer" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        return meta.nexrad_frames;
    }, [meta, prefs.timelineMode]);

    const safeIdx = useMemo(() => {
        if (frames.length === 0) return 0;
        if (frameIdx < 0 || frameIdx >= frames.length) return frames.length - 1;
        return frameIdx;
    }, [frameIdx, frames.length]);

    const currentFrame = frames[safeIdx];
    const resolvedZoom = initialZoom ?? (variant === "hero" ? 7.4 : variant === "card" ? 7.2 : 6.5);
    const showRangeRings = (variant === "card" || variant === "hero") && prefs.showRangeRings;
    const isPopover = variant === "popover";

    // Smooth playback loop
    useEffect(() => {
        if (!playing || frames.length <= 1) return;
        const isAtEnd = safeIdx >= frames.length - 1;
        const stepMs = fastSpeed ? 360 : 620;
        const delayMs = isAtEnd ? (fastSpeed ? 950 : 1400) : stepMs;
        const timer = window.setTimeout(() => {
            setFrameIdx((prev) => {
                const cur = prev < 0 || prev >= frames.length ? frames.length - 1 : prev;
                return (cur + 1) % frames.length;
            });
        }, delayMs);
        return () => window.clearTimeout(timer);
    }, [fastSpeed, frames.length, playing, safeIdx]);

    const basemapRef = useRef<RadarBasemapStyle>(activeBasemap);
    const initCenterRef = useRef({ lat: activeLat, lon: activeLon, zoom: resolvedZoom });
    const prevCenterRef = useRef({ lat: activeLat, lon: activeLon, zoom: resolvedZoom });

    // Mount crisp 3x Retina MapLibre GL vector map ONCE (never tear down WebGL on refetches or city switches!)
    useEffect(() => {
        if (!hasLocation) return;
        const el = containerRef.current;
        if (!el) return;

        ensureMapLibreWorker();
        const initialStyle = basemapRef.current;
        const { lat, lon, zoom } = initCenterRef.current;

        const map = new MapLibreMap({
            container: el,
            style: resolveRadarMapStyle(
                initialStyle,
                "/api/v1/weather/radar/tile/basemap-satellite/{z}/{x}/{y}",
            ),
            center: [lon, lat],
            zoom,
            minZoom: 3,
            maxZoom: 13,
            scrollZoom: false,
            attributionControl: false,
        });
        mapRef.current = map;

        map.on("style.load", () => {
            if (basemapRef.current === "dark") {
                enhanceDarkRadarStyle(map);
            }
            radarLayersSigRef.current = "";
            goesLayersSigRef.current = "";
            setStyleRevision((r) => r + 1);
        });

        const ro = new ResizeObserver(() => map.resize());
        ro.observe(el);

        return () => {
            ro.disconnect();
            homeMarkerRef.current?.remove();
            homeMarkerRef.current = null;
            radarLayerIdsRef.current = [];
            radarLayersSigRef.current = "";
            goesLayersSigRef.current = "";
            mapRef.current = null;
            map.remove();
        };
    }, [hasLocation]);

    // Smoothly fly to new coordinates when switching cities or updating home location (zero re-mount!)
    useEffect(() => {
        initCenterRef.current = { lat: activeLat, lon: activeLon, zoom: resolvedZoom };
        const map = mapRef.current;
        if (!map) return;
        const prev = prevCenterRef.current;
        if (
            Math.abs(prev.lat - activeLat) < 0.0005 &&
            Math.abs(prev.lon - activeLon) < 0.0005 &&
            Math.abs(prev.zoom - resolvedZoom) < 0.05
        ) {
            return;
        }
        prevCenterRef.current = { lat: activeLat, lon: activeLon, zoom: resolvedZoom };
        map.flyTo({ center: [activeLon, activeLat], zoom: resolvedZoom, duration: 500 });
    }, [activeLat, activeLon, resolvedZoom]);

    // Sync saved basemap style cleanly only when basemap actually changes
    const prevBasemapRef = useRef<RadarBasemapStyle>(activeBasemap);
    useEffect(() => {
        basemapRef.current = activeBasemap;
        const map = mapRef.current;
        if (!map || prevBasemapRef.current === activeBasemap) return;
        prevBasemapRef.current = activeBasemap;
        radarLayerIdsRef.current = [];
        radarLayersSigRef.current = "";
        goesLayersSigRef.current = "";
        map.setStyle(resolveRadarMapStyle(activeBasemap, meta?.basemap_satellite_url));
    }, [activeBasemap, meta?.basemap_satellite_url]);

    // Sync Home Profile Avatar Pin + optional Range Rings
    const homeTempLabel =
        centerOverride?.tempLabel ??
        (localWeather?.current !== undefined
            ? `${Math.round(localWeather.current.temperature)}°`
            : undefined);
    const displayName = centerOverride
        ? centerOverride.label
        : session?.display_name || session?.username || "Home";
    const avatarUrl = centerOverride ? null : (session?.avatar_data_url ?? null);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !hasLocation || styleRevision === 0 || !map.getStyle()) return;

        homeMarkerRef.current?.remove();
        const pin = createHomeAvatarMarkerElement({
            avatarUrl,
            displayName,
            title: activeLabel,
            tempLabel: homeTempLabel,
            compact: true,
            onClick: () => void navigate({ to: "/radar" }),
        });
        homeMarkerRef.current = new Marker({ element: pin, anchor: "center" })
            .setLngLat([activeLon, activeLat])
            .addTo(map);

        safeRemoveLayerAndSource(map, "sentinel-preview-rings");
        if (showRangeRings) {
            const rings = buildGeodesicRingGeoJson(activeLat, activeLon, [25, 50]);
            map.addSource("sentinel-preview-rings", { type: "geojson", data: rings });
            map.addLayer({
                id: "sentinel-preview-rings",
                type: "line",
                source: "sentinel-preview-rings",
                paint: {
                    "line-color":
                        activeBasemap === "light" || activeBasemap === "streets"
                            ? "rgba(30, 41, 59, 0.30)"
                            : "rgba(226, 232, 240, 0.25)",
                    "line-width": 1,
                    "line-dasharray": [4, 5],
                },
            });
        }
    }, [
        activeBasemap,
        activeLabel,
        activeLat,
        activeLon,
        avatarUrl,
        displayName,
        hasLocation,
        homeTempLabel,
        navigate,
        showRangeRings,
        styleRevision,
    ]);

    // Optional GOES IR satellite clouds synced with user's saved radar preferences
    const irTileUrl = meta?.satellite_tile_url ?? "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}?v=2";
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;
        const sig = `${styleRevision}|${prefs.showGoesIr ? irTileUrl : "off"}`;
        if (goesLayersSigRef.current === sig) return;
        goesLayersSigRef.current = sig;

        safeRemoveLayerAndSource(map, "sentinel-preview-goes-ir");
        if (!prefs.showGoesIr) return;
        const beforeId = findFirstSymbolLayerId(map);
        map.addSource("sentinel-preview-goes-ir", {
            type: "raster",
            tiles: [irTileUrl],
            tileSize: 256,
            maxzoom: 8,
        });
        map.addLayer(
            {
                id: "sentinel-preview-goes-ir",
                type: "raster",
                source: "sentinel-preview-goes-ir",
                paint: {
                    "raster-opacity": 0.42,
                    "raster-resampling": "linear",
                    "raster-fade-duration": 0,
                },
            },
            beforeId,
        );
    }, [irTileUrl, prefs.showGoesIr, styleRevision]);

    // Mount GPU-smoothed radar frames beneath crisp Retina vector labels (signature-guarded!)
    const framesTileSig = useMemo(() => frames.map((f) => f.tile_url).join("|"), [frames]);
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;
        const sig = `${styleRevision}|${framesTileSig}`;
        if (radarLayersSigRef.current === sig) return;
        radarLayersSigRef.current = sig;

        for (const id of radarLayerIdsRef.current) {
            safeRemoveLayerAndSource(map, id);
        }
        radarLayerIdsRef.current = [];

        const beforeId = findFirstSymbolLayerId(map);
        const clamped = Math.max(0, Math.min(activeIdxRef.current, frames.length - 1));
        const ids: string[] = [];
        for (let i = 0; i < frames.length; i += 1) {
            const f = frames[i];
            if (!f) continue;
            const id = `sentinel-preview-frame-${i}`;
            map.addSource(id, {
                type: "raster",
                tiles: [f.tile_url],
                tileSize: 256,
                maxzoom: f.id.startsWith("rv-") ? 7 : f.id.startsWith("hrrr-") ? 9 : 11,
            });
            map.addLayer(
                {
                    id,
                    type: "raster",
                    source: id,
                    paint: {
                        "raster-opacity": i === clamped ? activeOpacityRef.current : 0,
                        "raster-resampling": "linear",
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );
            ids.push(id);
        }
        radarLayerIdsRef.current = ids;
    }, [frames, framesTileSig, styleRevision]);

    // Crossfade active radar frame
    useEffect(() => {
        activeIdxRef.current = safeIdx;
        activeOpacityRef.current = radarOpacity;
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;
        const ids = radarLayerIdsRef.current;
        if (ids.length === 0) return;
        const clamped = Math.max(0, Math.min(safeIdx, ids.length - 1));
        for (let i = 0; i < ids.length; i += 1) {
            const id = ids[i];
            if (id && map.getLayer(id)) {
                map.setPaintProperty(id, "raster-opacity", i === clamped ? radarOpacity : 0);
            }
        }
    }, [radarOpacity, safeIdx, styleRevision]);

    if (!configured) {
        return (
            <div
                className={`flex items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-8 text-center text-xs text-[var(--text-muted)] ${className}`}
            >
                Set your home city in the weather menu to activate live Doppler radar.
            </div>
        );
    }

    const alerts = meta?.alerts ?? [];
    const primaryAlert = alerts[0];
    const heightClass =
        variant === "popover"
            ? "h-[188px]"
            : variant === "brief"
              ? "h-[248px] sm:h-[292px]"
              : variant === "hero"
                ? "h-[340px] sm:h-[420px]"
                : "h-[340px] sm:h-[400px]";

    const hudPill =
        "border border-[var(--border-subtle)] bg-[var(--bg-surface)]/86 text-[var(--text-primary)] shadow-md backdrop-blur-xl";

    return (
        <div
            className={`relative isolate overflow-hidden ${heightClass} w-full rounded-2xl border border-[var(--border-subtle)] ${className}`}
        >
            <div
                ref={containerRef}
                className="sentinel-radar-map h-full w-full select-none"
                data-ptr-ignore="true"
                onTouchStart={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
            />

            {isLoading && (
                <div className="pointer-events-none absolute inset-0 z-[15] flex items-center justify-center bg-[var(--bg-canvas)]/40 backdrop-blur-[2px]">
                    <div
                        className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ${hudPill}`}
                    >
                        <Radio className="h-3.5 w-3.5 animate-pulse text-[var(--accent)]" />
                        Loading live radar…
                    </div>
                </div>
            )}

            {/* Top Left Status Pill */}
            <div className="pointer-events-none absolute top-2.5 left-2.5 z-[20] flex max-w-[calc(100%-5rem)] items-center gap-1.5">
                <div
                    className={`pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${hudPill}`}
                >
                    <span
                        className={`h-2 w-2 rounded-full ${
                            currentFrame?.kind === "live"
                                ? "animate-pulse bg-[var(--status-ok)]"
                                : "bg-[var(--status-info)]"
                        }`}
                    />
                    <span className="font-mono tabular-nums">
                        {currentFrame ? formatFrameClock(currentFrame.timestamp) : "Live"}
                    </span>
                    {currentFrame && (
                        <span
                            className={`rounded-full px-1.5 py-0.2 text-[9.5px] font-bold uppercase ${
                                currentFrame.kind === "live"
                                    ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                            }`}
                        >
                            {currentFrame.label}
                        </span>
                    )}
                </div>

                {primaryAlert && (
                    <button
                        type="button"
                        onClick={() => setAlertsOpen((v) => !v)}
                        className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--status-warn)]/50 bg-[var(--bg-surface)]/92 px-2 py-1 text-[10.5px] font-bold text-[var(--status-warn)] shadow-md backdrop-blur-md"
                    >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span className="hidden max-w-[120px] truncate sm:inline">{primaryAlert.event}</span>
                        <span>{alerts.length}</span>
                    </button>
                )}
            </div>

            {/* Top Right Expand -> Dedicated /radar */}
            <div className="absolute top-2.5 right-2.5 z-[20] flex items-center gap-1">
                {!isPopover && (
                    <div className="hidden items-center gap-1 sm:flex">
                        <button
                            type="button"
                            onClick={() =>
                                mapRef.current?.easeTo({
                                    zoom: Math.min(13, (mapRef.current?.getZoom() ?? resolvedZoom) + 1),
                                    duration: 220,
                                })
                            }
                            aria-label="Zoom in"
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] ${hudPill}`}
                        >
                            <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                mapRef.current?.easeTo({
                                    zoom: Math.max(3, (mapRef.current?.getZoom() ?? resolvedZoom) - 1),
                                    duration: 220,
                                })
                            }
                            aria-label="Zoom out"
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] ${hudPill}`}
                        >
                            <Minus className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                mapRef.current?.flyTo({
                                    center: [activeLon, activeLat],
                                    zoom: resolvedZoom,
                                    duration: 500,
                                })
                            }
                            aria-label="Re-center radar"
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--border-strong)] ${hudPill}`}
                        >
                            <Crosshair className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}

                <button
                    type="button"
                    onClick={() => void navigate({ to: "/radar" })}
                    title="Full screen radar"
                    aria-label="Full screen radar"
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition hover:border-[var(--accent)] ${hudPill}`}
                >
                    <Expand className="h-3.5 w-3.5" />
                </button>
            </div>

            <RadarAlertsDrawer alerts={alerts} open={alertsOpen} onClose={() => setAlertsOpen(false)} />

            {/* Single-Row Slim Scrubber Pill */}
            <div
                className={`absolute inset-x-2.5 bottom-2.5 z-[20] flex items-center gap-2 rounded-full px-2 py-1.5 ${hudPill}`}
            >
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

                <input
                    type="range"
                    min={0}
                    max={Math.max(0, frames.length - 1)}
                    value={safeIdx}
                    onChange={(e) => {
                        setPlaying(false);
                        setFrameIdx(Number(e.target.value));
                    }}
                    aria-label="Radar timeline scrubber"
                    className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
                />

                {!isPopover && (
                    <button
                        type="button"
                        onClick={() => setFastSpeed((f) => !f)}
                        className="shrink-0 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                        {fastSpeed ? "2×" : "1×"}
                    </button>
                )}
            </div>
        </div>
    );
}
