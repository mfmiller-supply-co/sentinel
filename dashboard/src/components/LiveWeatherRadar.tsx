import "leaflet/dist/leaflet.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import L from "leaflet";
import {
    AlertTriangle,
    Cloud,
    Crosshair,
    Expand,
    Layers,
    Minus,
    Pause,
    Play,
    Plus,
    Radio,
    RefreshCw,
    Target,
    X,
} from "lucide-react";
import { api, type RadarFrame, type WeatherAlertItem } from "../api/client";
import { useLocalWeather } from "../hooks/useLocalWeather";

type RadarSourceKey = "nexrad" | "rainviewer";

export interface LiveWeatherRadarProps {
    /** Visual layout preset: compact popover preview, full Climate card, Daily Brief slide, or Weather App hero. */
    variant?: "popover" | "card" | "brief" | "hero";
    /** Optional initial zoom level (default: 7 for popover/brief, 8 for card/hero). */
    initialZoom?: number;
    /** Optional className applied to the outer container. */
    className?: string;
    /** Optional controlled fullscreen state so parent pages can launch edge-to-edge fullscreen radar. */
    fullscreenOpen?: boolean;
    onFullscreenChange?: (open: boolean) => void;
}

function readDomTheme(): "dark" | "light" {
    if (typeof document === "undefined") return "dark";
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function formatFrameClock(unixSeconds: number): string {
    const dt = new Date(unixSeconds * 1000);
    return dt.toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function formatAlertExpiry(iso?: string | null): string | null {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleString([], {
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
    });
}

function alertTone(severity: string): {
    bg: string;
    border: string;
    text: string;
} {
    const s = severity.toLowerCase();
    if (s === "extreme" || s === "severe") {
        return {
            bg: "bg-red-500/18",
            border: "border-red-500/50",
            text: "text-red-300",
        };
    }
    if (s === "moderate") {
        return {
            bg: "bg-amber-500/18",
            border: "border-amber-500/45",
            text: "text-amber-300",
        };
    }
    return {
        bg: "bg-sky-500/18",
        border: "border-sky-500/45",
        text: "text-sky-300",
    };
}

interface RadarMapCanvasProps {
    latitude: number;
    longitude: number;
    locationLabel: string;
    initialZoom: number;
    scrollWheelZoom: boolean;
    theme: "dark" | "light";
    basemapUrl: string;
    labelsUrl: string;
    satelliteUrl: string;
    showSatellite: boolean;
    showRangeRings: boolean;
    frames: RadarFrame[];
    activeFrameIndex: number;
    radarOpacity: number;
    mapApiRef: React.MutableRefObject<L.Map | null>;
    compact?: boolean;
}

function RadarMapCanvas({
    latitude,
    longitude,
    locationLabel,
    initialZoom,
    scrollWheelZoom,
    theme,
    basemapUrl,
    labelsUrl,
    satelliteUrl,
    showSatellite,
    showRangeRings,
    frames,
    activeFrameIndex,
    radarOpacity,
    mapApiRef,
    compact = false,
}: RadarMapCanvasProps) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<L.Map | null>(null);
    const basemapLayerRef = useRef<L.TileLayer | null>(null);
    const labelsLayerRef = useRef<L.TileLayer | null>(null);
    const satLayerRef = useRef<L.TileLayer | null>(null);
    const radarLayersRef = useRef<L.TileLayer[]>([]);
    const homeGroupRef = useRef<L.LayerGroup | null>(null);

    // Mount Leaflet map once per canvas instance
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const map = L.map(el, {
            center: [latitude, longitude],
            zoom: initialZoom,
            minZoom: 3,
            maxZoom: 11,
            zoomControl: false,
            scrollWheelZoom,
            attributionControl: !compact,
            fadeAnimation: false,
            zoomAnimation: true,
        });

        if (!compact && map.attributionControl) {
            map.attributionControl.setPrefix(false);
        }

        const radarPane = map.createPane("sentinelRadarPane");
        radarPane.style.zIndex = "260";
        radarPane.style.pointerEvents = "none";

        const satPane = map.createPane("sentinelSatPane");
        satPane.style.zIndex = "230";
        satPane.style.pointerEvents = "none";

        const labelsPane = map.createPane("sentinelLabelsPane");
        labelsPane.style.zIndex = "430";
        labelsPane.style.pointerEvents = "none";

        const homePane = map.createPane("sentinelHomePane");
        homePane.style.zIndex = "500";
        homePane.style.pointerEvents = "none";

        const homeGroup = L.layerGroup().addTo(map);
        homeGroupRef.current = homeGroup;
        mapRef.current = map;
        mapApiRef.current = map;

        const ro = new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
        });
        ro.observe(el);

        return () => {
            ro.disconnect();
            radarLayersRef.current = [];
            basemapLayerRef.current = null;
            labelsLayerRef.current = null;
            satLayerRef.current = null;
            homeGroupRef.current = null;
            mapRef.current = null;
            mapApiRef.current = null;
            map.remove();
        };
    }, [compact, initialZoom, latitude, longitude, mapApiRef, scrollWheelZoom]);

    // Sync theme-aware Carto basemap (below radar) & labels (above radar)
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !basemapUrl || !labelsUrl) return;

        if (basemapLayerRef.current) {
            map.removeLayer(basemapLayerRef.current);
        }
        if (labelsLayerRef.current) {
            map.removeLayer(labelsLayerRef.current);
        }

        const attribution = "Tiles &copy; Esri &middot; NOAA NEXRAD / IEM / RainViewer";

        basemapLayerRef.current = L.tileLayer(basemapUrl, {
            tileSize: 256,
            maxNativeZoom: 12,
            maxZoom: 12,
            minZoom: 2,
            attribution,
            className: theme === "dark" ? "brightness-[0.98]" : "",
        }).addTo(map);

        labelsLayerRef.current = L.tileLayer(labelsUrl, {
            tileSize: 256,
            maxNativeZoom: 12,
            maxZoom: 12,
            minZoom: 2,
            pane: "sentinelLabelsPane",
        }).addTo(map);
    }, [basemapUrl, labelsUrl, theme]);

    // Sync GOES-East Infrared Satellite Cloud Cover layer
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        if (!showSatellite || !satelliteUrl) {
            if (satLayerRef.current) {
                map.removeLayer(satLayerRef.current);
                satLayerRef.current = null;
            }
            return;
        }

        if (!satLayerRef.current) {
            satLayerRef.current = L.tileLayer(satelliteUrl, {
                tileSize: 256,
                maxZoom: 10,
                minZoom: 2,
                opacity: theme === "dark" ? 0.36 : 0.44,
                pane: "sentinelSatPane",
            }).addTo(map);
        } else {
            satLayerRef.current.setOpacity(theme === "dark" ? 0.36 : 0.44);
        }
    }, [satelliteUrl, showSatellite, theme]);

    // Sync home pin + optional 25mi / 50mi storm distance range rings
    useEffect(() => {
        const group = homeGroupRef.current;
        if (!group) return;
        group.clearLayers();

        if (showRangeRings) {
            const ringColor = theme === "dark" ? "rgba(148, 163, 184, 0.36)" : "rgba(51, 65, 85, 0.32)";
            // 25 miles = 40,234m; 50 miles = 80,467m
            L.circle([latitude, longitude], {
                radius: 40_234,
                color: ringColor,
                weight: 1,
                dashArray: "4 5",
                fill: false,
                interactive: false,
                pane: "sentinelHomePane",
            }).addTo(group);

            L.circle([latitude, longitude], {
                radius: 80_467,
                color: ringColor,
                weight: 1,
                dashArray: "4 6",
                fill: false,
                interactive: false,
                pane: "sentinelHomePane",
            }).addTo(group);
        }

        const icon = L.divIcon({
            className: "",
            html: `<div class="sentinel-radar-home-pin" title="${locationLabel.replaceAll('"', "")}"></div>`,
            iconSize: [18, 18],
            iconAnchor: [9, 9],
        });
        L.marker([latitude, longitude], {
            icon,
            interactive: false,
            pane: "sentinelHomePane",
        }).addTo(group);
    }, [latitude, locationLabel, longitude, showRangeRings, theme]);

    // Build all frame tile layers for the active radar source (pre-mounted for zero-flicker looping!)
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        for (const old of radarLayersRef.current) {
            map.removeLayer(old);
        }
        radarLayersRef.current = [];

        if (frames.length === 0) return;

        const nextLayers = frames.map((frame) =>
            L.tileLayer(frame.tile_url, {
                tileSize: 256,
                // RainViewer free tier supports native tiles up to zoom 7; Leaflet smoothly overscales z8-12.
                // NOAA NEXRAD (IEM) natively supports all zooms through 12+.
                maxNativeZoom: frame.id.startsWith("rv-") ? 7 : 12,
                maxZoom: 12,
                minZoom: 2,
                opacity: 0,
                pane: "sentinelRadarPane",
                updateWhenIdle: false,
                keepBuffer: 2,
            }).addTo(map),
        );
        radarLayersRef.current = nextLayers;
    }, [frames]);

    // Cross-fade opacity instantaneously when frame index, opacity slider, or frame list changes
    useEffect(() => {
        const layers = radarLayersRef.current;
        if (layers.length === 0 || frames.length === 0) return;
        const clamped = Math.max(0, Math.min(activeFrameIndex, layers.length - 1));
        for (let i = 0; i < layers.length; i += 1) {
            const layer = layers[i];
            if (!layer) continue;
            layer.setOpacity(i === clamped ? radarOpacity : 0);
        }
    }, [activeFrameIndex, radarOpacity, frames]);

    return (
        <div
            ref={containerRef}
            className="sentinel-radar-map h-full w-full select-none"
            data-ptr-ignore="true"
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
        />
    );
}

function RadarReflectivityLegend({ compact = false }: { compact?: boolean }) {
    return (
        <div
            className={`flex items-center gap-2 ${
                compact ? "text-[9.5px]" : "text-[10.5px]"
            } font-medium text-[var(--text-muted)]`}
        >
            <span className="shrink-0 font-mono uppercase tracking-wider">dBZ</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div
                    className="h-1.5 w-full rounded-full"
                    style={{
                        background:
                            "linear-gradient(90deg, #38bdf8 0%, #22c55e 22%, #eab308 48%, #f97316 66%, #ef4444 82%, #d946ef 100%)",
                    }}
                />
                {!compact && (
                    <div className="flex items-center justify-between font-mono text-[9.5px] opacity-80">
                        <span>Light</span>
                        <span>Moderate</span>
                        <span>Heavy</span>
                        <span>Severe</span>
                    </div>
                )}
            </div>
        </div>
    );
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
        <div className="absolute inset-x-2.5 top-12 z-[620] max-h-[68%] overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 p-3.5 shadow-2xl backdrop-blur-md">
            <div className="mb-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Active NWS Weather Alerts ({alerts.length})
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    aria-label="Close weather alerts"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>
            <div className="space-y-2.5">
                {alerts.map((alert) => {
                    const tone = alertTone(alert.severity);
                    const expires = formatAlertExpiry(alert.expires);
                    return (
                        <div
                            key={alert.id}
                            className={`rounded-xl border ${tone.border} ${tone.bg} p-3 text-left`}
                        >
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <span className={`text-xs font-bold ${tone.text}`}>{alert.event}</span>
                                {expires && (
                                    <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                        Until {expires}
                                    </span>
                                )}
                            </div>
                            <p className="mt-1 text-[12px] font-medium text-[var(--text-primary)]">
                                {alert.headline}
                            </p>
                            {alert.area_desc && (
                                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                                    Areas: {alert.area_desc}
                                </p>
                            )}
                            {alert.description && (
                                <p className="mt-1.5 whitespace-pre-line text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                    {alert.description.slice(0, 480)}
                                    {alert.description.length > 480 ? "…" : ""}
                                </p>
                            )}
                            {alert.instruction && (
                                <p className="mt-2 rounded-lg bg-[var(--bg-canvas)]/70 p-2 text-[11.5px] font-medium text-[var(--text-primary)]">
                                    {alert.instruction}
                                </p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function LiveWeatherRadar({
    variant = "card",
    initialZoom,
    className = "",
    fullscreenOpen,
    onFullscreenChange,
}: LiveWeatherRadarProps) {
    const { location, configured } = useLocalWeather();
    const [theme, setTheme] = useState<"dark" | "light">(readDomTheme);
    const [sourceOverride, setSourceOverride] = useState<RadarSourceKey | null>(null);
    const [playing, setPlaying] = useState(true);
    const [fastSpeed, setFastSpeed] = useState(false);
    const [frameIdx, setFrameIdx] = useState<number>(-1);
    const [radarOpacity, setRadarOpacity] = useState(0.76);
    const [showSatellite, setShowSatellite] = useState(false);
    const [showRangeRings, setShowRangeRings] = useState(variant === "card" || variant === "hero");
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [internalFullscreen, setInternalFullscreen] = useState(false);
    const fullscreen = fullscreenOpen ?? internalFullscreen;
    const setFullscreen = (next: boolean) => {
        if (onFullscreenChange) {
            onFullscreenChange(next);
        } else {
            setInternalFullscreen(next);
        }
    };

    const inlineMapRef = useRef<L.Map | null>(null);
    const fullMapRef = useRef<L.Map | null>(null);

    // Watch Sentinel theme attribute changes so basemap flips instantly
    useEffect(() => {
        const obs = new MutationObserver(() => {
            setTheme(readDomTheme());
        });
        obs.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme"],
        });
        return () => obs.disconnect();
    }, []);

    // Close fullscreen on Escape
    useEffect(() => {
        if (!fullscreen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (onFullscreenChange) {
                    onFullscreenChange(false);
                } else {
                    setInternalFullscreen(false);
                }
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [fullscreen, onFullscreenChange]);

    const {
        data: meta,
        isLoading,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: ["weather-radar-meta", location.latitude.toFixed(3), location.longitude.toFixed(3)],
        queryFn: () => api.getWeatherRadarMeta(location.latitude, location.longitude),
        enabled: configured,
        staleTime: 2 * 60_000,
        refetchInterval: 4 * 60_000,
    });

    const activeSource: RadarSourceKey = useMemo(() => {
        if (sourceOverride) {
            if (sourceOverride === "rainviewer" && (meta?.rainviewer_frames.length ?? 0) > 0) {
                return "rainviewer";
            }
            if (sourceOverride === "nexrad" && (meta?.nexrad_frames.length ?? 0) > 0) {
                return "nexrad";
            }
        }
        if (meta?.default_source === "rainviewer" && meta.rainviewer_frames.length > 0) {
            return "rainviewer";
        }
        return "nexrad";
    }, [meta, sourceOverride]);

    const frames: RadarFrame[] = useMemo(() => {
        if (!meta) return [];
        if (activeSource === "rainviewer" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        return meta.nexrad_frames;
    }, [activeSource, meta]);

    const safeIdx = useMemo(() => {
        if (frames.length === 0) return 0;
        if (frameIdx < 0 || frameIdx >= frames.length) return frames.length - 1;
        return frameIdx;
    }, [frameIdx, frames.length]);

    const currentFrame = frames[safeIdx];

    // Smooth playback loop with a brief dwell on the latest "Live" frame
    useEffect(() => {
        if (!playing || frames.length <= 1) return;
        const isAtEnd = safeIdx >= frames.length - 1;
        const stepMs = fastSpeed ? 360 : 620;
        const delayMs = isAtEnd ? (fastSpeed ? 950 : 1450) : stepMs;

        const timer = window.setTimeout(() => {
            setFrameIdx((prev) => {
                const cur = prev < 0 || prev >= frames.length ? frames.length - 1 : prev;
                return (cur + 1) % frames.length;
            });
        }, delayMs);

        return () => window.clearTimeout(timer);
    }, [fastSpeed, frames.length, playing, safeIdx]);

    if (!configured) {
        return (
            <div
                className={`flex items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-8 text-center text-xs text-[var(--text-muted)] ${className}`}
            >
                Set your home city in the weather menu to activate live Doppler radar.
            </div>
        );
    }

    const basemapUrl =
        theme === "dark"
            ? (meta?.basemap_dark_url ?? "/api/v1/weather/radar/tile/basemap-dark/{z}/{x}/{y}?v=2")
            : (meta?.basemap_light_url ?? "/api/v1/weather/radar/tile/basemap-light/{z}/{x}/{y}?v=2");
    const labelsUrl =
        theme === "dark"
            ? (meta?.basemap_dark_labels_url ??
              "/api/v1/weather/radar/tile/basemap-labels-dark/{z}/{x}/{y}?v=2")
            : (meta?.basemap_light_labels_url ??
              "/api/v1/weather/radar/tile/basemap-labels-light/{z}/{x}/{y}?v=2");
    const satelliteUrl = meta?.satellite_tile_url ?? "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}?v=2";
    const alerts = meta?.alerts ?? [];
    const primaryAlert = alerts[0];
    const hasGlobal = (meta?.rainviewer_frames.length ?? 0) > 0;
    const isPopover = variant === "popover";
    const resolvedZoom = initialZoom ?? (variant === "card" ? 8 : 7);

    const recenter = (targetRef: React.MutableRefObject<L.Map | null>, zoom: number) => {
        targetRef.current?.setView([location.latitude, location.longitude], zoom, { animate: true });
    };

    const zoomBy = (targetRef: React.MutableRefObject<L.Map | null>, delta: number) => {
        const m = targetRef.current;
        if (!m) return;
        m.setZoom(Math.max(3, Math.min(11, m.getZoom() + delta)));
    };

    const heightClass =
        variant === "popover"
            ? "h-[188px]"
            : variant === "brief"
              ? "h-[248px] sm:h-[292px]"
              : variant === "hero"
                ? "h-[380px] sm:h-[460px] lg:h-[520px]"
                : "h-[360px] sm:h-[440px]";

    const renderRadarSurface = (isFull: boolean) => {
        const activeMapRef = isFull ? fullMapRef : inlineMapRef;
        const compactHud = isPopover && !isFull;

        return (
            <div
                className={`relative overflow-hidden ${
                    isFull
                        ? "h-full w-full"
                        : `${heightClass} w-full rounded-2xl border border-[var(--border-subtle)]`
                }`}
            >
                <RadarMapCanvas
                    latitude={location.latitude}
                    longitude={location.longitude}
                    locationLabel={location.label}
                    initialZoom={isFull ? Math.max(resolvedZoom, 8) : resolvedZoom}
                    scrollWheelZoom={isFull}
                    theme={theme}
                    basemapUrl={basemapUrl}
                    labelsUrl={labelsUrl}
                    satelliteUrl={satelliteUrl}
                    showSatellite={showSatellite}
                    showRangeRings={isFull ? true : showRangeRings}
                    frames={frames}
                    activeFrameIndex={safeIdx}
                    radarOpacity={radarOpacity}
                    mapApiRef={activeMapRef}
                    compact={compactHud}
                />

                {/* Loading Shimmer Overlay */}
                {isLoading && (
                    <div className="pointer-events-none absolute inset-0 z-[540] flex items-center justify-center bg-[var(--bg-canvas)]/45 backdrop-blur-[2px]">
                        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] shadow-lg">
                            <Radio className="h-3.5 w-3.5 animate-pulse text-[var(--accent)]" />
                            Loading live Doppler radar…
                        </div>
                    </div>
                )}

                {/* Top Left: Live Status + Frame Clock + Alerts Pill */}
                <div className="pointer-events-none absolute top-2.5 left-2.5 z-[550] flex max-w-[calc(100%-5.5rem)] flex-wrap items-center gap-1.5">
                    <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/68 px-2.5 py-1 text-[11px] font-semibold text-white shadow-md backdrop-blur-md">
                        <span
                            className={`h-2 w-2 rounded-full ${
                                currentFrame?.kind === "nowcast"
                                    ? "bg-violet-400"
                                    : currentFrame?.kind === "live"
                                      ? "animate-pulse bg-emerald-400"
                                      : "bg-sky-400"
                            }`}
                        />
                        <span className="font-mono tabular-nums">
                            {currentFrame ? formatFrameClock(currentFrame.timestamp) : "Live"}
                        </span>
                        {currentFrame && (
                            <span
                                className={`rounded px-1 py-0.2 text-[9.5px] font-bold uppercase tracking-wide ${
                                    currentFrame.kind === "live"
                                        ? "bg-emerald-500/25 text-emerald-300"
                                        : currentFrame.kind === "nowcast"
                                          ? "bg-violet-500/25 text-violet-300"
                                          : "bg-white/12 text-white/80"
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
                            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-full border border-amber-400/50 bg-amber-950/85 px-2.5 py-1 text-[10.5px] font-bold text-amber-200 shadow-md backdrop-blur-md transition hover:bg-amber-900/90"
                        >
                            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                            <span className="truncate max-w-[160px]">{primaryAlert.event}</span>
                            {alerts.length > 1 && <span>+{alerts.length - 1}</span>}
                        </button>
                    )}
                </div>

                {/* Top Right: Map Actions (Zoom / Recenter / Expand / Close Fullscreen) */}
                <div className="absolute top-2.5 right-2.5 z-[550] flex items-center gap-1">
                    {!compactHud && (
                        <>
                            <button
                                type="button"
                                onClick={() => zoomBy(activeMapRef, 1)}
                                title="Zoom in"
                                aria-label="Zoom in"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-black/68 text-white/90 shadow-md backdrop-blur-md transition hover:bg-black/85 hover:text-white"
                            >
                                <Plus className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={() => zoomBy(activeMapRef, -1)}
                                title="Zoom out"
                                aria-label="Zoom out"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-black/68 text-white/90 shadow-md backdrop-blur-md transition hover:bg-black/85 hover:text-white"
                            >
                                <Minus className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={() => recenter(activeMapRef, isFull ? 8 : resolvedZoom)}
                                title="Re-center on home"
                                aria-label="Re-center on home"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-black/68 text-white/90 shadow-md backdrop-blur-md transition hover:bg-black/85 hover:text-white"
                            >
                                <Crosshair className="h-3.5 w-3.5" />
                            </button>
                        </>
                    )}

                    {isFull ? (
                        <button
                            type="button"
                            onClick={() => setFullscreen(false)}
                            title="Exit fullscreen radar"
                            aria-label="Exit fullscreen radar"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-white/20 bg-black/75 text-white shadow-md backdrop-blur-md transition hover:bg-black/95"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setFullscreen(true)}
                            title="Expand full-screen Doppler radar"
                            aria-label="Expand full-screen Doppler radar"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-black/68 text-white/90 shadow-md backdrop-blur-md transition hover:bg-black/85 hover:text-white"
                        >
                            <Expand className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>

                {/* Active NWS Weather Alerts Drawer */}
                <RadarAlertsDrawer alerts={alerts} open={alertsOpen} onClose={() => setAlertsOpen(false)} />

                {/* Bottom Floating Playback Timeline + Layer Controls */}
                <div
                    className={`absolute inset-x-2.5 z-[550] flex flex-col gap-2 rounded-2xl border border-white/15 bg-black/74 px-2.5 py-2 text-white shadow-lg backdrop-blur-md ${
                        isFull ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))]" : "bottom-2.5"
                    }`}
                >
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setPlaying((p) => !p)}
                            aria-label={playing ? "Pause radar animation" : "Play radar animation"}
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow transition active:scale-95"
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

                        {!compactHud && (
                            <button
                                type="button"
                                onClick={() => setFastSpeed((f) => !f)}
                                title="Playback speed"
                                className="shrink-0 cursor-pointer rounded-lg border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-white/90 hover:bg-white/20"
                            >
                                {fastSpeed ? "2×" : "1×"}
                            </button>
                        )}
                    </div>

                    {compactHud ? (
                        <RadarReflectivityLegend compact />
                    ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-1.5 text-[11px]">
                            {/* Source & Overlay Toggles */}
                            <div className="flex flex-wrap items-center gap-1.5">
                                {hasGlobal && (
                                    <div className="inline-flex rounded-lg border border-white/15 bg-white/8 p-0.5 text-[10.5px] font-semibold">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setSourceOverride("nexrad");
                                                setFrameIdx(-1);
                                            }}
                                            className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                                                activeSource === "nexrad"
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "text-white/75 hover:text-white"
                                            }`}
                                        >
                                            NEXRAD 5m
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setSourceOverride("rainviewer");
                                                setFrameIdx(-1);
                                            }}
                                            className={`cursor-pointer rounded-md px-2 py-0.5 transition ${
                                                activeSource === "rainviewer"
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "text-white/75 hover:text-white"
                                            }`}
                                        >
                                            Global 2h
                                        </button>
                                    </div>
                                )}

                                <button
                                    type="button"
                                    onClick={() => setShowSatellite((s) => !s)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                        showSatellite
                                            ? "border-sky-400/60 bg-sky-500/25 text-sky-200"
                                            : "border-white/15 bg-white/8 text-white/75 hover:text-white"
                                    }`}
                                >
                                    <Cloud className="h-3 w-3" />
                                    Clouds
                                </button>

                                {!isFull && (
                                    <button
                                        type="button"
                                        onClick={() => setShowRangeRings((r) => !r)}
                                        title="Toggle 25mi / 50mi range rings"
                                        className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                            showRangeRings
                                                ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200"
                                                : "border-white/15 bg-white/8 text-white/75 hover:text-white"
                                        }`}
                                    >
                                        <Target className="h-3 w-3" />
                                        25/50mi
                                    </button>
                                )}
                            </div>

                            {/* Opacity & Refresh */}
                            <div className="flex items-center gap-2">
                                <label className="hidden items-center gap-1.5 text-[10.5px] text-white/75 sm:inline-flex">
                                    <Layers className="h-3 w-3" />
                                    <input
                                        type="range"
                                        min={0.35}
                                        max={0.95}
                                        step={0.05}
                                        value={radarOpacity}
                                        onChange={(e) => setRadarOpacity(Number(e.target.value))}
                                        aria-label="Radar opacity"
                                        className="h-1 w-16 cursor-pointer accent-[var(--accent)]"
                                    />
                                </label>
                                <button
                                    type="button"
                                    onClick={() => void refetch()}
                                    title="Refresh radar frames"
                                    aria-label="Refresh radar frames"
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-white/8 text-white/80 hover:bg-white/20 hover:text-white"
                                >
                                    <RefreshCw className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        );
    };

    const fullscreenPortal =
        fullscreen && typeof document !== "undefined"
            ? createPortal(
                  <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Live Doppler Weather Radar"
                      className="fixed inset-0 z-[120] flex h-[100dvh] w-screen flex-col bg-[#0d1117]"
                  >
                      <div className="safe-pt flex items-center justify-between gap-3 border-b border-white/10 bg-black/85 px-4 py-2.5 text-white backdrop-blur-md">
                          <div className="flex min-w-0 items-center gap-2">
                              <Radio className="h-4 w-4 shrink-0 text-emerald-400" />
                              <span className="truncate text-sm font-bold">
                                  Live Doppler Radar · {location.label}
                              </span>
                              <span className="hidden rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10.5px] text-white/75 sm:inline">
                                  {activeSource === "nexrad" ? "NOAA NEXRAD WSR-88D" : "RainViewer Composite"}
                              </span>
                          </div>
                          <div className="w-44 hidden md:block">
                              <RadarReflectivityLegend />
                          </div>
                      </div>
                      <div className="relative flex-1">{renderRadarSurface(true)}</div>
                  </div>,
                  document.body,
              )
            : null;

    if (variant === "card") {
        return (
            <section className={`sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5 ${className}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Radio className="h-4 w-4" />
                        </span>
                        <div>
                            <h2 className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                Live Doppler Weather Radar
                            </h2>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                {location.label} ·{" "}
                                {activeSource === "nexrad"
                                    ? "NOAA WSR-88D NEXRAD (5-min composite)"
                                    : "RainViewer Global Radar (2-hour loop)"}
                            </p>
                        </div>
                    </div>
                    <div className="w-full sm:w-56">
                        <RadarReflectivityLegend />
                    </div>
                </div>

                {renderRadarSurface(false)}
                {fullscreenPortal}
            </section>
        );
    }

    return (
        <div className={className}>
            {renderRadarSurface(false)}
            {fullscreenPortal}
        </div>
    );
}
